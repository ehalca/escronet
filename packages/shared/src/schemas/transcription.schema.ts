import { z } from "zod";
import { RiskLevel } from "../enums/risk-level.enum";

// Server-side transcription (opt-in). See docs/server-transcription.md.

export const TranscriptionLanguageSchema = z.enum(["en", "ro", "ru", "auto"]);
export type TranscriptionLanguage = z.infer<typeof TranscriptionLanguageSchema>;

export const TranscriptionSessionStatusSchema = z.enum(["active", "ended"]);
export type TranscriptionSessionStatus = z.infer<typeof TranscriptionSessionStatusSchema>;

/**
 * queued → processing → transcribed (worker done) → done (backend analysed)
 * failed: gave up after max attempts · expired: waited past its deadline
 */
export const TranscriptionJobStatusSchema = z.enum([
  "queued",
  "processing",
  "transcribed",
  "done",
  "failed",
  "expired",
]);
export type TranscriptionJobStatus = z.infer<typeof TranscriptionJobStatusSchema>;

export const TranscriptionAudioFormatSchema = z.enum(["m4a-aac", "wav-pcm16"]);
export type TranscriptionAudioFormat = z.infer<typeof TranscriptionAudioFormatSchema>;

export const DeviceTierSchema = z.enum(["high", "medium", "low"]);
export type DeviceTier = z.infer<typeof DeviceTierSchema>;

export const TranscriptionSessionRecordSchema = z.object({
  id: z.string().uuid(),
  userId: z.string().uuid(),
  callerHash: z.string(),
  callStartedAt: z.string().datetime(),
  language: TranscriptionLanguageSchema,
  status: TranscriptionSessionStatusSchema,
  escalatedAt: z.string().datetime().nullable(),
  category: z.string().nullable(),
  score: z.number().nullable(),
  transcriptSnippet: z.string().nullable(),
  escalatedChunk: z.number().int().nullable(),
  classifierScore: z.number().min(0).max(1).nullable(),
  classifierCategory: z.string().nullable(),
  classifierModel: z.string().nullable(),
  classifierHitChunk: z.number().int().nullable(),
  classifierChunks: z.number().int(),
  chunksReceived: z.number().int(),
  chunksDone: z.number().int(),
  endedAt: z.string().datetime().nullable(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type TranscriptionSessionRecord = z.infer<typeof TranscriptionSessionRecordSchema>;

/** A queue row as exposed outside the DB: never includes audio or transcript. */
export const TranscriptionJobRecordSchema = z.object({
  id: z.string().uuid(),
  sessionId: z.string().uuid(),
  chunkIndex: z.number().int().min(0),
  audioFormat: TranscriptionAudioFormatSchema,
  language: TranscriptionLanguageSchema,
  resultLanguage: z.string().nullable(),
  status: TranscriptionJobStatusSchema,
  priority: z.number().int(),
  attempts: z.number().int(),
  lockedBy: z.string().nullable(),
  leaseExpiresAt: z.string().datetime().nullable(),
  deadlineAt: z.string().datetime(),
  enqueuedAt: z.string().datetime(),
  startedAt: z.string().datetime().nullable(),
  finishedAt: z.string().datetime().nullable(),
  error: z.string().nullable(),
  classifierScore: z.number().min(0).max(1).nullable(),
  classifierCategory: z.string().nullable(),
  classifierModel: z.string().nullable(),
});
export type TranscriptionJobRecord = z.infer<typeof TranscriptionJobRecordSchema>;

/**
 * Shadow scam classifier vs. regex, per day and model: anonymous counts kept after the
 * sessions themselves are deleted (docs/server-transcription.md#scam-classifier-shadow-mode).
 */
export const ClassifierShadowDailySchema = z.object({
  id: z.string().uuid(),
  day: z.string().date(),
  model: z.string(),
  threshold: z.number().min(0).max(1),
  sessions: z.number().int(),
  bothHits: z.number().int(),
  regexOnly: z.number().int(),
  classifierOnly: z.number().int(),
  classifierEarlier: z.number().int(),
  chunks: z.number().int(),
  createdAt: z.string().datetime(),
  updatedAt: z.string().datetime(),
});
export type ClassifierShadowDaily = z.infer<typeof ClassifierShadowDailySchema>;

// ── API contracts (endpoints land with TranscriptionModule) ──────────────────

export const OpenTranscriptionSessionInputSchema = z.object({
  sessionId: z.string().uuid(),
  callerHash: z.string().min(1),
  callStartedAt: z.string().datetime(),
  language: TranscriptionLanguageSchema,
});
export type OpenTranscriptionSessionInput = z.infer<typeof OpenTranscriptionSessionInputSchema>;

/** Multipart fields sent next to the `audio` file part. */
export const UploadTranscriptionChunkInputSchema = z.object({
  chunkIndex: z.coerce.number().int().min(0),
  recordedAt: z.string().datetime(),
  durationMs: z.coerce.number().int().min(0).max(60_000),
  audioFormat: TranscriptionAudioFormatSchema.default("m4a-aac"),
});
export type UploadTranscriptionChunkInput = z.infer<typeof UploadTranscriptionChunkInputSchema>;

export const UploadTranscriptionChunkResponseSchema = z.object({
  jobId: z.string().uuid(),
  queueDepth: z.number().int(),
});
export type UploadTranscriptionChunkResponse = z.infer<typeof UploadTranscriptionChunkResponseSchema>;

export const TranscriptionSessionStateSchema = z.object({
  status: TranscriptionSessionStatusSchema,
  escalated: z.boolean(),
  riskLevel: z.nativeEnum(RiskLevel).optional(),
  category: z.string().optional(),
  score: z.number().optional(),
  transcriptSnippet: z.string().optional(),
  chunksDone: z.number().int(),
  lagSeconds: z.number(),
});
export type TranscriptionSessionState = z.infer<typeof TranscriptionSessionStateSchema>;

export const OpenTranscriptionSessionResponseSchema = z.object({
  sessionId: z.string().uuid(),
  status: TranscriptionSessionStatusSchema,
});
export type OpenTranscriptionSessionResponse = z.infer<typeof OpenTranscriptionSessionResponseSchema>;

/** GET /account/server-transcription */
export const ServerTranscriptionSettingsSchema = z.object({
  /** Feature available on this server (SERVER_TRANSCRIPTION_ENABLED). */
  available: z.boolean(),
  enabled: z.boolean(),
  consentVersion: z.string().nullable(),
  consentAt: z.string().datetime().nullable(),
  /** Version the user must have agreed to; differs from consentVersion → show consent again. */
  requiredConsentVersion: z.string(),
});
export type ServerTranscriptionSettings = z.infer<typeof ServerTranscriptionSettingsSchema>;

export const TranscriptionQueueHealthSchema = z.object({
  available: z.boolean(),
  queueDepth: z.number().int(),
  maxQueue: z.number().int(),
  oldestQueuedSeconds: z.number(),
  workersSeen: z.number().int(),
});
export type TranscriptionQueueHealth = z.infer<typeof TranscriptionQueueHealthSchema>;

export const UpdateServerTranscriptionInputSchema = z.object({
  enabled: z.boolean(),
  consentVersion: z.string().min(1).max(16).optional(),
});
export type UpdateServerTranscriptionInput = z.infer<typeof UpdateServerTranscriptionInputSchema>;

export const UpdateDevicePerformanceInputSchema = z.object({
  tier: DeviceTierSchema,
  rtf: z.number().min(0),
  modelId: z.string().min(1).max(64),
});
export type UpdateDevicePerformanceInput = z.infer<typeof UpdateDevicePerformanceInputSchema>;
