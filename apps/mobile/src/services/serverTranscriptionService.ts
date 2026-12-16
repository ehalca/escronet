import { Platform } from "react-native";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import type { DeviceTier, ServerTranscriptionSettings } from "@escronet/shared";
import { api } from "../api/api";
import { getAnalyzerControlModule } from "../native/modules";

// Opt-in cloud transcription (docs/server-transcription.md). The backend owns the
// opt-in and the consent version; the native call service only reads a mirrored flag
// in SharedPreferences, kept in step here after every fetch and update.

export const SERVER_TRANSCRIPTION_QUERY_KEY = ["serverTranscription"] as const;

/** Call detection (and so this feature) is Android-only for now. */
const SUPPORTED = Platform.OS === "android";

/** On only if the server offers it and the user agreed to the *current* consent text. */
export function isServerTranscriptionActive(s: ServerTranscriptionSettings): boolean {
  return s.available && s.enabled && s.consentVersion === s.requiredConsentVersion;
}

/** The consent screen must be shown before turning it on. */
export function needsConsent(s: ServerTranscriptionSettings): boolean {
  return s.consentVersion !== s.requiredConsentVersion;
}

/**
 * Settings → Protection shows the switch when the server offers the feature and the
 * phone isn't high tier — or when it's already on, so it can always be turned off.
 * An unknown tier (benchmark not run yet) shows it.
 */
export function showServerTranscriptionSetting(
  s: ServerTranscriptionSettings | undefined,
  tier: DeviceTier | undefined,
): boolean {
  if (!SUPPORTED || !s) return false;
  if (s.enabled) return true;
  return s.available && tier !== "high";
}

/** One-time prompt after first launch: low-tier phones only, never once dismissed. */
export function shouldShowServerTranscriptionPrompt(
  s: ServerTranscriptionSettings | undefined,
  tier: DeviceTier | undefined,
  promptShownAt: string | undefined,
): boolean {
  return SUPPORTED && !!s && s.available && !s.enabled && tier === "low" && !promptShownAt;
}

async function syncNativeFlag(s: ServerTranscriptionSettings): Promise<void> {
  if (!SUPPORTED) return;
  await getAnalyzerControlModule()?.setServerTranscription(isServerTranscriptionActive(s)).catch(() => null);
}

/**
 * Re-reads the setting at startup. Turns the native flag off when the server no longer
 * offers the feature or the consent text changed since the user agreed.
 */
export async function syncServerTranscriptionOnStartup(): Promise<void> {
  if (!SUPPORTED) return;
  try {
    await syncNativeFlag(await api.transcription.getSettings());
  } catch {
    // Offline: keep the last known flag.
  }
}

export function useServerTranscriptionSettings() {
  return useQuery({
    queryKey: SERVER_TRANSCRIPTION_QUERY_KEY,
    queryFn: async () => {
      const settings = await api.transcription.getSettings();
      await syncNativeFlag(settings);
      return settings;
    },
    enabled: SUPPORTED,
  });
}

/**
 * Turns the option on (with the consent version the user just agreed to) or off.
 * Turning off stops uploads on this phone at once, even before the server answers.
 */
export function useUpdateServerTranscription() {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (input: { enabled: boolean; consentVersion?: string }) => {
      if (!input.enabled && SUPPORTED) {
        await getAnalyzerControlModule()?.setServerTranscription(false).catch(() => null);
      }
      return api.transcription.updateSettings(input);
    },
    onSuccess: async (settings) => {
      await syncNativeFlag(settings);
      queryClient.setQueryData(SERVER_TRANSCRIPTION_QUERY_KEY, settings);
    },
  });
}
