import { Column, Entity, Index, JoinColumn, ManyToOne, Unique } from "typeorm";
import type {
  TranscriptionAudioFormat,
  TranscriptionJobStatus,
  TranscriptionLanguage,
} from "@escronet/shared";
import { BaseEntity } from "./base-entity";
import { TranscriptionSession } from "./transcription-session.entity";

/**
 * Queue row: one 15 s audio chunk waiting for / undergoing transcription.
 *
 * The table is UNLOGGED (set in its migration; TypeORM can't express it) so audio never
 * reaches the WAL, replicas or WAL-based backups. Workers claim rows with
 * `FOR UPDATE SKIP LOCKED`; triggers NOTIFY `transcription_jobs` when a row becomes
 * `queued` and `transcription_done` when it becomes `transcribed`.
 * `audio` and `transcript` are cleared as soon as they are no longer needed.
 */
@Entity("transcription_jobs")
@Unique("UQ_transcription_jobs_session_chunk", ["sessionId", "chunkIndex"])
@Index("IDX_transcription_jobs_queued", ["priority", "enqueuedAt"], { where: `"status" = 'queued'` })
@Index("IDX_transcription_jobs_processing", ["leaseExpiresAt"], { where: `"status" = 'processing'` })
@Index("IDX_transcription_jobs_transcribed", ["finishedAt"], { where: `"status" = 'transcribed'` })
@Index("IDX_transcription_jobs_enqueued_at", ["enqueuedAt"])
export class TranscriptionJob extends BaseEntity {
  @Column({ name: "session_id", type: "uuid" })
  sessionId!: string;

  @ManyToOne(() => TranscriptionSession, (s) => s.jobs, { onDelete: "CASCADE" })
  @JoinColumn({ name: "session_id" })
  session!: TranscriptionSession;

  @Column({ name: "chunk_index", type: "integer" })
  chunkIndex!: number;

  /** Never selected by default — load it explicitly when needed. */
  @Column({ name: "audio", type: "bytea", nullable: true, select: false })
  audio!: Buffer | null;

  @Column({ name: "audio_format", type: "varchar", length: 16, default: "m4a-aac" })
  audioFormat!: TranscriptionAudioFormat;

  @Column({ name: "language", type: "varchar", length: 8, default: "auto" })
  language!: TranscriptionLanguage;

  @Column({ name: "status", type: "varchar", length: 16, default: "queued" })
  status!: TranscriptionJobStatus;

  @Column({ name: "priority", type: "smallint", default: 0 })
  priority!: number;

  @Column({ name: "attempts", type: "smallint", default: 0 })
  attempts!: number;

  @Column({ name: "locked_by", type: "varchar", length: 64, nullable: true })
  lockedBy!: string | null;

  @Column({ name: "lease_expires_at", type: "timestamptz", nullable: true })
  leaseExpiresAt!: Date | null;

  /** Past this, a queued job is expired instead of processed (stale for a live call). */
  @Column({ name: "deadline_at", type: "timestamptz" })
  deadlineAt!: Date;

  /** Lives only between the worker and the backend analyzer; never selected by default. */
  @Column({ name: "transcript", type: "text", nullable: true, select: false })
  transcript!: string | null;

  /** Language the worker decoded in; the backend reuses it for the session's next chunks. */
  @Column({ name: "result_language", type: "varchar", length: 8, nullable: true })
  resultLanguage!: string | null;

  @Column({ name: "enqueued_at", type: "timestamptz", default: () => "now()" })
  enqueuedAt!: Date;

  @Column({ name: "started_at", type: "timestamptz", nullable: true })
  startedAt!: Date | null;

  @Column({ name: "finished_at", type: "timestamptz", nullable: true })
  finishedAt!: Date | null;

  @Column({ name: "error", type: "text", nullable: true })
  error!: string | null;
}
