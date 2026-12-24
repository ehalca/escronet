import React, { useCallback, useEffect, useState } from "react";
import {
  AppState,
  NativeModules,
  Platform,
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  ScrollView,
  StatusBar,
  Switch,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { DEFAULT_ALERT_AUTO_ARCHIVE } from "@escronet/shared";
import type { AlertAutoArchive } from "@escronet/shared";
import { api } from "../api/api";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { SettingsStackParamList } from "../navigation/types";
import { getUserId } from "../storage/authStore";
import {
  isServerTranscriptionActive,
  needsConsent,
  showServerTranscriptionSetting,
  useServerTranscriptionSettings,
  useUpdateServerTranscription,
} from "../services/serverTranscriptionService";
import { ServerTranscriptionConsentModal } from "../components/ServerTranscriptionConsentModal";
import {
  GUARDIAN_SHARING_SUPPORTED,
  useGuardianSharing,
  useUpdateGuardianSharing,
} from "../services/guardianSharingService";
import { GuardianSharingConsentModal } from "../components/GuardianSharingConsentModal";

const OverlayPermission = NativeModules.OverlayPermission as
  | { isFullScreenIntentGranted: () => Promise<boolean>; requestFullScreenIntent: () => void }
  | undefined;

type Props = {
  navigation: NativeStackNavigationProp<SettingsStackParamList, "SettingsMain">;
};

export function SettingsScreen({ navigation }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const userId = getUserId();

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" backgroundColor="#0D1B2A" />
      <ScrollView contentContainerStyle={styles.container}>
        <Section title={t("settings.sectionProtection")}>
          <SettingsRow
            label={t("settings.guardianSetup")}
            sublabel={t("settings.guardianSetupSubtitle")}
            onPress={() => navigation.navigate("Guardian")}
            hasChevron
          />
          <GuardianSharingRow />
          <ServerTranscriptionRow />
          <FullScreenWarningRow />
        </Section>

        <Section title={t("settings.sectionAlerts")}>
          <AutoArchiveRow />
        </Section>

        <Section title={t("settings.sectionAccount")}>
          <SettingsRow label={t("settings.deviceId")} sublabel={userId ?? "—"} />
        </Section>
      </ScrollView>
    </SafeAreaView>
  );
}

const AUTO_ARCHIVE_OPTIONS: AlertAutoArchive[] = ["1d", "1w", "1m"];

/** After how long ended alerts move to Archived (docs/alerts.md → Archive). */
function AutoArchiveRow(): React.JSX.Element {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const settings = useQuery({
    queryKey: ["alertArchiveSettings"],
    queryFn: () => api.alerts.getArchiveSettings(),
  });
  const update = useMutation({
    mutationFn: (autoArchiveAfter: AlertAutoArchive) => api.alerts.updateArchiveSettings({ autoArchiveAfter }),
    onSuccess: (data) => queryClient.setQueryData(["alertArchiveSettings"], data),
  });

  const current = update.isPending
    ? update.variables
    : (settings.data?.autoArchiveAfter ?? DEFAULT_ALERT_AUTO_ARCHIVE);

  return (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{t("settings.autoArchiveLabel")}</Text>
        <Text style={styles.rowSublabel} numberOfLines={2}>
          {update.isError ? t("settings.autoArchiveError") : t("settings.autoArchiveSublabel")}
        </Text>
        <View style={styles.segment}>
          {AUTO_ARCHIVE_OPTIONS.map((option) => {
            const selected = option === current;
            return (
              <TouchableOpacity
                key={option}
                style={[styles.segmentItem, selected && styles.segmentItemOn]}
                onPress={() => {
                  if (!selected && !update.isPending) {
                    update.reset();
                    update.mutate(option);
                  }
                }}
                disabled={settings.isLoading}
                activeOpacity={0.7}
              >
                <Text style={[styles.segmentText, selected && styles.segmentTextOn]}>
                  {t(`settings.autoArchive_${option}`)}
                </Text>
              </TouchableOpacity>
            );
          })}
        </View>
      </View>
    </View>
  );
}

/** Cloud transcription switch (docs/server-transcription.md), on every tier. */
function ServerTranscriptionRow(): React.JSX.Element | null {
  const { t } = useTranslation();
  const settings = useServerTranscriptionSettings();
  const update = useUpdateServerTranscription();
  const [consentVisible, setConsentVisible] = useState(false);

  const data = settings.data;
  if (!data || !showServerTranscriptionSetting(data)) return null;

  const active = isServerTranscriptionActive(data);
  // While a change is in flight, show where the switch is going.
  const value = update.isPending ? (update.variables?.enabled ?? active) : active;

  const handleToggle = (next: boolean) => {
    update.reset();
    if (!next) {
      update.mutate({ enabled: false });
    } else if (needsConsent(data)) {
      setConsentVisible(true);
    } else {
      update.mutate({ enabled: true, consentVersion: data.requiredConsentVersion });
    }
  };

  return (
    <>
      <SettingsRow
        label={t("serverTranscription.settingLabel")}
        sublabel={update.isError ? t("serverTranscription.updateError") : t("serverTranscription.settingSublabel")}
        sublabelLines={3}
        right={
          <Switch
            value={value}
            onValueChange={handleToggle}
            disabled={update.isPending}
            trackColor={{ false: "#37474F", true: "#1565C0" }}
            thumbColor={value ? "#4FC3F7" : "#607D8B"}
          />
        }
      />
      <ServerTranscriptionConsentModal
        visible={consentVisible}
        requiredConsentVersion={data.requiredConsentVersion}
        onClose={() => setConsentVisible(false)}
      />
    </>
  );
}

/**
 * Shown only while the full-screen intent permission is off (Android 14+ Play installs):
 * the scam warning then can't open over the lock screen. Re-checked on return to the app.
 */
function FullScreenWarningRow(): React.JSX.Element | null {
  const { t } = useTranslation();
  const [granted, setGranted] = useState(true);

  const check = useCallback(() => {
    OverlayPermission?.isFullScreenIntentGranted().then(setGranted).catch(() => setGranted(true));
  }, []);

  useEffect(() => {
    if (Platform.OS !== "android") return;
    check();
    const sub = AppState.addEventListener("change", (state) => {
      if (state === "active") check();
    });
    return () => sub.remove();
  }, [check]);

  if (granted || !OverlayPermission) return null;

  return (
    <SettingsRow
      label={t("settings.fullScreenLabel")}
      sublabel={t("settings.fullScreenSublabel")}
      sublabelLines={3}
      onPress={() => OverlayPermission.requestFullScreenIntent()}
      hasChevron
    />
  );
}

/** Excerpt sharing with guardians (docs/guardian.md): a separate consent, off by default. */
function GuardianSharingRow(): React.JSX.Element | null {
  const { t } = useTranslation();
  const sharing = useGuardianSharing();
  const update = useUpdateGuardianSharing();
  const [consentVisible, setConsentVisible] = useState(false);

  if (!GUARDIAN_SHARING_SUPPORTED || !sharing.data) return null;

  const active = sharing.data.shareExcerpts;
  const value = update.isPending ? (update.variables ?? active) : active;

  const handleToggle = (next: boolean) => {
    update.reset();
    // Turning it off needs no confirmation; turning it on always asks.
    if (next) setConsentVisible(true);
    else update.mutate(false);
  };

  return (
    <>
      <SettingsRow
        label={t("guardianSharing.settingLabel")}
        sublabel={update.isError ? t("guardianSharing.updateError") : t("guardianSharing.settingSublabel")}
        sublabelLines={3}
        right={
          <Switch
            value={value}
            onValueChange={handleToggle}
            disabled={update.isPending}
            trackColor={{ false: "#37474F", true: "#1565C0" }}
            thumbColor={value ? "#4FC3F7" : "#607D8B"}
          />
        }
      />
      <GuardianSharingConsentModal visible={consentVisible} onClose={() => setConsentVisible(false)} />
    </>
  );
}

function Section({ title, children }: { title: string; children: React.ReactNode }): React.JSX.Element {
  return (
    <View style={styles.section}>
      <Text style={styles.sectionTitle}>{title}</Text>
      <View style={styles.sectionCard}>{children}</View>
    </View>
  );
}

function SettingsRow({
  label,
  sublabel,
  sublabelLines = 1,
  onPress,
  hasChevron,
  right,
}: {
  label: string;
  sublabel?: string;
  sublabelLines?: number;
  onPress?: () => void;
  hasChevron?: boolean;
  right?: React.ReactNode;
}): React.JSX.Element {
  const content = (
    <View style={styles.row}>
      <View style={styles.rowText}>
        <Text style={styles.rowLabel}>{label}</Text>
        {sublabel ? <Text style={styles.rowSublabel} numberOfLines={sublabelLines}>{sublabel}</Text> : null}
      </View>
      {right}
      {hasChevron ? <Text style={styles.chevron}>›</Text> : null}
    </View>
  );

  return onPress ? (
    <TouchableOpacity onPress={onPress} activeOpacity={0.7}>
      {content}
    </TouchableOpacity>
  ) : (
    content
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: "#0D1B2A" },
  container: { padding: 24, gap: 24 },
  section: { gap: 8 },
  sectionTitle: {
    color: "#607D8B",
    fontSize: 12,
    fontWeight: "600",
    textTransform: "uppercase",
    letterSpacing: 1,
    paddingHorizontal: 4,
  },
  sectionCard: {
    backgroundColor: "#0F2A40",
    borderRadius: 12,
    borderWidth: 1,
    borderColor: "#1E3A5F",
    overflow: "hidden",
  },
  row: {
    flexDirection: "row",
    alignItems: "center",
    padding: 16,
    borderBottomWidth: 1,
    borderBottomColor: "#1E3A5F",
  },
  rowText: { flex: 1, marginRight: 8 },
  rowLabel: { color: "#FFFFFF", fontSize: 16 },
  rowSublabel: { color: "#607D8B", fontSize: 12, marginTop: 2 },
  chevron: { color: "#607D8B", fontSize: 22, marginLeft: 8 },
  segment: { flexDirection: "row", gap: 8, marginTop: 12 },
  segmentItem: {
    flex: 1,
    alignItems: "center",
    paddingVertical: 8,
    borderRadius: 8,
    borderWidth: 1,
    borderColor: "#1E3A5F",
    backgroundColor: "#0D1B2A",
  },
  segmentItemOn: { borderColor: "#4FC3F7", backgroundColor: "#0A2035" },
  segmentText: { color: "#78909C", fontSize: 13 },
  segmentTextOn: { color: "#4FC3F7", fontWeight: "600" },
});
