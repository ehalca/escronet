"use client";

import { createInstance, type i18n as I18n } from "i18next";
import { I18nextProvider, initReactI18next } from "react-i18next";
import { LEGAL_INFO, resources, SUPPORTED_LANGUAGES } from "@escronet/i18n";
import type { SupportedLanguage } from "@escronet/i18n";

// One i18next instance per language, created on first use. A single shared instance
// rendered every language on the server in whichever language was requested first
// (it was only switched in an effect, on the client), so /ro and /ru failed hydration.
const instances = new Map<SupportedLanguage, I18n>();

function instanceFor(lang: SupportedLanguage): I18n {
  let instance = instances.get(lang);
  if (!instance) {
    instance = createInstance();
    void instance.use(initReactI18next).init({
      resources,
      lng: lang,
      fallbackLng: "en",
      initImmediate: false, // resources are inline: initialise synchronously
      interpolation: { escapeValue: false, defaultVariables: LEGAL_INFO },
    });
    instances.set(lang, instance);
  }
  return instance;
}

export function I18nProvider({
  lang,
  children,
}: {
  lang: string;
  children: React.ReactNode;
}) {
  const safeLang: SupportedLanguage = (
    SUPPORTED_LANGUAGES as readonly string[]
  ).includes(lang)
    ? (lang as SupportedLanguage)
    : "en";

  return <I18nextProvider i18n={instanceFor(safeLang)}>{children}</I18nextProvider>;
}
