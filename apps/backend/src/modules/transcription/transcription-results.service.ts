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
import { analyzeTranscript, maskedSnippet, RiskLevel } from "@escronet/shared";
import { Alert } from "../../entities/alert.entity";
import { TranscriptionSession } from "../../entities/transcription-session.entity";
import { AlertsService } from "../alerts/alerts.service";

const CHANNEL = "transcription_done";
const SWEEP_MS = 5_000;
const MAX_RECONNECT_MS = 30_000;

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
        }>,
        number,
      ] = await this.db.query(
        `WITH j AS (
           SELECT id, session_id, chunk_index, transcript FROM transcription_jobs
           WHERE id = $1 AND status = 'transcribed'
           FOR UPDATE SKIP LOCKED
         )
         UPDATE transcription_jobs t
         SET status = 'done', transcript = NULL, updated_at = now()
         FROM j WHERE t.id = j.id
         RETURNING j.session_id, j.chunk_index, j.transcript`,
        [jobId],
      );
      const job = rows[0];
      if (!job) return; // already handled (notification + sweep, or another instance)

      await this.sessionRepo.increment({ id: job.session_id }, "chunksDone", 1);

      const text = job.transcript?.trim() ?? "";
      if (!text) return;
      const result = analyzeTranscript(text);
      this.logger.log(
        `[analyze] job=${jobId} session=${job.session_id} chunk=${job.chunk_index} scam=${result.isScam}` +
          (result.isScam ? ` category=${result.category}` : ""),
      );
      if (!result.isScam) return;

      await this.escalate(job.session_id, {
        category: result.category,
        score: result.score,
        snippet: maskedSnippet(text),
      });
    } catch (err) {
      this.logger.error(`[processJob] job=${jobId} failed: ${String(err)}`);
    }
  }

  /** First match of a session only: mark it, drop its pending chunks, raise the alert. */
  private async escalate(
    sessionId: string,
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
       SET escalated_at = now(), category = $2, score = $3, transcript_snippet = $4, updated_at = now()
       WHERE id = $1 AND escalated_at IS NULL
       RETURNING user_id, caller_hash, call_started_at, status`,
      [sessionId, evidence.category, evidence.score, evidence.snippet],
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
