"use client";

import { useTranslation } from "react-i18next";
import { ScrollStory, type StoryStep } from "./scroll-story/ScrollStory";
import { INSTALL_COMPANIONS, INSTALL_SCENES } from "./install/scenes";

// Told to the guardian: steps 1–4 and 7–8 happen on the protected person's phone,
// 5–6 on the guardian's own.
const STEPS = [
  { key: "s1", accent: "text-sky-400", dot: "bg-sky-400", phone: "theirPhone" },
  { key: "s2", accent: "text-purple-400", dot: "bg-purple-400", phone: "theirPhone" },
  { key: "s3", accent: "text-red-400", dot: "bg-red-400", phone: "theirPhone" },
  { key: "s4", accent: "text-emerald-400", dot: "bg-emerald-400", phone: "theirPhone" },
  { key: "s5", accent: "text-orange-400", dot: "bg-orange-400", phone: "yourPhone" },
  { key: "s6", accent: "text-rose-400", dot: "bg-rose-400", phone: "yourPhone" },
  { key: "s7", accent: "text-amber-400", dot: "bg-amber-400", phone: "theirPhone" },
  { key: "s8", accent: "text-teal-400", dot: "bg-teal-400", phone: "theirPhone" },
] as const;

export function InstallSection() {
  const { t, i18n } = useTranslation();
  const lang = i18n.language ?? "en";

  const steps: StoryStep[] = STEPS.map(({ phone: _phone, ...s }) => ({
    ...s,
    title: t(`landing.install.steps.${s.key}.title`),
    body: t(`landing.install.steps.${s.key}.body`),
    ...(s.key === "s2" && {
      link: { href: lang === "en" ? "/permissions" : `/${lang}/permissions`, label: t("landing.install.permissionsLink") },
    }),
  }));

  return (
    <ScrollStory
      id="setup"
      title={t("landing.install.title")}
      subtitle={t("landing.install.subtitle")}
      steps={steps}
      scenes={INSTALL_SCENES}
      companions={INSTALL_COMPANIONS}
      phoneLabels={STEPS.map((s) => t(`landing.install.scene.${s.phone}`))}
      stepLabel={(n) => t("landing.install.stepLabel", { n })}
    />
  );
}
