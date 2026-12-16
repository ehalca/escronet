"use client";

import { useTranslation } from "react-i18next";
import { NavBar } from "@/components/landing/NavBar";
import { Footer } from "@/components/landing/Footer";
import { use } from "react";

const SECTIONS = ["t1", "t2", "t3", "t4", "t5", "t6", "t7", "t8", "t9", "t10"] as const;

export default function TermsPage({
  params,
}: {
  params: Promise<{ lang: string }>;
}) {
  const { lang } = use(params);
  const { t } = useTranslation();

  return (
    <div className="min-h-screen bg-navy-900 text-white">
      <NavBar lang={lang} />

      <main className="max-w-3xl mx-auto px-6 pt-32 pb-24">
        <h1 className="text-4xl font-bold text-sky-400 mb-2">
          {t("landing.termsPage.title")}
        </h1>
        <p className="text-muted text-sm mb-12">{t("landing.termsPage.updated")}</p>

        <p className="text-gray-300 leading-relaxed mb-12">
          {t("landing.termsPage.intro")}
        </p>

        <div className="space-y-10">
          {SECTIONS.map((s) => (
            <section key={s}>
              <h2 className="text-xl font-semibold text-white mb-3">
                {t(`landing.termsPage.${s}t`)}
              </h2>
              <p className="text-gray-300 leading-relaxed whitespace-pre-line">
                {t(`landing.termsPage.${s}b`)}
              </p>
            </section>
          ))}
        </div>
      </main>

      <Footer lang={lang} />
    </div>
  );
}
