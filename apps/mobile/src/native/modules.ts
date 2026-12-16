import { NativeModules, Platform } from "react-native";

export interface AndroidCallMonitorModule {
  startCallSession(callId: string): Promise<void>;
  stopCallSession(callId: string): Promise<void>;
  readAudioChunk(callId: string, seconds: number): Promise<string>;
}

export interface WhisperModule {
  prewarm(): Promise<void>;
  transcribe(audioChunkPath: string): Promise<string>;
}

export interface IOSCallKitModule {
  syncBlockedHashes(hashes: string[]): Promise<void>;
}

export interface AnalyzerControlModule {
  setEnabled(enabled: boolean): Promise<void>;
  /** Mirror the server transcription opt-in to the native service (applies from the next call). */
  setServerTranscription(enabled: boolean): Promise<void>;
  isServerTranscriptionEnabled(): Promise<boolean>;
}

export interface PhoneStateModule {
  isCallActive(): Promise<boolean>;
  /** Atomically reads and clears the pending-call-end flag written by onIdle().
   *  Returns true if a call ended without the call_ended event reaching JS. */
  consumePendingCallEnd(): Promise<boolean>;
}

const modules = NativeModules as {
  CallMonitorModule?: AndroidCallMonitorModule;
  WhisperModule?: WhisperModule;
  CallKitModule?: IOSCallKitModule;
  IOSCallMonitorModule?: Record<string, unknown>;
  AnalyzerControl?: AnalyzerControlModule;
  PhoneStateModule?: PhoneStateModule;
};

export function requireAndroidCallMonitor(): AndroidCallMonitorModule {
  if (Platform.OS !== "android" || !modules.CallMonitorModule) {
    throw new Error("CallMonitorModule is only available on Android");
  }
  return modules.CallMonitorModule;
}

/** Returns true when the iOS native call observer is linked and active. */
export function hasIOSCallMonitor(): boolean {
  return Platform.OS === "ios" && modules.IOSCallMonitorModule != null;
}

export function requireWhisperModule(): WhisperModule {
  if (!modules.WhisperModule) {
    throw new Error("WhisperModule is not linked");
  }
  return modules.WhisperModule;
}

export function getIOSCallKitModule(): IOSCallKitModule | undefined {
  return modules.CallKitModule;
}

export function getAnalyzerControlModule(): AnalyzerControlModule | undefined {
  return modules.AnalyzerControl;
}

export function getPhoneStateModule(): PhoneStateModule | undefined {
  return Platform.OS === "android" ? modules.PhoneStateModule : undefined;
}
