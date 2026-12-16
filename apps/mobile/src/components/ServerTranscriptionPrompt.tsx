import React, { useState } from "react";
import { Modal, StyleSheet, Text, TouchableOpacity, View } from "react-native";
import { useTranslation } from "react-i18next";
import { getPromptShownAt, markPromptShown, useDeviceTier } from "../storage/perfStore";
import {
  shouldShowServerTranscriptionPrompt,
  useServerTranscriptionSettings,
} from "../services/serverTranscriptionService";
import { ServerTranscriptionConsentModal } from "./ServerTranscriptionConsentModal";

/**
 * One-time suggestion to turn on cloud transcription, for low-tier phones only
 * (docs/server-transcription.md → Behaviour per tier). Mounted once in AppNavigator
 * after startup. Either button marks it shown, so it never appears again; the option
 * stays available in Settings.
 */
export function ServerTranscriptionPrompt(): React.JSX.Element | null {
  const { t } = useTranslation();
  const settings = useServerTranscriptionSettings();
  // The tier is live: on first launch the benchmark finishes a few seconds after startup,
  // and the prompt appears then. shownAt is read once; after that `step` tracks it.
  const tier = useDeviceTier();
  const [shownAt] = useState(getPromptShownAt);
  const [step, setStep] = useState<"prompt" | "consent" | "done">("prompt");

  if (step === "done") return null;
  if (step === "prompt" && !shouldShowServerTranscriptionPrompt(settings.data, tier, shownAt)) {
    return null;
  }

  if (step === "consent" && settings.data) {
    return (
      <ServerTranscriptionConsentModal
        visible
        requiredConsentVersion={settings.data.requiredConsentVersion}
        onClose={() => setStep("done")}
      />
    );
  }

  const dismiss = (next: "consent" | "done") => {
    markPromptShown();
    setStep(next);
  };

  return (
    <Modal visible transparent animationType="fade" onRequestClose={() => dismiss("done")}>
      <View style={styles.overlay}>
        <View style={styles.card}>
          <Text style={styles.title}>{t("serverTranscription.promptTitle")}</Text>
          <Text style={styles.body}>{t("serverTranscription.promptBody")}</Text>
          <View style={styles.buttons}>
            <TouchableOpacity style={[styles.secondaryBtn, styles.flex1]} onPress={() => dismiss("done")}>
              <Text style={styles.secondaryBtnText}>{t("serverTranscription.promptNotNow")}</Text>
            </TouchableOpacity>
            <TouchableOpacity style={[styles.primaryBtn, styles.flex1]} onPress={() => dismiss("consent")}>
              <Text style={styles.primaryBtnText}>{t("serverTranscription.promptEnable")}</Text>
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
    gap: 14,
    borderWidth: 1,
    borderColor: "#1E3A5F",
  },
  title: { color: "#FFFFFF", fontSize: 20, fontWeight: "700", textAlign: "center" },
  body: { color: "#90A4AE", fontSize: 14, textAlign: "center", lineHeight: 22 },
  buttons: { flexDirection: "row", gap: 10 },
  primaryBtn: { backgroundColor: "#1565C0", borderRadius: 12, paddingVertical: 14, alignItems: "center", justifyContent: "center" },
  primaryBtnText: { color: "#FFFFFF", fontSize: 15, fontWeight: "700" },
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
  flex1: { flex: 1 },
});
