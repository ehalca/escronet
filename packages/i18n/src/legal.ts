/**
 * Facts the privacy policy, terms and the in-app consent screen interpolate as
 * {{operator}} and {{privacyEmail}} (set as i18next default variables in every i18n
 * init). Keep them in one place so the website and the app never disagree.
 *
 * The server country (the Republic of Moldova) is written into each translation
 * directly, because its grammar differs per language (ro "din Republica Moldova", ru
 * "в Республике Молдова").
 *
 * The controller is a private individual; GDPR Art. 13(1)(a) and Moldova's Law 195/2024
 * require naming them. If a legal entity takes over (docs/legal-server-transcription.md
 * §5.1), change operator and the "private individual" wording in privacyPage.s1b.
 * Changing either, or the server country, changes the consent text: bump
 * SERVER_TRANSCRIPTION_CONSENT_VERSION.
 */
export const LEGAL_INFO = {
  /** Legal name of the data controller, as it should appear in the privacy policy. */
  operator: "Eugen Halca",
  privacyEmail: "privacy@escronet.com",
} as const;
