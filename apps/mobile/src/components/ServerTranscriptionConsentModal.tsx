import React from "react";
import {
  ActivityIndicator,
  Linking,
  Modal,
  ScrollView,
  StyleSheet,
  Text,
  TouchableOpacity,
  View,
  useWindowDimensions,
} from "react-native";
import { useTranslation } from "react-i18next";
import { useUpdateServerTranscription } from "../services/serverTranscriptionService";

type Props = {
  visible: boolean;
  /** The consent version the backend requires; sent back as the version agreed to. */
  requiredConsentVersion: string;
  /** Called with true once the option is on, false when the user cancelled. */
  onClose: (enabled: boolean) => void;
};

/**
 * Consent screen for cloud transcription. Shown each time the option is turned on
 * without consent to the current text. The facts here must match the privacy page;
 * bump SERVER_TRANSCRIPTION_CONSENT_VERSION on the backend whenever they change.
 */
export function ServerTranscriptionConsentModal({ visible, requiredConsentVersion, onClose }: Props): React.JSX.Element {
  const { t, i18n } = useTranslation();
  // A percentage maxHeight is not applied inside an Android Modal, so the card ran off
  // the screen and could not scroll. Use pixels from the window size instead.
  const { height } = useWindowDimensions();
  const update = useUpdateServerTranscription();

  const handleAgree = () => {
    update.mutate(
      { enabled: true, consentVersion: requiredConsentVersion },
      { onSuccess: () => onClose(true) },
    );
  };

  const handleCancel = () => {
    if (update.isPending) return;
    update.reset();
    onClose(false);
  };

  const facts = [
    t("serverTranscription.consentWhatSent"),
    t("serverTranscription.consentDeleted"),
    t("serverTranscription.consentKept"),
    t("serverTranscription.consentOff"),
  ];

  return (
    <Modal visible={visible} transparent animationType="fade" onRequestClose={handleCancel}>
      <View style={styles.overlay}>
        <View style={[styles.card, { maxHeight: height * 0.85 }]}>
          <ScrollView style={styles.scroll} contentContainerStyle={styles.content}>
            <Text style={styles.title}>{t("serverTranscription.consentTitle")}</Text>
            <Text style={styles.body}>{t("serverTranscription.consentIntro")}</Text>
            {facts.map((fact) => (
              <View key={fact} style={styles.factRow}>
                <Text style={styles.bullet}>•</Text>
                <Text style={styles.fact}>{fact}</Text>
              </View>
            ))}
            <Text style={styles.controller}>{t("serverTranscription.consentController")}</Text>
            <View style={styles.links}>
              <TouchableOpacity
                onPress={() => void Linking.openURL(`https://escronet.com/${i18n.language}/privacy`)}
                accessibilityRole="link"
              >
                <Text style={styles.link}>{t("serverTranscription.privacyLink")}</Text>
              </TouchableOpacity>
              <TouchableOpacity
                onPress={() => void Linking.openURL(`https://escronet.com/${i18n.language}/terms`)}
                accessibilityRole="link"
              >
                <Text style={styles.link}>{t("serverTranscription.termsLink")}</Text>
              </TouchableOpacity>
            </View>
            {update.isError ? <Text style={styles.error}>{t("serverTranscription.updateError")}</Text> : null}
          </ScrollView>
          <View style={styles.buttons}>
            <TouchableOpacity style={[styles.secondaryBtn, styles.flex1]} onPress={handleCancel} disabled={update.isPending}>
              <Text style={styles.secondaryBtnText}>{t("serverTranscription.cancel")}</Text>
            </TouchableOpacity>
            <TouchableOpacity
              style={[styles.primaryBtn, styles.flex1, update.isPending && styles.disabledBtn]}
              onPress={handleAgree}
              disabled={update.isPending}
            >
              {update.isPending ? (
                <ActivityIndicator color="#fff" />
              ) : (
                <Text style={styles.primaryBtnText}>{t("serverTranscription.agree")}</Text>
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
    gap: 16,
    borderWidth: 1,
    borderColor: "#1E3A5F",
  },
  // flexShrink lets the list shrink inside the card's maxHeight; without it the text is clipped instead of scrolling.
  scroll: { flexGrow: 0, flexShrink: 1 },
  content: { gap: 12 },
  title: { color: "#FFFFFF", fontSize: 20, fontWeight: "700", textAlign: "center" },
  body: { color: "#CFD8DC", fontSize: 14, lineHeight: 21 },
  factRow: { flexDirection: "row", gap: 8 },
  bullet: { color: "#4FC3F7", fontSize: 14, lineHeight: 21 },
  fact: { flex: 1, color: "#90A4AE", fontSize: 14, lineHeight: 21 },
  link: { color: "#4FC3F7", fontSize: 14, fontWeight: "600", textDecorationLine: "underline" },
  controller: { color: "#90A4AE", fontSize: 13, lineHeight: 19 },
  links: { flexDirection: "row", flexWrap: "wrap", gap: 20 },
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
