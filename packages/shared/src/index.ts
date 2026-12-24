export { RiskLevel, RISK_LEVEL_ORDER, riskLevelRank } from "./enums/risk-level.enum";
export { ScamType } from "./enums/scam-type.enum";
export {
  RegisterDeviceInputSchema,
  AuthResponseSchema,
} from "./schemas/auth.schema";
export type { RegisterDeviceInput, AuthResponse } from "./schemas/auth.schema";

export type ScamNumberDeltaRecord = {
  phoneHash: string;
  confidence: number;
  reportCount: number;
  source: string;
  updatedAt: string;
};

export type ScamAlertEvent = {
  userId: string;
  callId: string;
  score: number;
  transcriptPreview?: string;
  detectedAt: string;
};

export {
  CallerDeltaRecordSchema,
  CallerDeltaQuerySchema,
} from "./schemas/caller.schema";
export type {
  CallerDeltaRecord,
  CallerDeltaQuery,
} from "./schemas/caller.schema";

export {
  GenerateGuardianLinkResponseSchema,
  ClaimGuardianLinkInputSchema,
  ClaimGuardianLinkResponseSchema,
  GuardianLinkSchema,
  ListGuardianLinksResponseSchema,
} from "./schemas/guardian-link.schema";
export type {
  GenerateGuardianLinkResponse,
  ClaimGuardianLinkInput,
  ClaimGuardianLinkResponse,
  GuardianLinkRecord,
  ListGuardianLinksResponse,
} from "./schemas/guardian-link.schema";

export {
  GuardianRecordSchema,
  ListGuardiansResponseSchema,
  GuardedUserSchema,
  ListGuardedUsersResponseSchema,
  UpdateLabelInputSchema,
  GuardianSharingSettingsSchema,
  UpdateGuardianSharingInputSchema,
} from "./schemas/guardian.schema";
export type {
  GuardianRecord,
  ListGuardiansResponse,
  GuardedUser,
  ListGuardedUsersResponse,
  UpdateLabelInput,
  GuardianSharingSettings,
  UpdateGuardianSharingInput,
} from "./schemas/guardian.schema";

export {
  CreateAlertInputSchema,
  AlertRecordSchema,
  AlertInNotificationSchema,
  AlertNotificationRecordSchema,
  CreateAlertResponseSchema,
  ListMyAlertsResponseSchema,
  ListAlertNotificationsResponseSchema,
  AlertStatusSchema,
  UpdateAlertStatusInputSchema,
  UpdateAlertRiskInputSchema,
  AlertAutoArchiveSchema,
  AlertArchiveSettingsSchema,
  ArchiveAlertsInputSchema,
  ArchiveAlertsResponseSchema,
  DEFAULT_ALERT_AUTO_ARCHIVE,
} from "./schemas/alert.schema";
export type {
  CreateAlertInput,
  AlertRecord,
  AlertInNotification,
  AlertNotificationRecord,
  CreateAlertResponse,
  ListMyAlertsResponse,
  ListAlertNotificationsResponse,
  AlertStatus,
  UpdateAlertStatusInput,
  UpdateAlertRiskInput,
  AlertAutoArchive,
  AlertArchiveSettings,
  ArchiveAlertsInput,
  ArchiveAlertsResponse,
} from "./schemas/alert.schema";
export type {
  IAlert,
  IAlertNotification,
  ICreateAlertResponse,
  IListAlertNotificationsResponse,
  IAlertArchiveSettings,
} from "./interfaces/alert.interface";

export { PublicStatsSchema, CallerCheckInputSchema, CallerCheckResultSchema } from "./schemas/stats.schema";
export type { PublicStats, CallerCheckInput, CallerCheckResult } from "./schemas/stats.schema";

export {
  CreateReportInputSchema,
  ReportRecordSchema,
  CreateReportResponseSchema,
} from "./schemas/report.schema";
export type {
  CreateReportInput,
  ReportRecord,
  CreateReportResponse,
} from "./schemas/report.schema";
export type { IReport } from "./interfaces/report.interface";

export {
  TranscriptionLanguageSchema,
  TranscriptionSessionStatusSchema,
  TranscriptionJobStatusSchema,
  TranscriptionAudioFormatSchema,
  DeviceTierSchema,
  TranscriptionSessionRecordSchema,
  TranscriptionJobRecordSchema,
  OpenTranscriptionSessionInputSchema,
  UploadTranscriptionChunkInputSchema,
  UploadTranscriptionChunkResponseSchema,
  TranscriptionSessionStateSchema,
  UpdateServerTranscriptionInputSchema,
  UpdateDevicePerformanceInputSchema,
  OpenTranscriptionSessionResponseSchema,
  ServerTranscriptionSettingsSchema,
  TranscriptionQueueHealthSchema,
} from "./schemas/transcription.schema";
export type {
  TranscriptionLanguage,
  TranscriptionSessionStatus,
  TranscriptionJobStatus,
  TranscriptionAudioFormat,
  DeviceTier,
  TranscriptionSessionRecord,
  TranscriptionJobRecord,
  OpenTranscriptionSessionInput,
  UploadTranscriptionChunkInput,
  UploadTranscriptionChunkResponse,
  TranscriptionSessionState,
  UpdateServerTranscriptionInput,
  UpdateDevicePerformanceInput,
  OpenTranscriptionSessionResponse,
  ServerTranscriptionSettings,
  TranscriptionQueueHealth,
} from "./schemas/transcription.schema";
export type {
  ITranscriptionSession,
  ITranscriptionJob,
  ITranscriptionSessionState,
} from "./interfaces/transcription.interface";

export {
  analyzeTranscript,
  compileIcuPattern,
  EXCERPT_WORDS,
  excerptAround,
  maskedSnippet,
  SCAM_PATTERNS_VERSION,
} from "./analyzer/scam-analyzer";
export type { ScamAnalysis } from "./analyzer/scam-analyzer";

export { createApiClient } from "./api/client";
export type { ApiClient } from "./api/client";
