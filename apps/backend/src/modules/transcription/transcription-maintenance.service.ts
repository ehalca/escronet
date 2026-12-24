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
 * - jobs and sessions past retention are deleted; sessions' shadow classifier results are
 *   first rolled up into `classifier_shadow_daily`.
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
    // Sessions leave with their shadow classifier comparison rolled up into anonymous daily
    // counts, in the same statement so nothing is counted twice or lost.
    const [{ n: deletedSessions }]: Array<{ n: number }> = await this.db.query(
      `WITH gone AS (
         DELETE FROM transcription_sessions WHERE created_at < now() - make_interval(secs => $1)
         RETURNING created_at, escalated_at, escalated_chunk, classifier_model,
                   classifier_hit_chunk, classifier_chunks
       ), rolled AS (
         INSERT INTO classifier_shadow_daily AS d
           (day, model, threshold, sessions, both_hits, regex_only, classifier_only, classifier_earlier, chunks)
         SELECT (created_at AT TIME ZONE 'UTC')::date, classifier_model, $2, count(*),
                count(*) FILTER (WHERE escalated_at IS NOT NULL AND classifier_hit_chunk IS NOT NULL),
                count(*) FILTER (WHERE escalated_at IS NOT NULL AND classifier_hit_chunk IS NULL),
                count(*) FILTER (WHERE escalated_at IS NULL AND classifier_hit_chunk IS NOT NULL),
                count(*) FILTER (WHERE classifier_hit_chunk < escalated_chunk),
                sum(classifier_chunks)
         FROM gone WHERE classifier_chunks > 0 AND classifier_model IS NOT NULL
         GROUP BY 1, 2
         ON CONFLICT (day, model) DO UPDATE SET
           threshold = EXCLUDED.threshold,
           sessions = d.sessions + EXCLUDED.sessions,
           both_hits = d.both_hits + EXCLUDED.both_hits,
           regex_only = d.regex_only + EXCLUDED.regex_only,
           classifier_only = d.classifier_only + EXCLUDED.classifier_only,
           classifier_earlier = d.classifier_earlier + EXCLUDED.classifier_earlier,
           chunks = d.chunks + EXCLUDED.chunks,
           updated_at = now()
       )
       SELECT count(*)::int AS n FROM gone`,
      [retentionSecs, this.cfg.classifierShadowThreshold],
    );
    return { requeued, failed, expired, endedSessions, deletedJobs, deletedSessions };
  }
}
