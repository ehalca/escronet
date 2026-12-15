import { DeviceEventEmitter } from "react-native";
import { RiskLevel } from "@escronet/shared";
import type { CreateAlertInput } from "@escronet/shared";
import { getAuth } from "@react-native-firebase/auth";
import { api } from "../api/api";
import { getPhoneStateModule } from "../native/modules";

const CALL_THRESHOLD_EVENT = "call_threshold_reached";
const CALL_ENDED_EVENT = "call_ended";
const RISK_ESCALATED_EVENT = "risk_escalated";
export const ALERT_LIST_CHANGED_EVENT = "escronet:alert_list_changed";

interface CallThresholdPayload {
  callerHash: string;
  callDuration: number;
  detectedAt: string;
  callStartedAt: string;
}

interface RiskEscalatedPayload {
  riskLevel: string;
  callerHash: string;
  callStartedAt: string;
  detectedAt: string;
  // Present for transcript matches; absent for OTP-SMS escalations.
  category?: string;
  score?: number;
  transcriptSnippet?: string;
  chunkIndex?: number;
}

// alertId of the current active call, set when the backend confirms creation
let activeAlertId: string | null = null;

export function getActiveAlertId(): string | null {
  return activeAlertId;
}

/**
 * Called on app foreground when TelephonyManager reports no active call.
 * Closes any backend alert still marked "active" — covers the case where
 * the call_ended event was missed in a prior JS session (e.g. after app restart).
 */
export async function resolveStaleAlerts(): Promise<void> {
  if (!getAuth().currentUser) return;

  // Clear in-memory state first so a concurrent call_ended doesn't double-close.
  const pendingId = activeAlertId;
  activeAlertId = null;

  try {
    const { alerts } = await api.alerts.listMine();
    const stale = alerts.filter((a) => a.status === "active");

    // Also include the in-memory ID in case it isn't in the fetched list yet.
    const ids = new Set(stale.map((a) => a.id));
    if (pendingId) ids.add(pendingId);

    if (ids.size === 0) return;

    await Promise.allSettled(
      [...ids].map((id) => api.alerts.updateStatus(id, { status: "hung" })),
    );
    DeviceEventEmitter.emit(ALERT_LIST_CHANGED_EVENT);
  } catch {
    // best-effort
  }
}

/**
 * Recovers from a call_ended event that never reached JS (app backgrounded or killed).
 * The Kotlin service writes `call_end_pending` when a monitored call ends; the
 * call_ended handler clears it when the event does arrive. If it's still set here,
 * close any stale active alerts. Call on cold start and on every app foreground.
 */
export async function recoverMissedCallEnd(): Promise<void> {
  const phoneState = getPhoneStateModule();
  if (!phoneState || !getAuth().currentUser) return;
  try {
    // Don't consume the flag while a call is in progress — a new call clears it
    // natively anyway, and resolving now would close the live call's alert.
    if (await phoneState.isCallActive()) return;
    if (await phoneState.consumePendingCallEnd()) {
      await resolveStaleAlerts();
    }
  } catch {
    // best-effort — backend expires stale alerts after 4h regardless
  }
}

export function startCallEventListener(): () => void {
  const onThreshold = DeviceEventEmitter.addListener(
    CALL_THRESHOLD_EVENT,
    async (payload: CallThresholdPayload) => {
      if (!getAuth().currentUser) return;
      // Alert may have already been created by a risk escalation event before 30s
      if (activeAlertId) return;

      const input: CreateAlertInput = {
        callerHash: payload.callerHash,
        riskLevel: RiskLevel.LOW,
        callDuration: payload.callDuration,
        detectedAt: payload.detectedAt,
        callStartedAt: payload.callStartedAt,
      };

      try {
        const response = await api.alerts.create(input);
        activeAlertId = response.alertId;
        DeviceEventEmitter.emit(ALERT_LIST_CHANGED_EVENT);
      } catch {
        // fire-and-forget — backend delivery does not block call handling
      }
    },
  );

  const onRiskEscalated = DeviceEventEmitter.addListener(
    RISK_ESCALATED_EVENT,
    async (payload: RiskEscalatedPayload) => {
      if (!getAuth().currentUser) return;
      const riskLevel = payload.riskLevel as RiskLevel;
      const evidence = {
        category: payload.category ?? undefined,
        score: payload.score ?? undefined,
        transcriptSnippet: payload.transcriptSnippet ?? undefined,
      };

      if (activeAlertId) {
        // Alert already exists — escalate its risk level immediately
        try {
          await api.alerts.updateRisk(activeAlertId, { riskLevel, ...evidence });
          DeviceEventEmitter.emit(ALERT_LIST_CHANGED_EVENT);
        } catch { /* best-effort */ }
      } else {
        // Escalation before the alert exists (e.g. OTP before the 30s threshold) — create it now
        try {
          const response = await api.alerts.create({
            callerHash: payload.callerHash,
            riskLevel,
            ...evidence,
            callStartedAt: payload.callStartedAt,
            detectedAt: payload.detectedAt,
          });
          activeAlertId = response.alertId;
          DeviceEventEmitter.emit(ALERT_LIST_CHANGED_EVENT);
        } catch { /* best-effort */ }
      }
    },
  );

  const onCallEnded = DeviceEventEmitter.addListener(CALL_ENDED_EVENT, async () => {
    const alertId = activeAlertId;
    activeAlertId = null;
    // Clear the SharedPreferences flag — the event reached JS so the foreground
    // check doesn't need to run resolveStaleAlerts() on the next resume.
    getPhoneStateModule()?.consumePendingCallEnd().catch(() => null);
    if (!alertId || !getAuth().currentUser) return;

    try {
      await api.alerts.updateStatus(alertId, { status: "hung" });
      DeviceEventEmitter.emit(ALERT_LIST_CHANGED_EVENT);
    } catch {
      // best-effort — server retry loop will eventually time out or guardian reads
    }
  });

  return () => {
    onThreshold.remove();
    onRiskEscalated.remove();
    onCallEnded.remove();
  };
}
