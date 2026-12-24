import {
  Injectable,
  Logger,
  OnApplicationBootstrap,
  OnModuleDestroy,
} from "@nestjs/common";
import { Interval } from "@nestjs/schedule";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { Client } from "pg";
import { DataSource, Repository } from "typeorm";
import type { PostgresConnectionOptions } from "typeorm/driver/postgres/PostgresConnectionOptions";
import { analyzeTranscript, RiskLevel } from "@escronet/shared";
import { Alert } from "../../entities/alert.entity";
import { TranscriptionSession } from "../../entities/transcription-session.entity";
import { AlertsService } from "../alerts/alerts.service";
import { TranscriptionConfig } from "./transcription.config";

const CHANNEL = "transcription_done";
const SWEEP_MS = 5_000;
const MAX_RECONNECT_MS = 30_000;

/** Classifier labels as alert categories, in the regex's naming (CLASSIFIER_DEBUG_ALERTS). */
const CLASSIFIER_CATEGORY: Record<string, string> = {
  sms_code: "SMS_CODE_REQUEST",
  card_or_password: "CREDENTIAL_REQUEST",
  money_transfer: "MONEY_TRANSFER",
  remote_access: "TECH_SUPPORT",
};

/**
 * Turns finished transcripts into risk escalations.
 *
 * The worker sets a job to `transcribed`; a trigger NOTIFYs `transcription_done` with the
 * job id. This service listens on a **dedicated** pg connection (never used for other
 * queries — notifications can be lost on a busy connection) and also sweeps every 5 s for
 * rows a missed notification left behind (backend restart, reconnect).
 *
 * Each job is taken exactly once (`FOR UPDATE SKIP LOCKED`, safe with several backend
 * instances), its transcript is cleared in the same statement, and only then analysed —
 * the transcript lives in memory for the rest of the processing.
 */
@Injectable()
export class TranscriptionResultsService
  implements OnApplicationBootstrap, OnModuleDestroy
{
  private readonly logger = new Logger(TranscriptionResultsService.name);
  private client: Client | null = null;
  private reconnectMs = 1_000;
  private reconnectTimer: NodeJS.Timeout | null = null;
  private stopping = false;
  private sweeping = false;

  constructor(
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(TranscriptionSession)
    private readonly sessionRepo: Repository<TranscriptionSession>,
    @InjectRepository(Alert)
    private readonly alertRepo: Repository<Alert>,
    private readonly alerts: AlertsService,
    private readonly cfg: TranscriptionConfig,
  ) {}

  onApplicationBootstrap(): void {
    void this.listen();
  }

  async onModuleDestroy(): Promise<void> {
    this.stopping = true;
    if (this.reconnectTimer) clearTimeout(this.reconnectTimer);
    await this.client?.end().catch(() => undefined);
  }

  // ── LISTEN connection ───────────────────────────────────────────────────────

  private async listen(): Promise<void> {
    const o = this.db.options as PostgresConnectionOptions;
    const client = new Client({
      host: o.host,
      port: o.port,
      user: o.username,
      password: typeof o.password === "string" ? o.password : undefined,
      database: o.database,
      application_name: "escronet-backend-listener",
    });
    client.on("notification", (msg) => {
      if (msg.channel === CHANNEL && msg.payload)
        void this.processJob(msg.payload);
    });
    const onLost = (reason: string) => {
      if (this.client !== client) return;
      this.client = null;
      client.removeAllListeners();
      client.end().catch(() => undefined);
      this.scheduleReconnect(reason);
    };
    client.on("error", (err) => onLost(err.message));
    client.on("end", () => onLost("connection ended"));

    try {
      await client.connect();
      await client.query(`LISTEN ${CHANNEL}`);
      this.client = client;
      this.reconnectMs = 1_000;
      this.logger.log(`[listen] LISTEN ${CHANNEL}`);
      void this.sweep(); // catch up on anything finished while we were away
    } catch (err) {
      client.removeAllListeners();
      client.end().catch(() => undefined);
      this.scheduleReconnect(err instanceof Error ? err.message : String(err));
    }
  }

  private scheduleReconnect(reason: string): void {
    if (this.stopping) return;
    this.logger.warn(
      `[listen] lost (${reason}) — reconnecting in ${this.reconnectMs} ms`,
    );
    this.reconnectTimer = setTimeout(
      () => void this.listen(),
      this.reconnectMs,
    );
    this.reconnectMs = Math.min(this.reconnectMs * 2, MAX_RECONNECT_MS);
  }

  // ── Sweep (safety net for missed notifications) ─────────────────────────────

  @Interval(SWEEP_MS)
  async sweep(): Promise<void> {
    if (this.sweeping) return;
    this.sweeping = true;
    try {
      const rows: Array<{ id: string }> = await this.db.query(
        `SELECT id FROM transcription_jobs WHERE status = 'transcribed' ORDER BY finished_at LIMIT 50`,
      );
      for (const { id } of rows) await this.processJob(id);
    } catch (err) {
      this.logger.warn(`[sweep] ${String(err)}`);
    } finally {
      this.sweeping = false;
    }
  }

  // ── Per-job processing ──────────────────────────────────────────────────────

  async processJob(jobId: string): Promise<void> {
    try {
      // Take the job and clear its transcript atomically; RETURNING the CTE's columns
      // yields the transcript as it was before the update.
      // TypeORM returns [rows, rowCount] for UPDATE/DELETE on Postgres.
      const [rows]: [
        Array<{
          session_id: string;
          chunk_index: number;
          transcript: string | null;
          classifier_score: number | null;
          classifier_category: string | null;
          classifier_model: string | null;
        }>,
        number,
      ] = await this.db.query(
        `WITH j AS (
           SELECT id, session_id, chunk_index, transcript,
                  classifier_score, classifier_category, classifier_model
           FROM transcription_jobs
           WHERE id = $1 AND status = 'transcribed'
           FOR UPDATE SKIP LOCKED
         )
         UPDATE transcription_jobs t
         SET status = 'done', transcript = CASE WHEN $2 THEN t.transcript END, updated_at = now()
         FROM j WHERE t.id = j.id
         RETURNING j.session_id, j.chunk_index, j.transcript,
                   j.classifier_score, j.classifier_category, j.classifier_model`,
        [jobId, this.cfg.debugKeepTranscripts],
      );
      const job = rows[0];
      if (!job) return; // already handled (notification + sweep, or another instance)

      await this.recordChunk(job);

      const text = job.transcript?.trim() ?? "";
      if (!text) return;
      const result = analyzeTranscript(text);
      this.logger.log(
        `[analyze] job=${jobId} session=${job.session_id} chunk=${job.chunk_index} scam=${result.isScam}` +
          (result.isScam ? ` category=${result.category}` : "") +
          this.describeShadow(job.classifier_score, job.classifier_category, result.isScam),
      );
      if (result.isScam) {
        await this.escalate(job.session_id, job.chunk_index, {
          category: result.category,
          score: result.score,
          snippet: result.excerpt,
        });
        return;
      }

      // Local testing only (CLASSIFIER_DEBUG_ALERTS): a confident classifier escalates too,
      // once a run of consecutive chunks agrees. One confident chunk is often a short reply
      // with no red flag in it ("Bring the kids too." scored 0.985 in a family call), and in
      // real calls those were followed by a low chunk; a scam keeps scoring high, though not
      // always over the threshold ("Только на карте" 0.99, then "я возьму ручку" 0.92).
      if (
        this.cfg.debugClassifierAlerts &&
        job.classifier_score != null &&
        job.classifier_score >= this.cfg.debugClassifierSupportThreshold &&
        (await this.classifierRunAgrees(job.session_id, job.chunk_index))
      ) {
        await this.escalate(job.session_id, job.chunk_index, {
          category: CLASSIFIER_CATEGORY[job.classifier_category ?? ""] ?? "CLASSIFIER",
          score: job.classifier_score,
          // No matched phrase to quote: the start of the chunk, digits hidden like the regex excerpt.
          snippet: text.slice(0, 120).replace(/\d/g, "•"),
        });
      }
    } catch (err) {
      this.logger.error(`[processJob] job=${jobId} failed: ${String(err)}`);
    }
  }

  /**
   * True when the chunk sits in a run of consecutive chunks (by index, so chunks that finish
   * out of order still count) at least debugClassifierAlertChunks long, every one scoring at
   * or above the support threshold and one at or above the shadow threshold. A chunk without
   * a score (silence, too short to classify) breaks the run.
   */
  private async classifierRunAgrees(sessionId: string, chunkIndex: number): Promise<boolean> {
    const rows: Array<{ chunk_index: number; classifier_score: number }> = await this.db.query(
      `SELECT chunk_index, classifier_score FROM transcription_jobs
       WHERE session_id = $1 AND classifier_score >= $2`,
      [sessionId, this.cfg.debugClassifierSupportThreshold],
    );
    const score = new Map(rows.map((r) => [r.chunk_index, Number(r.classifier_score)]));
    if (!score.has(chunkIndex)) return false;
    let first = chunkIndex;
    let last = chunkIndex;
    while (score.has(first - 1)) first--;
    while (score.has(last + 1)) last++;
    let strong = false;
    for (let i = first; i <= last; i++) {
      if ((score.get(i) ?? 0) >= this.cfg.classifierShadowThreshold) strong = true;
    }
    return strong && last - first + 1 >= this.cfg.debugClassifierAlertChunks;
  }

  /** Log suffix for the shadow classifier's verdict (score and category only, never text). */
  private describeShadow(score: number | null, category: string | null, regexHit: boolean): string {
    if (score == null) return "";
    const hit = score >= this.cfg.classifierShadowThreshold;
    return ` classifier=${score.toFixed(2)}/${category}${hit !== regexHit ? " (disagrees)" : ""}`;
  }

  /**
   * Counts the chunk as done and folds its shadow classifier verdict into the session:
   * highest score and its category, the first chunk at or above the threshold. All SET
   * expressions read the row as it was before this update.
   */
  private async recordChunk(job: {
    session_id: string;
    chunk_index: number;
    classifier_score: number | null;
    classifier_category: string | null;
    classifier_model: string | null;
  }): Promise<void> {
    if (job.classifier_score == null) {
      await this.sessionRepo.increment({ id: job.session_id }, "chunksDone", 1);
      return;
    }
    await this.db.query(
      `UPDATE transcription_sessions SET
         chunks_done = chunks_done + 1,
         classifier_chunks = classifier_chunks + 1,
         classifier_model = $4,
         classifier_category = CASE WHEN classifier_score IS NULL OR $2 > classifier_score
                                    THEN $3 ELSE classifier_category END,
         classifier_score = GREATEST(classifier_score, $2),
         classifier_hit_chunk = CASE WHEN $2 >= $6
                                     THEN LEAST(classifier_hit_chunk, $5) ELSE classifier_hit_chunk END,
         updated_at = now()
       WHERE id = $1`,
      [
        job.session_id,
        job.classifier_score,
        job.classifier_category,
        job.classifier_model,
        job.chunk_index,
        this.cfg.classifierShadowThreshold,
      ],
    );
  }

  /** First match of a session only: mark it, drop its pending chunks, raise the alert. */
  private async escalate(
    sessionId: string,
    chunkIndex: number,
    evidence: { category: string; score: number; snippet: string },
  ): Promise<void> {
    const [updated]: [
      Array<{
        user_id: string;
        caller_hash: string;
        call_started_at: Date;
        status: string;
      }>,
      number,
    ] = await this.db.query(
      `UPDATE transcription_sessions
       SET escalated_at = now(), escalated_chunk = $5, category = $2, score = $3, transcript_snippet = $4,
           updated_at = now()
       WHERE id = $1 AND escalated_at IS NULL
       RETURNING user_id, caller_hash, call_started_at, status`,
      [sessionId, evidence.category, evidence.score, evidence.snippet, chunkIndex],
    );
    const session = updated[0];
    if (!session) return; // an earlier chunk already escalated this call

    // HIGH is the transcript ceiling (HIGHEST comes from the OTP SMS on the phone), so the
    // remaining chunks can't change anything — stop spending GPU on them.
    await this.db.query(
      `DELETE FROM transcription_jobs WHERE session_id = $1 AND status = 'queued'`,
      [sessionId],
    );

    const input = {
      riskLevel: RiskLevel.HIGH,
      category: evidence.category,
      score: evidence.score,
      transcriptSnippet: evidence.snippet,
    };
    const alert = await this.alertRepo.findOne({
      where: { callSessionId: sessionId, userId: session.user_id },
      select: ["id"],
    });
    if (alert) {
      await this.alerts.updateAlertRisk(alert.id, session.user_id, input);
    } else {
      // No alert yet (match before the 30 s threshold alert arrived): create it. Idempotent
      // on callSessionId, so a concurrent create from the phone returns this same alert.
      const { alertId } = await this.alerts.createAlert(session.user_id, {
        ...input,
        callerHash: session.caller_hash,
        callStartedAt: new Date(session.call_started_at).toISOString(),
        detectedAt: new Date().toISOString(),
        callSessionId: sessionId,
      });
      // Late result for a call that already ended: record it, but don't leave it "active".
      if (session.status === "ended")
        await this.alerts.updateAlertStatus(alertId, session.user_id, "hung");
    }
    this.logger.log(
      `[escalate] session=${sessionId} → HIGH (${evidence.category})`,
    );
  }
}
