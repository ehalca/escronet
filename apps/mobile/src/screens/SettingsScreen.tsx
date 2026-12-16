import React, { useState } from "react";
import {
  View,
  Text,
  TouchableOpacity,
  StyleSheet,
  SafeAreaView,
  StatusBar,
  Switch,
} from "react-native";
import { useTranslation } from "react-i18next";
import type { NativeStackNavigationProp } from "@react-navigation/native-stack";
import type { SettingsStackParamList } from "../navigation/types";
import { getUserId } from "../storage/authStore";
import { useDeviceTier } from "../storage/perfStore";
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

type Props = {
  navigation: NativeStackNavigationProp<SettingsStackParamList, "SettingsMain">;
};

export function SettingsScreen({ navigation }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const userId = getUserId();

  return (
    <SafeAreaView style={styles.safe}>
      <StatusBar barStyle="light-content" backgroundColor="#0D1B2A" />
      <View style={styles.container}>
        <Section title={t("settings.sectionProtection")}>
          <SettingsRow
            label={t("settings.guardianSetup")}
            sublabel={t("settings.guardianSetupSubtitle")}
            onPress={() => navigation.navigate("Guardian")}
            hasChevron
          />
          <GuardianSharingRow />
          <ServerTranscriptionRow />
        </Section>

        <Section title={t("settings.sectionAccount")}>
          <SettingsRow label={t("settings.deviceId")} sublabel={userId ?? "—"} />
        </Section>
      </View>
    </SafeAreaView>
  );
}

/** Cloud transcription switch (docs/server-transcription.md). Hidden on high-tier phones. */
function ServerTranscriptionRow(): React.JSX.Element | null {
  const { t } = useTranslation();
  const settings = useServerTranscriptionSettings();
  const update = useUpdateServerTranscription();
  const [consentVisible, setConsentVisible] = useState(false);
  const tier = useDeviceTier();

  const data = settings.data;
  if (!data || !showServerTranscriptionSetting(data, tier)) return null;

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
  container: { flex: 1, padding: 24, gap: 24 },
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
});
