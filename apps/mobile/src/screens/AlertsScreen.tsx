import React, { useCallback, useEffect, useRef, useState } from "react";
import {
  ActivityIndicator,
  Animated,
  DeviceEventEmitter,
  PanResponder,
  Pressable,
  RefreshControl,
  SafeAreaView,
  ScrollView,
  StatusBar,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
} from "react-native";
import { useQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { useFocusEffect } from "@react-navigation/native";
import { useTranslation } from "react-i18next";
import { api } from "../api/api";
import { ALERT_LIST_CHANGED_EVENT } from "../services/callEventService";
import { useCollapsed } from "../storage/uiStore";
import { RiskLevel, ScamType } from "@escronet/shared";
import type {
  AlertRecord,
  AlertNotificationRecord,
  ListMyAlertsResponse,
  ListAlertNotificationsResponse,
} from "@escronet/shared";

// ── shared helpers ───────────────────────────────────────────────────────────

const RISK_COLOR: Record<string, string> = {
  [RiskLevel.LOWEST]: "#4CAF50",
  [RiskLevel.LOW]:    "#8BC34A",
  [RiskLevel.MEDIUM]: "#FF9800",
  [RiskLevel.HIGH]:   "#F44336",
  [RiskLevel.HIGHEST]:"#B71C1C",
};

const RISK_I18N_KEY: Record<string, string> = {
  [RiskLevel.LOWEST]: "alerts.riskLowest",
  [RiskLevel.LOW]:    "alerts.riskLow",
  [RiskLevel.MEDIUM]: "alerts.riskMedium",
  [RiskLevel.HIGH]:   "alerts.riskHigh",
  [RiskLevel.HIGHEST]:"alerts.riskHighest",
};

type TFunc = ReturnType<typeof useTranslation>["t"];

function timeAgo(t: TFunc, iso: string): string {
  const diff = Date.now() - new Date(iso).getTime();
  const mins = Math.floor(diff / 60_000);
  if (mins < 1) return t("alerts.justNow");
  if (mins < 60) return t("alerts.minutesAgo", { n: mins });
  const hrs = Math.floor(mins / 60);
  if (hrs < 24) return t("alerts.hoursAgo", { n: hrs });
  return t("alerts.daysAgo", { n: Math.floor(hrs / 24) });
}

function shortHash(hash: string): string {
  return hash.length > 12 ? `${hash.slice(0, 6)}…${hash.slice(-4)}` : hash;
}

function formatDuration(t: TFunc, seconds: number): string {
  const h = Math.floor(seconds / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = seconds % 60;
  if (h > 0) return t("alerts.durationHoursAndMins", { h, m });
  if (m > 0) return t("alerts.durationMinsAndSecs", { m, s });
  return t("alerts.durationSecs", { count: s });
}

// ── live duration hook ────────────────────────────────────────────────────────

function useLiveDuration(
  callStartedAt: string | null,
  active: boolean,
  endedAt?: string | null,
): number | null {
  const compute = () => {
    if (!callStartedAt) return null;
    const end = !active && endedAt ? new Date(endedAt).getTime() : Date.now();
    return Math.floor((end - new Date(callStartedAt).getTime()) / 1000);
  };

  const [elapsed, setElapsed] = useState<number | null>(compute);

  useEffect(() => {
    setElapsed(compute());
    if (!active || !callStartedAt) return;
    const id = setInterval(() => setElapsed(compute()), 1000);
    return () => clearInterval(id);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [callStartedAt, active, endedAt]);

  return elapsed;
}

// ── active pulse wrapper ──────────────────────────────────────────────────────

function ActivePulse({ active, children }: { active: boolean; children: React.ReactNode }) {
  const opacity = useRef(new Animated.Value(1)).current;

  useEffect(() => {
    if (!active) { opacity.setValue(1); return; }
    const anim = Animated.loop(
      Animated.sequence([
        Animated.timing(opacity, { toValue: 0.35, duration: 750, useNativeDriver: true }),
        Animated.timing(opacity, { toValue: 1, duration: 750, useNativeDriver: true }),
      ]),
    );
    anim.start();
    return () => { anim.stop(); opacity.setValue(1); };
  }, [active, opacity]);

  if (!active) return <>{children}</>;
  return <Animated.View style={{ opacity }}>{children}</Animated.View>;
}

// ── report type ordered list ──────────────────────────────────────────────────

const SCAM_TYPE_KEYS: ScamType[] = [
  ScamType.DELIVERY,
  ScamType.POLICE_TICKET,
  ScamType.CREDIT,
  ScamType.STOLEN_IDENTITY,
  ScamType.TECH_SUPPORT,
  ScamType.INVESTMENT,
  ScamType.ROMANCE_LOTTERY,
  ScamType.BANK_IMPERSONATION,
  ScamType.OTHERS,
];

// ── My Alert card ─────────────────────────────────────────────────────────────

function effectiveCallStart(
  callStartedAt: string | null,
  detectedAt: string,
  callDuration: number | null,
): string | null {
  if (callStartedAt) return callStartedAt;
  if (callDuration == null) return null;
  return new Date(new Date(detectedAt).getTime() - callDuration * 1000).toISOString();
}

function MyAlertCard({ item }: { item: AlertRecord }) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const active = item.status === "active";
  const riskColor = RISK_COLOR[item.riskLevel] ?? "#546E7A";
  const riskLabel = t(RISK_I18N_KEY[item.riskLevel] ?? "alerts.riskLow");
  const startedAt = effectiveCallStart(item.callStartedAt, item.detectedAt, item.callDuration);
  const liveSecs = useLiveDuration(startedAt, active, item.hungAt);
  const duration = liveSecs != null ? formatDuration(t, liveSecs) : null;

  const [expanded, setExpanded] = useState(false);
  const [selectedType, setSelectedType] = useState<ScamType | null>(null);

  const reportMutation = useMutation({
    mutationFn: () => api.reports.create({ alertId: item.id, type: selectedType! }),
    onSuccess: () => {
      setExpanded(false);
      setSelectedType(null);
      void queryClient.invalidateQueries({ queryKey: ["myAlerts"] });
    },
  });

  const submittedType = item.myReport?.type ?? reportMutation.data?.report.type ?? null;

  return (
    <ActivePulse active={active}>
      <View style={[styles.card, active && styles.cardActive]}>
        <View style={[styles.riskBar, { backgroundColor: active ? "#FF6F00" : riskColor }]} />
        <View style={styles.cardBody}>
          <View style={styles.topRow}>
            <View style={[styles.riskBadge, { backgroundColor: riskColor + "22", borderColor: riskColor }]}>
              <Text style={[styles.riskBadgeText, { color: riskColor }]}>{riskLabel}</Text>
            </View>
            {active && (
              <View style={[styles.riskBadge, styles.liveBadge]}>
                <Text style={[styles.riskBadgeText, styles.liveBadgeText]}>{t("alerts.live")}</Text>
              </View>
            )}
            <Text style={styles.timeText}>{timeAgo(t, item.detectedAt)}</Text>
          </View>

          <View style={styles.midRow}>
            <Text style={styles.callerLabel}>{t("alerts.callerLabel")}</Text>
            <Text style={styles.callerHash}>{shortHash(item.callerHash)}</Text>
          </View>

          {item.category && (
            <Text style={styles.categoryText}>
              {t("alerts.category")}: {item.category}
            </Text>
          )}

          {item.transcriptSnippet && (
            <Text style={styles.snippet} numberOfLines={2}>
              "{item.transcriptSnippet}"
            </Text>
          )}

          {duration != null && (
            <View style={styles.bottomRow}>
              <Text style={[styles.durationText, active && styles.durationActive]}>
                {active ? `▶ ${duration}` : duration}
              </Text>
            </View>
          )}

          {submittedType !== null ? (
            <View style={styles.reportedBadge}>
              <Text style={styles.reportedText}>
                {t("report.submitted")}: {t(`report.scamTypes.${submittedType}`)}
              </Text>
            </View>
          ) : (
            <>
              <TouchableOpacity
                style={styles.reportToggle}
                onPress={() => setExpanded((v) => !v)}
                activeOpacity={0.7}
              >
                <Text style={styles.reportToggleText}>{t("report.title")}</Text>
                <View style={[styles.chevronIcon, expanded && styles.chevronIconUp]} />
              </TouchableOpacity>

              {expanded && (
                <View style={styles.reportForm}>
                  <View style={styles.chipRow}>
                    {SCAM_TYPE_KEYS.map((type) => (
                      <TouchableOpacity
                        key={type}
                        style={[styles.chip, selectedType === type && styles.chipSelected]}
                        onPress={() => setSelectedType(type)}
                        activeOpacity={0.7}
                      >
                        <Text style={[styles.chipText, selectedType === type && styles.chipTextSelected]}>
                          {t(`report.scamTypes.${type}`)}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.submitBtn,
                      (!selectedType || reportMutation.isPending) && styles.submitBtnDisabled,
                    ]}
                    onPress={() => { if (selectedType && !reportMutation.isPending) reportMutation.mutate(); }}
                    disabled={!selectedType || reportMutation.isPending}
                    activeOpacity={0.8}
                  >
                    {reportMutation.isPending ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.submitBtnText}>{t("report.submit")}</Text>
                    )}
                  </TouchableOpacity>
                </View>
              )}
            </>
          )}
        </View>
      </View>
    </ActivePulse>
  );
}

// ── Guardian notification card ────────────────────────────────────────────────

function GuardianCard({
  item,
  onMarkSeen,
  pending,
  onLongPress,
}: {
  item: AlertNotificationRecord;
  onMarkSeen: (id: string) => void;
  pending: boolean;
  onLongPress?: () => void;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const active = item.alert.status === "active";
  const riskColor = RISK_COLOR[item.alert.riskLevel] ?? "#546E7A";
  const riskLabel = t(RISK_I18N_KEY[item.alert.riskLevel] ?? "alerts.riskLow");
  const unseen = !item.seen;
  const startedAt = effectiveCallStart(item.alert.callStartedAt, item.alert.detectedAt, item.alert.callDuration);
  const liveSecs = useLiveDuration(startedAt, active, item.alert.hungAt);
  const duration = liveSecs != null ? formatDuration(t, liveSecs) : null;

  const [expanded, setExpanded] = useState(false);
  const [selectedType, setSelectedType] = useState<ScamType | null>(null);

  const reportMutation = useMutation({
    mutationFn: () => api.reports.create({ alertId: item.alertId, type: selectedType! }),
    onSuccess: () => {
      setExpanded(false);
      setSelectedType(null);
      void queryClient.invalidateQueries({ queryKey: ["alertNotifications"] });
    },
  });

  const submittedType = item.myReport?.type ?? reportMutation.data?.report.type ?? null;

  return (
    <ActivePulse active={active}>
      <View style={[styles.card, unseen && styles.cardUnseen, active && styles.cardActive]}>
        <View style={[styles.riskBar, { backgroundColor: active ? "#FF6F00" : riskColor }]} />
        <View style={styles.cardBody}>
          <TouchableOpacity
            activeOpacity={unseen ? 0.7 : 1}
            onPress={() => { if (unseen && !pending) onMarkSeen(item.id); }}
            onLongPress={onLongPress}
            delayLongPress={LONG_PRESS_MS}
          >
            <View style={styles.topRow}>
              <View style={[styles.riskBadge, { backgroundColor: riskColor + "22", borderColor: riskColor }]}>
                <Text style={[styles.riskBadgeText, { color: riskColor }]}>{riskLabel}</Text>
              </View>
              {active && (
                <View style={[styles.riskBadge, styles.liveBadge]}>
                  <Text style={[styles.riskBadgeText, styles.liveBadgeText]}>{t("alerts.live")}</Text>
                </View>
              )}
              <Text style={styles.timeText}>{timeAgo(t, item.alert.detectedAt)}</Text>
              {unseen && <View style={styles.unseenDot} />}
            </View>

            <View style={styles.midRow}>
              <Text style={styles.callerLabel}>{t("alerts.callerLabel")}</Text>
              <Text style={styles.callerHash}>{shortHash(item.alert.callerHash)}</Text>
            </View>

            {item.alert.category && (
              <Text style={styles.categoryText}>
                {t("alerts.category")}: {item.alert.category}
              </Text>
            )}

            {item.alert.transcriptSnippet && (
              <Text style={styles.snippet} numberOfLines={2}>
                "{item.alert.transcriptSnippet}"
              </Text>
            )}

            <View style={styles.bottomRow}>
              {unseen && <Text style={styles.tapHint}>{t("alerts.tapToMarkSeen")}</Text>}
              {duration != null && (
                <Text style={[styles.durationText, active && styles.durationActive]}>
                  {active ? `▶ ${duration}` : duration}
                </Text>
              )}
            </View>
          </TouchableOpacity>

          {submittedType !== null ? (
            <View style={styles.reportedBadge}>
              <Text style={styles.reportedText}>
                {t("report.submitted")}: {t(`report.scamTypes.${submittedType}`)}
              </Text>
            </View>
          ) : (
            <>
              <TouchableOpacity
                style={styles.reportToggle}
                onPress={() => setExpanded((v) => !v)}
                activeOpacity={0.7}
              >
                <Text style={styles.reportToggleText}>{t("report.title")}</Text>
                <View style={[styles.chevronIcon, expanded && styles.chevronIconUp]} />
              </TouchableOpacity>

              {expanded && (
                <View style={styles.reportForm}>
                  <View style={styles.chipRow}>
                    {SCAM_TYPE_KEYS.map((type) => (
                      <TouchableOpacity
                        key={type}
                        style={[styles.chip, selectedType === type && styles.chipSelected]}
                        onPress={() => setSelectedType(type)}
                        activeOpacity={0.7}
                      >
                        <Text style={[styles.chipText, selectedType === type && styles.chipTextSelected]}>
                          {t(`report.scamTypes.${type}`)}
                        </Text>
                      </TouchableOpacity>
                    ))}
                  </View>
                  <TouchableOpacity
                    style={[
                      styles.submitBtn,
                      (!selectedType || reportMutation.isPending) && styles.submitBtnDisabled,
                    ]}
                    onPress={() => { if (selectedType && !reportMutation.isPending) reportMutation.mutate(); }}
                    disabled={!selectedType || reportMutation.isPending}
                    activeOpacity={0.8}
                  >
                    {reportMutation.isPending ? (
                      <ActivityIndicator size="small" color="#FFFFFF" />
                    ) : (
                      <Text style={styles.submitBtnText}>{t("report.submit")}</Text>
                    )}
                  </TouchableOpacity>
                </View>
              )}
            </>
          )}
        </View>
      </View>
    </ActivePulse>
  );
}

// ── collapse, swipe and selection ────────────────────────────────────────────

const LONG_PRESS_MS = 350;
const SWIPE_THRESHOLD = 110;

/** A section header that folds its content; the state survives app restarts. */
function Collapsible({
  storageKey,
  title,
  count,
  variant,
  defaultCollapsed = false,
  children,
}: {
  storageKey: string;
  title: string;
  count?: number;
  variant: "section" | "group" | "archive";
  defaultCollapsed?: boolean;
  children: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [collapsed, toggle] = useCollapsed(storageKey, defaultCollapsed);
  const titleStyle =
    variant === "section" ? styles.sectionTitle : variant === "group" ? styles.groupTitle : styles.archiveTitle;
  return (
    <View style={variant === "section" ? styles.section : styles.group}>
      <TouchableOpacity
        style={[styles.collapseHeader, variant === "archive" && styles.archiveHeader]}
        onPress={toggle}
        activeOpacity={0.7}
      >
        <Text style={titleStyle}>{title}</Text>
        {count != null && <Text style={styles.groupSub}>{t("alerts.alertCount", { count })}</Text>}
        <View style={styles.collapseSpacer} />
        <View style={[styles.chevronIcon, collapsed && styles.chevronIconRight]} />
      </TouchableOpacity>
      {!collapsed && children}
    </View>
  );
}

/**
 * Swipe a card to the left past SWIPE_THRESHOLD to run `onSwipe` (archive or
 * restore). Vertical drags stay with the ScrollView.
 */
function SwipeRow({
  enabled,
  label,
  color,
  onSwipe,
  children,
}: {
  enabled: boolean;
  label: string;
  color: string;
  onSwipe: () => void;
  children: React.ReactNode;
}) {
  const tx = useRef(new Animated.Value(0)).current;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const onSwipeRef = useRef(onSwipe);
  onSwipeRef.current = onSwipe;

  const responder = useRef(
    PanResponder.create({
      onMoveShouldSetPanResponder: (_, g) =>
        enabledRef.current && g.dx < -12 && Math.abs(g.dx) > Math.abs(g.dy) * 1.5,
      onPanResponderTerminationRequest: () => false,
      onPanResponderMove: (_, g) => tx.setValue(Math.min(0, g.dx)),
      onPanResponderRelease: (_, g) => {
        if (g.dx < -SWIPE_THRESHOLD) {
          Animated.timing(tx, { toValue: -600, duration: 160, useNativeDriver: true }).start(() => {
            onSwipeRef.current();
            // The card normally moves to the other list; if the change is refused it comes back.
            setTimeout(() => tx.setValue(0), 400);
          });
        } else {
          Animated.spring(tx, { toValue: 0, useNativeDriver: true }).start();
        }
      },
      onPanResponderTerminate: () => Animated.spring(tx, { toValue: 0, useNativeDriver: true }).start(),
    }),
  ).current;

  return (
    <View>
      <View style={[styles.swipeBg, { backgroundColor: color }]}>
        <Text style={styles.swipeLabel}>{label}</Text>
      </View>
      <Animated.View style={{ transform: [{ translateX: tx }] }} {...responder.panHandlers}>
        {children}
      </Animated.View>
    </View>
  );
}

/** Long-press starts selection; while selecting, a tap anywhere on the card toggles it. */
function Selectable({
  selecting,
  selected,
  selectable,
  onLongPress,
  onToggle,
  children,
}: {
  selecting: boolean;
  selected: boolean;
  selectable: boolean;
  onLongPress: () => void;
  onToggle: () => void;
  children: React.ReactNode;
}) {
  return (
    <Pressable onLongPress={onLongPress} delayLongPress={LONG_PRESS_MS} disabled={selecting}>
      {children}
      {selecting && (
        <Pressable
          style={[styles.selectOverlay, selected && styles.selectOverlayOn, !selectable && styles.selectOverlayOff]}
          onPress={selectable ? onToggle : undefined}
        >
          {selectable && (
            <View style={[styles.checkbox, selected && styles.checkboxOn]}>
              {selected && <Text style={styles.checkmark}>✓</Text>}
            </View>
          )}
        </Pressable>
      )}
    </Pressable>
  );
}

type ListKind = "mine" | "guardian";
type Selection = { kind: ListKind; archived: boolean; ids: Set<string> };

// ── grouping helpers ─────────────────────────────────────────────────────────

type GuardianGroup = {
  protectedUserId: string;
  label: string | null;
  items: AlertNotificationRecord[];
};

function alertTime(n: AlertNotificationRecord): number {
  return new Date(n.alert.callStartedAt ?? n.alert.detectedAt).getTime();
}

function groupByUser(notifications: AlertNotificationRecord[]): GuardianGroup[] {
  const map = new Map<string, GuardianGroup>();
  for (const n of notifications) {
    const g = map.get(n.protectedUserId);
    if (g) {
      g.items.push(n);
    } else {
      map.set(n.protectedUserId, { protectedUserId: n.protectedUserId, label: n.protectedUserLabel, items: [n] });
    }
  }
  return [...map.values()]
    .map((group) => ({
      ...group,
      items: [...group.items].sort((a, b) => alertTime(b) - alertTime(a)),
    }))
    .sort((a, b) => {
      if (a.label && !b.label) return -1;
      if (!a.label && b.label) return 1;
      return (a.label ?? "").localeCompare(b.label ?? "");
    });
}

// ── main screen ───────────────────────────────────────────────────────────────

export function AlertsScreen(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();

  useFocusEffect(
    useCallback(() => {
      void queryClient.invalidateQueries({ queryKey: ["myAlerts"] });
      void queryClient.invalidateQueries({ queryKey: ["alertNotifications"] });
    }, [queryClient]),
  );

  useEffect(() => {
    const sub = DeviceEventEmitter.addListener(ALERT_LIST_CHANGED_EVENT, () => {
      void queryClient.invalidateQueries({ queryKey: ["myAlerts"] });
      void queryClient.invalidateQueries({ queryKey: ["alertNotifications"] });
    });
    return () => sub.remove();
  }, [queryClient]);

  const myAlertsQ = useQuery({
    queryKey: ["myAlerts"],
    queryFn: () => api.alerts.listMine(),
  });

  const notificationsQ = useQuery({
    queryKey: ["alertNotifications"],
    queryFn: () => api.alerts.listNotifications(),
  });

  const markSeenMutation = useMutation({
    mutationFn: (id: string) => api.alerts.markSeen(id),
    onSuccess: () => {
      void queryClient.invalidateQueries({ queryKey: ["alertNotifications"] });
    },
  });

  // Archive/restore: the card moves at once, and comes back if the server refuses.
  const archiveMine = useMutation({
    mutationFn: (v: { ids: string[]; archived: boolean }) => api.alerts.archive(v),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: ["myAlerts"] });
      const prev = queryClient.getQueryData<ListMyAlertsResponse>(["myAlerts"]);
      const now = new Date().toISOString();
      queryClient.setQueryData<ListMyAlertsResponse>(["myAlerts"], (old) =>
        old && {
          ...old,
          alerts: old.alerts.map((a) =>
            v.ids.includes(a.id) && (!v.archived || a.status !== "active")
              ? { ...a, archivedAt: v.archived ? now : null }
              : a,
          ),
        },
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(["myAlerts"], ctx.prev);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["myAlerts"] }),
  });

  const archiveNotifications = useMutation({
    mutationFn: (v: { ids: string[]; archived: boolean }) => api.alerts.archiveNotifications(v),
    onMutate: async (v) => {
      await queryClient.cancelQueries({ queryKey: ["alertNotifications"] });
      const prev = queryClient.getQueryData<ListAlertNotificationsResponse>(["alertNotifications"]);
      const now = new Date().toISOString();
      queryClient.setQueryData<ListAlertNotificationsResponse>(["alertNotifications"], (old) =>
        old && {
          ...old,
          notifications: old.notifications.map((n) =>
            v.ids.includes(n.id) && (!v.archived || n.alert.status !== "active")
              ? { ...n, archivedAt: v.archived ? now : null }
              : n,
          ),
        },
      );
      return { prev };
    },
    onError: (_e, _v, ctx) => {
      if (ctx?.prev) queryClient.setQueryData(["alertNotifications"], ctx.prev);
    },
    onSettled: () => void queryClient.invalidateQueries({ queryKey: ["alertNotifications"] }),
  });

  const archiveFailed = archiveMine.isError || archiveNotifications.isError;

  const [selection, setSelection] = useState<Selection | null>(null);

  const setArchived = (kind: ListKind, ids: string[], archived: boolean) => {
    archiveMine.reset();
    archiveNotifications.reset();
    (kind === "mine" ? archiveMine : archiveNotifications).mutate({ ids, archived });
  };

  const isLoading = myAlertsQ.isLoading || notificationsQ.isLoading;
  const isRefetching = myAlertsQ.isRefetching || notificationsQ.isRefetching;

  const refetchAll = () => {
    void myAlertsQ.refetch();
    void notificationsQ.refetch();
  };

  const myAlerts = myAlertsQ.data?.alerts ?? [];
  const notifications = notificationsQ.data?.notifications ?? [];
  const myOpen = myAlerts.filter((a) => !a.archivedAt);
  const myArchived = myAlerts.filter((a) => a.archivedAt);
  const groups = groupByUser(notifications.filter((n) => !n.archivedAt));
  const archivedGroups = groupByUser(notifications.filter((n) => n.archivedAt));
  const archivedNotificationCount = notifications.length - groups.reduce((sum, g) => sum + g.items.length, 0);
  const unseenCount = notifications.filter((n) => !n.seen && !n.archivedAt).length;

  // An alert whose call is still going can't be archived yet.
  // One selection holds one list (mine or guardian, open or archived).
  const canSelect = (kind: ListKind, archived: boolean, active: boolean) => {
    if (!archived && active) return false;
    return !selection || (selection.kind === kind && selection.archived === archived);
  };

  const selectionProps = (kind: ListKind, id: string, archived: boolean, active: boolean) => {
    const selectable = canSelect(kind, archived, active);
    return {
      selecting: selection !== null,
      selected: selection?.ids.has(id) ?? false,
      selectable,
      onLongPress: () => {
        if (selectable) setSelection({ kind, archived, ids: new Set([id]) });
      },
      onToggle: () =>
        setSelection((sel) => {
          if (!sel) return sel;
          const ids = new Set(sel.ids);
          if (ids.has(id)) ids.delete(id);
          else ids.add(id);
          return ids.size === 0 ? null : { ...sel, ids };
        }),
    };
  };

  const selectAll = () => {
    if (!selection) return;
    const ids =
      selection.kind === "mine"
        ? (selection.archived ? myArchived : myOpen.filter((a) => a.status !== "active")).map((a) => a.id)
        : (selection.archived ? archivedGroups : groups)
            .flatMap((g) => g.items)
            .filter((n) => selection.archived || n.alert.status !== "active")
            .map((n) => n.id);
    setSelection({ ...selection, ids: new Set(ids) });
  };

  const applySelection = () => {
    if (!selection) return;
    setArchived(selection.kind, [...selection.ids], !selection.archived);
    setSelection(null);
  };

  const renderMine = (item: AlertRecord) => {
    const archived = item.archivedAt != null;
    const sel = selectionProps("mine", item.id, archived, item.status === "active");
    return (
      <SwipeRow
        key={item.id}
        enabled={!selection && sel.selectable}
        label={archived ? t("alerts.swipeRestore") : t("alerts.swipeArchive")}
        color={archived ? "#2E7D32" : "#37474F"}
        onSwipe={() => setArchived("mine", [item.id], !archived)}
      >
        <Selectable {...sel}>
          <MyAlertCard item={item} />
        </Selectable>
      </SwipeRow>
    );
  };

  const renderGuardian = (item: AlertNotificationRecord) => {
    const archived = item.archivedAt != null;
    const sel = selectionProps("guardian", item.id, archived, item.alert.status === "active");
    return (
      <SwipeRow
        key={item.id}
        enabled={!selection && sel.selectable}
        label={archived ? t("alerts.swipeRestore") : t("alerts.swipeArchive")}
        color={archived ? "#2E7D32" : "#37474F"}
        onSwipe={() => setArchived("guardian", [item.id], !archived)}
      >
        <Selectable {...sel}>
          <GuardianCard
            item={item}
            onMarkSeen={(id) => markSeenMutation.mutate(id)}
            pending={markSeenMutation.isPending}
            onLongPress={sel.onLongPress}
          />
        </Selectable>
      </SwipeRow>
    );
  };

  if (isLoading) {
    return (
      <SafeAreaView style={styles.safe}>
        <StatusBar barStyle="light-content" backgroundColor="#0D1B2A" />
        <View style={styles.centered}>
          <ActivityIndicator size="large" color="#4FC3F7" />
        </View>
      </SafeAreaView>
    );
  }

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" backgroundColor="#0D1B2A" />
      <ScrollView
        contentContainerStyle={styles.container}
        refreshControl={
          <RefreshControl
            refreshing={isRefetching}
            onRefresh={refetchAll}
            tintColor="#4FC3F7"
            colors={["#4FC3F7"]}
          />
        }
      >
        <View style={styles.headerRow}>
          <Text style={styles.header}>{t("alerts.title")}</Text>
          {unseenCount > 0 && (
            <View style={styles.badge}>
              <Text style={styles.badgeText}>{unseenCount}</Text>
            </View>
          )}
        </View>

        {(myOpen.length > 0 || groups.length > 0) && (
          <Text style={styles.hint}>{t("alerts.archiveHint")}</Text>
        )}
        {archiveFailed && <Text style={styles.errorBanner}>{t("alerts.archiveError")}</Text>}

        <Collapsible storageKey="mine" title={t("alerts.myAlerts")} count={myOpen.length} variant="section">
          {myAlertsQ.isError && (
            <TouchableOpacity onPress={() => void myAlertsQ.refetch()}>
              <Text style={styles.errorBanner}>{t("alerts.loadFailed")}</Text>
            </TouchableOpacity>
          )}

          {myOpen.length === 0 && !myAlertsQ.isError && (
            <View style={styles.emptyCard}>
              <Text style={styles.emptyTitle}>
                {myArchived.length > 0 ? t("alerts.allArchived") : t("alerts.noMyAlerts")}
              </Text>
            </View>
          )}

          {myOpen.map(renderMine)}

          {myArchived.length > 0 && (
            <Collapsible
              storageKey="mine.archived"
              title={t("alerts.archived")}
              count={myArchived.length}
              variant="archive"
              defaultCollapsed
            >
              {myArchived.map(renderMine)}
            </Collapsible>
          )}
        </Collapsible>

        <Collapsible
          storageKey="guardian"
          title={t("alerts.guardingSection")}
          count={notifications.length - archivedNotificationCount}
          variant="section"
        >
          {notificationsQ.isError && (
            <TouchableOpacity onPress={() => void notificationsQ.refetch()}>
              <Text style={styles.errorBanner}>{t("alerts.loadFailed")}</Text>
            </TouchableOpacity>
          )}

          {groups.length === 0 && !notificationsQ.isError && (
            <View style={styles.emptyCard}>
              {notifications.length > 0 ? (
                <Text style={styles.emptyTitle}>{t("alerts.allArchived")}</Text>
              ) : (
                <>
                  <Text style={styles.emptyTitle}>{t("alerts.noGuarding")}</Text>
                  <Text style={styles.emptyBody}>{t("alerts.noGuardingSub")}</Text>
                </>
              )}
            </View>
          )}

          {groups.map((group) => (
            <Collapsible
              key={group.protectedUserId}
              storageKey={`guardian.${group.protectedUserId}`}
              title={group.label ?? t("alerts.unknownUser")}
              count={group.items.length}
              variant="group"
            >
              {group.items.map(renderGuardian)}
            </Collapsible>
          ))}

          {archivedGroups.length > 0 && (
            <Collapsible
              storageKey="guardian.archived"
              title={t("alerts.archived")}
              count={archivedNotificationCount}
              variant="archive"
              defaultCollapsed
            >
              {archivedGroups.map((group) => (
                <Collapsible
                  key={group.protectedUserId}
                  storageKey={`guardian.archived.${group.protectedUserId}`}
                  title={group.label ?? t("alerts.unknownUser")}
                  count={group.items.length}
                  variant="group"
                >
                  {group.items.map(renderGuardian)}
                </Collapsible>
              ))}
            </Collapsible>
          )}
        </Collapsible>
      </ScrollView>

      {selection && (
        <View style={styles.selectionBar}>
          <Text style={styles.selectionCount}>{t("alerts.selectedCount", { n: selection.ids.size })}</Text>
          <TouchableOpacity onPress={selectAll} activeOpacity={0.7}>
            <Text style={styles.selectionLink}>{t("alerts.selectAll")}</Text>
          </TouchableOpacity>
          <TouchableOpacity onPress={() => setSelection(null)} activeOpacity={0.7}>
            <Text style={styles.selectionLink}>{t("alerts.cancel")}</Text>
          </TouchableOpacity>
          <TouchableOpacity style={styles.selectionAction} onPress={applySelection} activeOpacity={0.8}>
            <Text style={styles.selectionActionText}>
              {selection.archived ? t("alerts.restoreAction") : t("alerts.archiveAction")}
            </Text>
          </TouchableOpacity>
        </View>
      )}
    </SafeAreaView>
  );
}

// ── styles ───────────────────────────────────────────────────────────────────

const styles = StyleSheet.create({
  safe:          { flex: 1, backgroundColor: "#0D1B2A" },
  centered:      { flex: 1, justifyContent: "center", alignItems: "center" },
  container:     { padding: 24, paddingBottom: 96, gap: 24 },
  hint:          { color: "#546E7A", fontSize: 11, marginTop: -16 },

  headerRow:     { flexDirection: "row", alignItems: "center", gap: 10 },
  header:        { color: "#FFFFFF", fontSize: 28, fontWeight: "700", flex: 1 },
  badge:         { backgroundColor: "#F44336", borderRadius: 12, paddingHorizontal: 8, paddingVertical: 2 },
  badgeText:     { color: "#FFFFFF", fontSize: 12, fontWeight: "700" },

  section:       { gap: 10 },
  sectionTitle:  { color: "#4FC3F7", fontSize: 13, fontWeight: "700", textTransform: "uppercase", letterSpacing: 1 },

  emptyCard:     { backgroundColor: "#0F2A40", borderRadius: 12, padding: 16, borderWidth: 1, borderColor: "#1E3A5F", gap: 4 },
  emptyTitle:    { color: "#90A4AE", fontSize: 14 },
  emptyBody:     { color: "#546E7A", fontSize: 12, lineHeight: 18 },

  errorBanner:   { color: "#EF5350", fontSize: 13, backgroundColor: "#1A0A0A", borderRadius: 8, padding: 12, borderWidth: 1, borderColor: "#EF5350" },

  group:         { gap: 8 },
  groupHeader:   { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingHorizontal: 2 },
  groupTitle:    { color: "#ECEFF1", fontSize: 14, fontWeight: "600" },
  groupSub:      { color: "#546E7A", fontSize: 11 },
  archiveTitle:  { color: "#90A4AE", fontSize: 13, fontWeight: "600" },

  collapseHeader:{ flexDirection: "row", alignItems: "center", gap: 8, paddingVertical: 4, paddingHorizontal: 2 },
  archiveHeader: { borderTopWidth: 1, borderTopColor: "#1E3A5F", paddingTop: 10, marginTop: 4 },
  collapseSpacer:{ flex: 1 },
  chevronIconRight: { transform: [{ rotate: "-45deg" }] },

  swipeBg:       { ...StyleSheet.absoluteFillObject, borderRadius: 14, justifyContent: "center", alignItems: "flex-end", paddingRight: 20 },
  swipeLabel:    { color: "#FFFFFF", fontSize: 13, fontWeight: "700" },

  selectOverlay:    { ...StyleSheet.absoluteFillObject, borderRadius: 14, borderWidth: 2, borderColor: "transparent", alignItems: "flex-end", padding: 10 },
  selectOverlayOn:  { borderColor: "#4FC3F7", backgroundColor: "#4FC3F71A" },
  selectOverlayOff: { backgroundColor: "#0D1B2A99" },
  checkbox:         { width: 22, height: 22, borderRadius: 11, borderWidth: 2, borderColor: "#90A4AE", backgroundColor: "#0D1B2A", alignItems: "center", justifyContent: "center" },
  checkboxOn:       { borderColor: "#4FC3F7", backgroundColor: "#4FC3F7" },
  checkmark:        { color: "#0D1B2A", fontSize: 13, fontWeight: "800" },

  selectionBar:        { position: "absolute", left: 12, right: 12, bottom: 12, flexDirection: "row", alignItems: "center", gap: 14, backgroundColor: "#132F4C", borderRadius: 14, borderWidth: 1, borderColor: "#1E3A5F", paddingVertical: 10, paddingHorizontal: 14 },
  selectionCount:      { color: "#ECEFF1", fontSize: 13, fontWeight: "600", flex: 1 },
  selectionLink:       { color: "#4FC3F7", fontSize: 13 },
  selectionAction:     { backgroundColor: "#4FC3F7", borderRadius: 8, paddingVertical: 7, paddingHorizontal: 12 },
  selectionActionText: { color: "#0D1B2A", fontSize: 13, fontWeight: "700" },

  card:          {
    backgroundColor: "#0F2A40",
    borderRadius: 14,
    borderWidth: 1,
    borderColor: "#1E3A5F",
    flexDirection: "row",
    overflow: "hidden",
  },
  cardUnseen:    { borderColor: "#4FC3F7", backgroundColor: "#0A2035" },
  cardActive:    { borderColor: "#FF6F00", backgroundColor: "#1A1200" },
  riskBar:       { width: 4 },
  cardBody:      { flex: 1, padding: 14, gap: 8 },

  topRow:        { flexDirection: "row", alignItems: "center", gap: 8 },
  riskBadge:     { borderRadius: 6, paddingHorizontal: 8, paddingVertical: 3, borderWidth: 1 },
  riskBadgeText: { fontSize: 11, fontWeight: "700" },
  liveBadge:     { backgroundColor: "#FF6F0022", borderColor: "#FF6F00" },
  liveBadgeText: { color: "#FF6F00" },
  timeText:      { color: "#546E7A", fontSize: 11, flex: 1, textAlign: "right" },
  unseenDot:     { width: 8, height: 8, borderRadius: 4, backgroundColor: "#4FC3F7" },

  midRow:        { flexDirection: "row", alignItems: "center", gap: 6, flexWrap: "wrap" },
  callerLabel:   { color: "#546E7A", fontSize: 11 },
  callerHash:    { color: "#90A4AE", fontSize: 12, fontFamily: "monospace" },
  bottomRow:     { flexDirection: "row", alignItems: "center", justifyContent: "space-between" },
  durationText:  { color: "#546E7A", fontSize: 11, marginLeft: "auto" },
  durationActive:{ color: "#FF6F00", fontWeight: "700" },

  categoryText:  { color: "#78909C", fontSize: 11, fontStyle: "italic" },
  snippet:       { color: "#90A4AE", fontSize: 12, lineHeight: 18, fontStyle: "italic" },
  tapHint:       { color: "#4FC3F7", fontSize: 10, opacity: 0.7 },

  reportToggle:      { flexDirection: "row", alignItems: "center", justifyContent: "space-between", paddingTop: 6, borderTopWidth: 1, borderTopColor: "#1E3A5F" },
  reportToggleText:  { color: "#4FC3F7", fontSize: 12 },
  chevronIcon:       { width: 9, height: 9, borderRightWidth: 2, borderBottomWidth: 2, borderColor: "#4FC3F7", transform: [{ rotate: "45deg" }] },
  chevronIconUp:     { transform: [{ rotate: "-135deg" }] },
  reportedBadge:     { backgroundColor: "#1B3A2A", borderRadius: 6, paddingHorizontal: 8, paddingVertical: 5, marginTop: 4 },
  reportedText:      { color: "#4CAF50", fontSize: 11 },
  reportForm:        { gap: 10, paddingTop: 4 },
  chipRow:           { flexDirection: "row", flexWrap: "wrap", gap: 6 },
  chip:              { borderRadius: 14, paddingHorizontal: 10, paddingVertical: 5, borderWidth: 1, borderColor: "#1E3A5F", backgroundColor: "#0D1B2A" },
  chipSelected:      { borderColor: "#4FC3F7", backgroundColor: "#0A2035" },
  chipText:          { color: "#78909C", fontSize: 11 },
  chipTextSelected:  { color: "#4FC3F7", fontWeight: "600" },
  submitBtn:         { backgroundColor: "#4FC3F7", borderRadius: 8, padding: 10, alignItems: "center" },
  submitBtnDisabled: { backgroundColor: "#1E3A5F", opacity: 0.5 },
  submitBtnText:     { color: "#0D1B2A", fontWeight: "700", fontSize: 13 },
});
