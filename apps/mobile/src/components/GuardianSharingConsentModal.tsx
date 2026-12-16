import React from "react";
import { ActivityIndicator, Modal, ScrollView, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useTranslation } from "react-i18next";
import { useUpdateGuardianSharing } from "../services/guardianSharingService";

type Props = {
  visible: boolean;
  /** Called with true once sharing is on, false when the user cancelled. */
  onClose: (enabled: boolean) => void;
};

/**
 * Separate consent for showing alert excerpts to guardians (docs/guardian.md → Excerpt
 * sharing). Guardians always see risk level and scam type; the excerpt only after this.
 * The facts must match the privacy page.
 */
export function GuardianSharingConsentModal({ visible, onClose }: Props): React.JSX.Element {
  const { t } = useTranslation();
  const update = useUpdateGuardianSharing();

  const handleAgree = () => {
    update.mutate(true, { onSuccess: () => onClose(true) });
  };

  const handleCancel = () => {
    if (update.isPending) return;
    update.reset();
    onClose(false);
  };

  const facts = [
    t("guardianSharing.consentWhat"),
    t("guardianSharing.consentWho"),
    t("guardianSharing.consentOff"),
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleCancel}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <ScrollView contentContainerStyle={styles.content}>
            <Text style={styles.title}>{t("guardianSharing.consentTitle")}</Text>
            <Text style={styles.body}>{t("guardianSharing.consentIntro")}</Text>
            {facts.map((fact) => (
              <View key={fact} style={styles.factRow}>
                <Text style={styles.bullet}>•</Text>
                <Text style={styles.fact}>{fact}</Text>
              </View>
            ))}
            {update.isError ? <Text style={styles.error}>{t("guardianSharing.updateError")}</Text> : null}
          </ScrollView>
          <View style={styles.buttons}>
            <TouchableOpacity style={[styles.secondaryBtn, styles.flex1]} onPress={handleCancel} disabled={update.isPending}>
              <Text style={styles.secondaryBtnText}>{t("guardianSharing.cancel")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.primaryBtn, styles.flex1, update.isPending && styles.disabledBtn]}
              onPress={handleAgree}
              disabled={update.isPending}
            >
              {update.isPending ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>{t("guardianSharing.agree")}</Text>
              )}
            </TouchableOpacity>
          </View>
        </View>
      </View>
    </Modal>
  );
}

const styles = StyleSheet.create({
  overlay: { flex: 1, backgroundColor: "rgba(0,0,0,0.75)", justifyContent: "center", alignItems: "center", padding: 24 },
  card: {
    backgroundColor: "#0F2A40",
    borderRadius: 20,
    padding: 24,
    width: "100%",
    maxHeight: "90%",
    gap: 16,
    borderWidth: 1,
    borderColor: "#1E3A5F",
  },
  content: { gap: 12 },
  title: { color: "#FFFFFF", fontSize: 20, fontWeight: "700", textAlign: "center" },
  body: { color: "#CFD8DC", fontSize: 14, lineHeight: 21 },
  factRow: { flexDirection: "row", gap: 8 },
  bullet: { color: "#4FC3F7", fontSize: 14, lineHeight: 21 },
  fact: { flex: 1, color: "#90A4AE", fontSize: 14, lineHeight: 21 },
  error: { color: "#EF5350", fontSize: 13 },
  buttons: { flexDirection: "row", gap: 10 },
  primaryBtn: { backgroundColor: "#1565C0", borderRadius: 12, paddingVertical: 14, paddingHorizontal: 8, alignItems: "center", justifyContent: "center" },
  primaryBtnText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700", textAlign: "center" },
  secondaryBtn: {
    backgroundColor: "#0F2A40",
    borderRadius: 12,
    paddingVertical: 14,
    alignItems: "center",
    justifyContent: "center",
    borderWidth: 1,
    borderColor: "#1E3A5F",
  },
  secondaryBtnText: { color: "#4FC3F7", fontSize: 15, fontWeight: "600" },
  disabledBtn: { opacity: 0.6 },
  flex1: { flex: 1 },
});
