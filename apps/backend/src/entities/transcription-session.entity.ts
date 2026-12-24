import { Column, Entity, Index, JoinColumn, ManyToOne, OneToMany } from "typeorm";
import type { TranscriptionLanguage, TranscriptionSessionStatus } from "@escronet/shared";
import { BaseEntity } from "./base-entity";
import { User } from "./user.entity";
import { TranscriptionJob } from "./transcription-job.entity";

/**
 * One monitored call using server-side transcription. The id is generated on the phone
 * (one UUID per call) so creating the session is idempotent and the alert can be linked
 * through alerts.call_session_id. See docs/server-transcription.md.
 */
@Entity("transcription_sessions")
@Index("IDX_transcription_sessions_user_status", ["userId", "status"])
export class TranscriptionSession extends BaseEntity {
  @Column({ name: "user_id", type: "uuid" })
  userId!: string;

  @ManyToOne(() => User, { onDelete: "CASCADE" })
  @JoinColumn({ name: "user_id" })
  user!: User;

  @Column({ name: "caller_hash", type: "varchar", length: 128 })
  callerHash!: string;

  @Column({ name: "call_started_at", type: "timestamptz" })
  callStartedAt!: Date;

  @Column({ name: "language", type: "varchar", length: 8, default: "auto" })
  language!: TranscriptionLanguage;

  @Column({ name: "status", type: "varchar", length: 16, default: "active" })
  status!: TranscriptionSessionStatus;

  /** First scam match. Once set, further chunks are refused (one escalation per call). */
  @Column({ name: "escalated_at", type: "timestamptz", nullable: true })
  escalatedAt!: Date | null;

  @Column({ name: "category", type: "varchar", length: 64, nullable: true })
  category!: string | null;

  @Column({ name: "score", type: "float", nullable: true })
  score!: number | null;

  @Column({ name: "transcript_snippet", type: "text", nullable: true })
  transcriptSnippet!: string | null;

  /** Chunk whose regex match escalated the session. */
  @Column({ name: "escalated_chunk", type: "integer", nullable: true })
  escalatedChunk!: number | null;

  // ── Shadow scam classifier (docs/server-transcription.md#scam-classifier-shadow-mode) ──
  // Recorded for comparison with the regex; rolled up into classifier_shadow_daily when the
  // session is deleted. Never raises an alert.

  /** Highest chunk score of the session. */
  @Column({ name: "classifier_score", type: "real", nullable: true })
  classifierScore!: number | null;

  /** Category of the highest-scoring chunk. */
  @Column({ name: "classifier_category", type: "varchar", length: 32, nullable: true })
  classifierCategory!: string | null;

  @Column({ name: "classifier_model", type: "varchar", length: 32, nullable: true })
  classifierModel!: string | null;

  /** First chunk scoring at or above CLASSIFIER_SHADOW_THRESHOLD. */
  @Column({ name: "classifier_hit_chunk", type: "integer", nullable: true })
  classifierHitChunk!: number | null;

  @Column({ name: "classifier_chunks", type: "integer", default: 0 })
  classifierChunks!: number;

  @Column({ name: "chunks_received", type: "integer", default: 0 })
  chunksReceived!: number;

  @Column({ name: "chunks_done", type: "integer", default: 0 })
  chunksDone!: number;

  @Column({ name: "ended_at", type: "timestamptz", nullable: true })
  endedAt!: Date | null;

  @OneToMany(() => TranscriptionJob, (job) => job.session)
  jobs!: TranscriptionJob[];
}
