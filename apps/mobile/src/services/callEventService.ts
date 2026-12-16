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
  // Server transcription session of this call (opt-in mode); the backend escalates the
  // alert with this id itself.
  callSessionId?: string;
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
  // "server": the backend already escalated the alert — only refresh the UI.
  source?: "device" | "server";
}

// alertId of the current active call, set when the backend confirms creation
let activeAlertId: string | null = null;
let activeCallStartedAt: string | null = null;

// The call that just ended. On a slow phone a transcript chunk can finish after hang-up;
// its escalation carries the ended call's callStartedAt and must update that call's alert
// instead of creating a new (permanently "active") one.
let lastEndedCall: { alertId: string; callStartedAt: string } | null = null;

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
  activeCallStartedAt = null;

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
        callSessionId: payload.callSessionId,
      };

      try {
        // Idempotent on callSessionId: if the server escalated first and created the
        // alert, this returns that alert.
        const response = await api.alerts.create(input);
        activeAlertId = response.alertId;
        activeCallStartedAt = payload.callStartedAt;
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
      if (payload.source === "server") {
        // Backend already updated (or created) the alert via callSessionId.
        DeviceEventEmitter.emit(ALERT_LIST_CHANGED_EVENT);
        return;
      }
      const riskLevel = payload.riskLevel as RiskLevel;
      const evidence = {
        category: payload.category ?? undefined,
        score: payload.score ?? undefined,
        transcriptSnippet: payload.transcriptSnippet ?? undefined,
      };

      let targetAlertId = activeAlertId;
      if (lastEndedCall && payload.callStartedAt === lastEndedCall.callStartedAt) {
        targetAlertId = lastEndedCall.alertId;
      } else if (activeCallStartedAt && payload.callStartedAt !== activeCallStartedAt) {
        return; // stale result from an older call — never attach it to the live call
      }

      if (targetAlertId) {
        // Alert already exists (live call, or a call that just ended) — escalate its risk level
        try {
          await api.alerts.updateRisk(targetAlertId, { riskLevel, ...evidence });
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
          const callStillActive = await getPhoneStateModule()
            ?.isCallActive()
            .catch(() => true);
          if (callStillActive === false) {
            // Late result for a call that already ended without an alert: record it,
            // but close it right away so it doesn't show as LIVE until the 4h expiry.
            await api.alerts.updateStatus(response.alertId, { status: "hung" });
          } else {
            activeAlertId = response.alertId;
            activeCallStartedAt = payload.callStartedAt;
          }
          DeviceEventEmitter.emit(ALERT_LIST_CHANGED_EVENT);
        } catch { /* best-effort */ }
      }
    },
  );

  const onCallEnded = DeviceEventEmitter.addListener(CALL_ENDED_EVENT, async () => {
    const alertId = activeAlertId;
    lastEndedCall =
      alertId && activeCallStartedAt ? { alertId, callStartedAt: activeCallStartedAt } : null;
    activeAlertId = null;
    activeCallStartedAt = null;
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
