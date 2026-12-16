import { Injectable, Logger } from "@nestjs/common";
import { Cron, CronExpression } from "@nestjs/schedule";
import { InjectDataSource } from "@nestjs/typeorm";
import { DataSource } from "typeorm";
import { TranscriptionConfig } from "./transcription.config";

/**
 * Queue housekeeping, every 30 s:
 * - jobs whose worker died mid-chunk (lease expired) go back to `queued`, or `failed`
 *   once out of attempts;
 * - queued jobs past their deadline are `expired` (too late to help a live call);
 * - active sessions older than the max call length are ended;
 * - jobs and sessions past retention are deleted.
 * Whenever a job ends badly its audio is dropped.
 */
@Injectable()
export class TranscriptionMaintenanceService {
  private readonly logger = new Logger(TranscriptionMaintenanceService.name);
  private running = false;

  constructor(
    private readonly cfg: TranscriptionConfig,
    @InjectDataSource() private readonly db: DataSource,
  ) {}

  @Cron(CronExpression.EVERY_30_SECONDS)
  async run(): Promise<void> {
    if (this.running) return;
    this.running = true;
    try {
      const counts = await this.runOnce();
      const total = Object.values(counts).reduce((a, b) => a + b, 0);
      if (total > 0) this.logger.log(`[maintenance] ${JSON.stringify(counts)}`);
    } catch (err) {
      this.logger.warn(`[maintenance] ${String(err)}`);
    } finally {
      this.running = false;
    }
  }

  /** One pass; returns how many rows each step touched. */
  async runOnce(): Promise<Record<string, number>> {
    const [, requeued] = await this.db.query(
      `UPDATE transcription_jobs
       SET status = 'queued', locked_by = NULL, lease_expires_at = NULL,
           error = 'lease expired', updated_at = now()
       WHERE status = 'processing' AND lease_expires_at < now() AND attempts < $1`,
      [this.cfg.maxAttempts],
    );
    const [, failed] = await this.db.query(
      `UPDATE transcription_jobs
       SET status = 'failed', audio = NULL, locked_by = NULL, lease_expires_at = NULL,
           error = 'lease expired, out of attempts', finished_at = now(), updated_at = now()
       WHERE status = 'processing' AND lease_expires_at < now() AND attempts >= $1`,
      [this.cfg.maxAttempts],
    );
    const [, expired] = await this.db.query(
      `UPDATE transcription_jobs
       SET status = 'expired', audio = NULL, finished_at = now(), updated_at = now()
       WHERE status = 'queued' AND deadline_at < now()`,
    );
    const [, endedSessions] = await this.db.query(
      `UPDATE transcription_sessions SET status = 'ended', ended_at = now(), updated_at = now()
       WHERE status = 'active' AND created_at < now() - make_interval(secs => $1)`,
      [this.cfg.sessionMaxAgeMs / 1000],
    );
    const retentionSecs = this.cfg.retentionMs / 1000;
    const [, deletedJobs] = await this.db.query(
      `DELETE FROM transcription_jobs WHERE enqueued_at < now() - make_interval(secs => $1)`,
      [retentionSecs],
    );
    const [, deletedSessions] = await this.db.query(
      `DELETE FROM transcription_sessions WHERE created_at < now() - make_interval(secs => $1)`,
      [retentionSecs],
    );
    return { requeued, failed, expired, endedSessions, deletedJobs, deletedSessions };
  }
}
