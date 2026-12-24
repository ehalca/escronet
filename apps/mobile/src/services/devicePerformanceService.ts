import { Platform } from "react-native";
import { api } from "../api/api";
import { getDevicePerformanceModule, type DevicePerformanceResult } from "../native/modules";
import { getReportedPerformance, setDeviceTier, setReportedPerformance } from "../storage/perfStore";

// Whisper speed benchmark (docs/server-transcription.md → Device performance tiers).
// The native module measures and stores the tier; this mirrors it into MMKV for the
// UI (Settings row, one-time prompt) and reports it to the backend for capacity
// planning.

/** Let startup (auth, sync, first render) finish first, so it doesn't skew the measure. */
const START_DELAY_MS = 5_000;

let started = false;

/** Fire-and-forget from app bootstrap. Runs at most once per app process. */
export function scheduleDevicePerformanceCheck(): void {
  if (Platform.OS !== "android" || started) return;
  started = true;
  setTimeout(() => void runDevicePerformanceCheck(false), START_DELAY_MS);
}

/**
 * Mirrors the stored tier, then runs the benchmark if the stored result is missing or
 * stale (or force). Never throws: a skipped run (call in progress, battery saver) is
 * retried on the next launch.
 */
export async function runDevicePerformanceCheck(force: boolean): Promise<DevicePerformanceResult | null> {
  const mod = getDevicePerformanceModule();
  if (!mod) return null;

  try {
    const stored = await mod.getDevicePerformance();
    if (stored) setDeviceTier(stored.tier);
  } catch {
    // Ignore: the benchmark below stores a fresh value.
  }

  let result: DevicePerformanceResult;
  try {
    result = await mod.runBenchmark(force);
  } catch (e) {
    const code = (e as { code?: string }).code ?? "FAILED";
    console.log(`[devicePerformance] benchmark not run: ${code}`);
    return null;
  }

  setDeviceTier(result.tier);
  if (!result.cached) {
    console.log(`[devicePerformance] tier=${result.tier} rtf=${result.rtf.toFixed(2)} model=${result.modelId}`);
  }
  await report(result);
  return result;
}

async function report(result: DevicePerformanceResult): Promise<void> {
  const rtf = Math.round(result.rtf * 100) / 100;
  const key = `${result.tier}|${rtf}|${result.modelId}`;
  if (getReportedPerformance() === key) return;
  try {
    await api.transcription.reportDevicePerformance({ tier: result.tier, rtf, modelId: result.modelId });
    setReportedPerformance(key);
  } catch {
    // Offline or signed out: retried on the next launch.
  }
}
