import { MMKV, useMMKVString } from "react-native-mmkv";
import type { DeviceTier } from "@escronet/shared";

const storage = new MMKV({ id: "perf" });

const TIER_KEY = "tier";

/**
 * Device performance tier from the on-device Whisper benchmark
 * (docs/server-transcription.md → Device performance tiers). The native side
 * (SharedPreferences `escronet_perf`) is the source of truth; this is a mirror for
 * synchronous reads in the UI, written by devicePerformanceService. Undefined until
 * the first benchmark finishes.
 */
export function getDeviceTier(): DeviceTier | undefined {
  return (storage.getString(TIER_KEY) as DeviceTier | undefined) ?? undefined;
}

/** Same as getDeviceTier, but re-renders when the benchmark stores a new tier. */
export function useDeviceTier(): DeviceTier | undefined {
  const [tier] = useMMKVString(TIER_KEY, storage);
  return tier as DeviceTier | undefined;
}

export function setDeviceTier(tier: DeviceTier): void {
  storage.set(TIER_KEY, tier);
}

/** Last result reported to the backend ("tier|rtf|modelId"), so it is sent only on change. */
export function getReportedPerformance(): string | undefined {
  return storage.getString("reported") ?? undefined;
}

export function setReportedPerformance(value: string): void {
  storage.set("reported", value);
}

/** When the one-time cloud transcription prompt was shown (low-tier phones only). */
export function getPromptShownAt(): string | undefined {
  return storage.getString("popupShownAt") ?? undefined;
}

export function markPromptShown(): void {
  storage.set("popupShownAt", new Date().toISOString());
}
