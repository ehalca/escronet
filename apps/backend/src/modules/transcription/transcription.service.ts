import {
  ConflictException,
  ForbiddenException,
  HttpException,
  HttpStatus,
  Injectable,
  Logger,
  NotFoundException,
  PayloadTooLargeException,
  ServiceUnavailableException,
  BadRequestException,
} from "@nestjs/common";
import { InjectDataSource, InjectRepository } from "@nestjs/typeorm";
import { DataSource, Repository } from "typeorm";
import { RiskLevel } from "@escronet/shared";
import type {
  OpenTranscriptionSessionInput,
  OpenTranscriptionSessionResponse,
  ServerTranscriptionSettings,
  TranscriptionQueueHealth,
  TranscriptionSessionState,
  UpdateDevicePerformanceInput,
  UpdateServerTranscriptionInput,
  UploadTranscriptionChunkInput,
  UploadTranscriptionChunkResponse,
} from "@escronet/shared";
import { TranscriptionSession } from "../../entities/transcription-session.entity";
import { User } from "../../entities/user.entity";
import { TranscriptionConfig } from "./transcription.config";

/** Minimal shape of a multer memory-storage file (avoids a dependency on @types/multer). */
export type UploadedAudio = { buffer: Buffer; size: number };

/** An active session with no upload for this long belongs to a call that is over. */
const STALE_SESSION_SECONDS = 120;

/**
 * Sessions, chunk uploads and the user's opt-in, for server-side transcription.
 * Results are handled by TranscriptionResultsService, housekeeping by
 * TranscriptionMaintenanceService. See docs/server-transcription.md.
 *
 * Status codes the phone acts on: 503 → transcribe on-device; 409 → stop uploading
 * (session escalated or ended); 403 → no current consent (stop and turn the mode off).
 */
@Injectable()
export class TranscriptionService {
  private readonly logger = new Logger(TranscriptionService.name);

  constructor(
    private readonly cfg: TranscriptionConfig,
    @InjectDataSource() private readonly db: DataSource,
    @InjectRepository(TranscriptionSession)
    private readonly sessionRepo: Repository<TranscriptionSession>,
    @InjectRepository(User)
    private readonly userRepo: Repository<User>,
  ) {}

  // ── Settings / consent ──────────────────────────────────────────────────────

  async getSettings(userId: string): Promise<ServerTranscriptionSettings> {
    const user = await this.userRepo.findOneBy({ id: userId });
    if (!user) throw new NotFoundException("User not found");
    return this.toSettings(user);
  }

  async updateSettings(userId: string, input: UpdateServerTranscriptionInput): Promise<ServerTranscriptionSettings> {
    const user = await this.userRepo.findOneBy({ id: userId });
    if (!user) throw new NotFoundException("User not found");

    if (input.enabled) {
      if (input.consentVersion !== this.cfg.consentVersion) {
        throw new BadRequestException({
          message: "Consent to the current version is required",
          requiredConsentVersion: this.cfg.consentVersion,
        });
      }
      user.serverTranscriptionEnabled = true;
      user.serverTranscriptionConsentVersion = input.consentVersion;
      user.serverTranscriptionConsentAt = new Date();
      await this.userRepo.save(user);
      this.logger.log(`[settings] user=${userId} enabled server transcription (consent v${input.consentVersion})`);
    } else {
      user.serverTranscriptionEnabled = false;
      await this.userRepo.save(user);
      await this.purgeUserAudio(userId);
      this.logger.log(`[settings] user=${userId} disabled server transcription — queued audio purged`);
    }
    return this.toSettings(user);
  }

  async updateDevicePerformance(userId: string, input: UpdateDevicePerformanceInput): Promise<void> {
    await this.userRepo.update({ id: userId }, { deviceTier: input.tier, deviceRtf: input.rtf });
  }

  /**
   * Opt-out: drop every chunk of this user that is not transcribed yet and end their open
   * sessions. A worker holding one of the deleted rows finds its lease gone and discards
   * the result.
   */
  private async purgeUserAudio(userId: string): Promise<void> {
    await this.db.query(
      `DELETE FROM transcription_jobs j USING transcription_sessions s
       WHERE j.session_id = s.id AND s.user_id = $1 AND j.status IN ('queued', 'processing')`,
      [userId],
    );
    await this.db.query(
      `UPDATE transcription_sessions SET status = 'ended', ended_at = now(), updated_at = now()
       WHERE user_id = $1 AND status = 'active'`,
      [userId],
    );
  }

  private toSettings(user: User): ServerTranscriptionSettings {
    return {
      available: this.cfg.enabled,
      enabled: user.serverTranscriptionEnabled,
      consentVersion: user.serverTranscriptionConsentVersion,
      consentAt: user.serverTranscriptionConsentAt?.toISOString() ?? null,
      requiredConsentVersion: this.cfg.consentVersion,
    };
  }

  private hasCurrentConsent(user: Pick<User, "serverTranscriptionEnabled" | "serverTranscriptionConsentVersion">) {
    return user.serverTranscriptionEnabled && user.serverTranscriptionConsentVersion === this.cfg.consentVersion;
  }

  private async requireConsent(userId: string): Promise<void> {
    const user = await this.userRepo.findOne({
      where: { id: userId },
      select: ["id", "serverTranscriptionEnabled", "serverTranscriptionConsentVersion"],
    });
    if (!user || !this.hasCurrentConsent(user)) {
      throw new ForbiddenException({
        message: "Server transcription is not enabled for this user",
        requiredConsentVersion: this.cfg.consentVersion,
      });
    }
  }

  // ── Sessions ────────────────────────────────────────────────────────────────

  async openSession(userId: string, input: OpenTranscriptionSessionInput): Promise<OpenTranscriptionSessionResponse> {
    this.requireAvailable();
    await this.requireConsent(userId);

    // Idempotent: the phone retries with the same id.
    const existing = await this.sessionRepo.findOneBy({ id: input.sessionId });
    if (existing) {
      if (existing.userId !== userId) throw new ConflictException("Session id already in use");
      return { sessionId: existing.id, status: existing.status };
    }

    // A crashed or killed app never calls /end. Close this user's sessions that have been
    // silent (no chunk) for longer than STALE_SESSION_SECONDS so they don't block new calls.
    // Chunks arrive every 15 s, so a live call is never this quiet.
    const [, closedStale] = await this.db.query(
      `UPDATE transcription_sessions SET status = 'ended', ended_at = now(), updated_at = now()
       WHERE user_id = $1 AND status = 'active' AND updated_at < now() - make_interval(secs => $2)`,
      [userId, STALE_SESSION_SECONDS],
    );
    if (closedStale) this.logger.log(`[openSession] user=${userId} closed ${closedStale} stale session(s)`);

    const active = await this.sessionRepo.countBy({ userId, status: "active" });
    if (active >= this.cfg.maxActiveSessionsPerUser) {
      throw new HttpException("Too many active sessions", HttpStatus.TOO_MANY_REQUESTS);
    }
    await this.requireQueueCapacity();

    const session = this.sessionRepo.create({
      id: input.sessionId,
      userId,
      callerHash: input.callerHash,
      callStartedAt: new Date(input.callStartedAt),
      language: input.language, // the app's UI language — stored for reference, never forced
      status: "active",
    });
    await this.sessionRepo.insert(session);
    this.logger.log(`[openSession] session=${session.id} user=${userId}`);
    return { sessionId: session.id, status: "active" };
  }

  async uploadChunk(
    userId: string,
    sessionId: string,
    meta: UploadTranscriptionChunkInput,
    file: UploadedAudio | undefined,
  ): Promise<UploadTranscriptionChunkResponse> {
    this.requireAvailable();
    if (!file || file.size === 0) throw new BadRequestException("audio file part is required");
    if (file.size > this.cfg.maxChunkBytes) throw new PayloadTooLargeException();

    const session = await this.requireOwnSession(userId, sessionId);
    if (session.escalatedAt) throw new ConflictException({ message: "Session already escalated", reason: "escalated" });
    if (session.status !== "active") throw new ConflictException({ message: "Session ended", reason: "ended" });
    await this.requireConsent(userId); // the user may have opted out mid-call

    // Retried upload of a chunk we already have → same job, no new work.
    const [dup] = await this.db.query(
      `SELECT id FROM transcription_jobs WHERE session_id = $1 AND chunk_index = $2`,
      [sessionId, meta.chunkIndex],
    );
    if (dup) return { jobId: dup.id, queueDepth: await this.queueDepth() };

    // Abuse guard: chunks are 15 s apart; refuse a burst of new ones.
    const [last] = await this.db.query(
      `SELECT extract(epoch FROM now() - max(enqueued_at)) * 1000 AS ms FROM transcription_jobs WHERE session_id = $1`,
      [sessionId],
    );
    if (last?.ms != null && Number(last.ms) < this.cfg.minChunkIntervalMs) {
      throw new HttpException("Chunks are arriving too fast", HttpStatus.TOO_MANY_REQUESTS);
    }

    await this.requireQueueCapacity();

    // Let the worker detect the language (restricted to ru/ro/en) until a chunk reports one
    // it is sure of, then force that one. The worker leaves result_language NULL for an unsure
    // detection: forcing a wrong language makes Whisper translate the rest of the call.
    const [lang] = await this.db.query(
      `SELECT result_language FROM transcription_jobs
       WHERE session_id = $1 AND result_language IS NOT NULL
       ORDER BY finished_at DESC LIMIT 1`,
      [sessionId],
    );

    const rows: Array<{ id: string }> = await this.db.query(
      `INSERT INTO transcription_jobs (session_id, chunk_index, audio, audio_format, language, deadline_at)
       VALUES ($1, $2, $3, $4, $5, now() + make_interval(secs => $6))
       ON CONFLICT (session_id, chunk_index) DO NOTHING
       RETURNING id`,
      [sessionId, meta.chunkIndex, file.buffer, meta.audioFormat, lang?.result_language ?? "auto", this.cfg.jobDeadlineSeconds],
    );
    let jobId = rows[0]?.id;
    if (!jobId) {
      // Lost a race with a concurrent retry of the same chunk.
      const [row] = await this.db.query(
        `SELECT id FROM transcription_jobs WHERE session_id = $1 AND chunk_index = $2`,
        [sessionId, meta.chunkIndex],
      );
      jobId = row.id;
    } else {
      await this.sessionRepo.increment({ id: sessionId }, "chunksReceived", 1);
    }
    return { jobId, queueDepth: await this.queueDepth() };
  }

  async getSessionState(userId: string, sessionId: string): Promise<TranscriptionSessionState> {
    const session = await this.requireOwnSession(userId, sessionId);
    const [lag] = await this.db.query(
      `SELECT coalesce(extract(epoch FROM now() - min(enqueued_at)), 0)::float AS seconds
       FROM transcription_jobs
       WHERE session_id = $1 AND status IN ('queued', 'processing', 'transcribed')`,
      [sessionId],
    );
    const escalated = session.escalatedAt != null;
    return {
      status: session.status,
      escalated,
      riskLevel: escalated ? RiskLevel.HIGH : undefined,
      category: session.category ?? undefined,
      score: session.score ?? undefined,
      transcriptSnippet: session.transcriptSnippet ?? undefined,
      chunksDone: session.chunksDone,
      lagSeconds: Math.round(Number(lag?.seconds ?? 0) * 10) / 10,
    };
  }

  /** Queued chunks keep their deadline: a late match still escalates the call's alert. */
  async endSession(userId: string, sessionId: string): Promise<void> {
    const session = await this.requireOwnSession(userId, sessionId);
    if (session.status === "ended") return;
    session.status = "ended";
    session.endedAt = new Date();
    await this.sessionRepo.save(session);
  }

  // ── Queue health ────────────────────────────────────────────────────────────

  async health(): Promise<TranscriptionQueueHealth> {
    const [row] = await this.db.query(
      `SELECT count(*) FILTER (WHERE status IN ('queued', 'processing'))::int AS depth,
              coalesce(extract(epoch FROM now() - min(enqueued_at) FILTER (WHERE status = 'queued')), 0)::float AS oldest,
              count(DISTINCT locked_by) FILTER (WHERE started_at > now() - interval '5 minutes')::int AS workers
       FROM transcription_jobs`,
    );
    return {
      available: this.cfg.enabled,
      queueDepth: row.depth,
      maxQueue: this.cfg.maxQueue,
      oldestQueuedSeconds: Math.round(row.oldest * 10) / 10,
      workersSeen: row.workers,
    };
  }

  // ── helpers ─────────────────────────────────────────────────────────────────

  private requireAvailable(): void {
    if (!this.cfg.enabled) {
      throw new ServiceUnavailableException({ message: "Server transcription is disabled", fallback: "local", reason: "disabled" });
    }
  }

  private async queueDepth(): Promise<number> {
    const [row] = await this.db.query(
      `SELECT count(*)::int AS n FROM transcription_jobs WHERE status IN ('queued', 'processing')`,
    );
    return row.n;
  }

  private async requireQueueCapacity(): Promise<void> {
    const depth = await this.queueDepth();
    if (depth >= this.cfg.maxQueue) {
      this.logger.warn(`[admission] queue full (${depth}/${this.cfg.maxQueue}) — phone falls back to on-device`);
      throw new ServiceUnavailableException({ message: "Transcription queue is full", fallback: "local", reason: "busy" });
    }
  }

  private async requireOwnSession(userId: string, sessionId: string): Promise<TranscriptionSession> {
    const session = await this.sessionRepo.findOneBy({ id: sessionId, userId });
    if (!session) throw new NotFoundException("Session not found");
    return session;
  }
}
