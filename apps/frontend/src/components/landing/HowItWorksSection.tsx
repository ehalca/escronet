"use client";

import { useTranslation } from "react-i18next";
import { ScrollStory, type StoryStep } from "./scroll-story/ScrollStory";
import { SCENES } from "./how-it-works/scenes";

const STEPS = [
  { key: "s1", accent: "text-sky-400", dot: "bg-sky-400" },
  { key: "s2", accent: "text-purple-400", dot: "bg-purple-400" },
  { key: "s3", accent: "text-indigo-400", dot: "bg-indigo-400" },
  { key: "s4", accent: "text-amber-400", dot: "bg-amber-400" },
  { key: "s5", accent: "text-red-400", dot: "bg-red-400" },
  { key: "s6", accent: "text-emerald-400", dot: "bg-emerald-400" },
] as const;

export function HowItWorksSection() {
  const { t } = useTranslation();
  const steps: StoryStep[] = STEPS.map((s) => ({
    ...s,
    title: t(`landing.howItWorks.steps.${s.key}.title`),
    body: t(`landing.howItWorks.steps.${s.key}.body`),
  }));

  return (
    <ScrollStory
      id="how-it-works"
      className="bg-navy-800/40"
      title={t("landing.howItWorks.title")}
      subtitle={t("landing.howItWorks.subtitle")}
      steps={steps}
      scenes={SCENES}
      stepLabel={(n) => t("landing.howItWorks.stepLabel", { n })}
      footer={<p className="mt-16 text-center text-sm text-muted max-w-2xl mx-auto">🔒 {t("landing.howItWorks.privacyNote")}</p>}
    />
  );
}
