import { MMKV } from "react-native-mmkv";
import type { DeviceTier } from "@escronet/shared";

const storage = new MMKV({ id: "perf" });

/**
 * Device performance tier from the on-device Whisper benchmark
 * (docs/server-transcription.md → Device performance tiers). Undefined until the
 * benchmark has run — it isn't implemented yet, so this is undefined for now.
 */
export function getDeviceTier(): DeviceTier | undefined {
  return (storage.getString("tier") as DeviceTier | undefined) ?? undefined;
}

export function setDeviceTier(tier: DeviceTier): void {
  storage.set("tier", tier);
}

/** When the one-time cloud transcription prompt was shown (low-tier phones only). */
export function getPromptShownAt(): string | undefined {
  return storage.getString("popupShownAt") ?? undefined;
}

export function markPromptShown(): void {
  storage.set("popupShownAt", new Date().toISOString());
}
