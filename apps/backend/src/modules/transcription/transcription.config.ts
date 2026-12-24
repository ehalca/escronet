import { Injectable, Logger } from "@nestjs/common";
import { ConfigService } from "@nestjs/config";

/** Server-side transcription settings (see docs/server-transcription.md). */
@Injectable()
export class TranscriptionConfig {
  /** Feature flag. Off: sessions and uploads get 503, phones stay on-device. */
  readonly enabled: boolean;
  /** Version of the consent text users must have agreed to. Bump it when the text changes. */
  readonly consentVersion: string;
  /** Admission control: queued + processing jobs above this → 503 (phone transcribes locally). */
  readonly maxQueue: number;
  /** A queued job older than this is expired instead of transcribed. */
  readonly jobDeadlineSeconds: number;
  readonly maxChunkBytes: number;
  /** Minimum spacing between two new chunks of one session (chunks are 15 s). */
  readonly minChunkIntervalMs: number;
  readonly maxActiveSessionsPerUser: number;
  /** Active sessions older than this are ended (the call is certainly over). */
  readonly sessionMaxAgeMs: number;
  /** Jobs and sessions are deleted after this. */
  readonly retentionMs: number;
  readonly maxAttempts: number;
  /**
   * Shadow scam classifier: a chunk scoring at or above this counts as a classifier hit
   * in the comparison with the regex. Recorded only, never alerts.
   */
  readonly classifierShadowThreshold: number;
  /**
   * LOCAL TESTING ONLY. Keeps each chunk's transcript in transcription_jobs instead of
   * clearing it once analysed, so test calls can be read back. Ignored in production.
   */
  readonly debugKeepTranscripts: boolean;
  /**
   * LOCAL TESTING ONLY. Lets a classifier score at or above classifierShadowThreshold
   * escalate the call like a regex match (alert, guardian push). Ignored in production.
   */
  readonly debugClassifierAlerts: boolean;
  /**
   * With debugClassifierAlerts: how many consecutive chunks of a call must score at or above
   * debugClassifierSupportThreshold, at least one of them at or above classifierShadowThreshold.
   */
  readonly debugClassifierAlertChunks: number;
  /** With debugClassifierAlerts: the lower score the other chunks of the run need. */
  readonly debugClassifierSupportThreshold: number;

  constructor(config: ConfigService) {
    const num = (key: string, fallback: number) => Number(config.get<string>(key, String(fallback)));
    this.enabled = config.get<string>("SERVER_TRANSCRIPTION_ENABLED", "false") === "true";
    this.consentVersion = config.get<string>("SERVER_TRANSCRIPTION_CONSENT_VERSION", "6");
    this.maxQueue = num("TRANSCRIBE_MAX_QUEUE", 6);
    this.jobDeadlineSeconds = num("TRANSCRIBE_JOB_DEADLINE_SECONDS", 120);
    this.maxChunkBytes = num("TRANSCRIBE_MAX_CHUNK_BYTES", 256 * 1024);
    this.minChunkIntervalMs = num("TRANSCRIBE_MIN_CHUNK_INTERVAL_MS", 8_000);
    this.maxActiveSessionsPerUser = num("TRANSCRIBE_MAX_ACTIVE_SESSIONS", 2);
    this.sessionMaxAgeMs = num("TRANSCRIBE_SESSION_MAX_AGE_MINUTES", 240) * 60_000;
    this.retentionMs = num("TRANSCRIBE_RETENTION_HOURS", 24) * 3_600_000;
    this.maxAttempts = num("TRANSCRIBE_MAX_ATTEMPTS", 2); // must match the worker's JOB_MAX_ATTEMPTS
    this.classifierShadowThreshold = num("CLASSIFIER_SHADOW_THRESHOLD", 0.95);
    const logger = new Logger("TranscriptionConfig");
    const production = process.env.NODE_ENV === "production";
    const debugFlag = (key: string): boolean => {
      if (config.get<string>(key, "false") !== "true") return false;
      if (production) {
        logger.error(`${key}=true is ignored in production`);
        return false;
      }
      logger.warn(`${key}=true — local testing only`);
      return true;
    };
    this.debugKeepTranscripts = debugFlag("TRANSCRIBE_DEBUG_KEEP_TRANSCRIPTS");
    this.debugClassifierAlerts = debugFlag("CLASSIFIER_DEBUG_ALERTS");
    this.debugClassifierAlertChunks = Math.max(1, num("CLASSIFIER_DEBUG_ALERT_CHUNKS", 2));
    this.debugClassifierSupportThreshold = Math.min(
      this.classifierShadowThreshold,
      num("CLASSIFIER_DEBUG_SUPPORT_THRESHOLD", 0.9),
    );
    logger.log(
      `server transcription ${this.enabled ? "ENABLED" : "disabled"} (consent v${this.consentVersion}, max queue ${this.maxQueue})`,
    );
  }
}
