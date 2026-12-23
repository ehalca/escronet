import type {
  ClassifierShadowDaily,
  TranscriptionJobRecord,
  TranscriptionSessionRecord,
  TranscriptionSessionState,
} from "../schemas/transcription.schema";

export type ITranscriptionSession = TranscriptionSessionRecord;
export type ITranscriptionJob = TranscriptionJobRecord;
export type ITranscriptionSessionState = TranscriptionSessionState;
export type IClassifierShadowDaily = ClassifierShadowDaily;
