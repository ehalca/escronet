// Checks the shared scam patterns: (1) scam-patterns.json still matches the patterns in
// the Android TranscriptAnalyzer.kt (until the app loads the JSON itself), and (2) the
// compiled JS analyzer gives the expected verdict on real transcripts, including Whisper
// mishearings from test calls. Run after `tsc` in packages/shared:
//   node packages/shared/scripts/check-scam-patterns.mjs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { analyzeTranscript, maskedSnippet } = require(join(here, "../dist/index.js"));
const json = JSON.parse(readFileSync(join(here, "../src/analyzer/scam-patterns.json"), "utf8"));
const kt = readFileSync(
  join(here, "../../../apps/mobile/android/app/src/main/java/com/escronet/TranscriptAnalyzer.kt"),
  "utf8",
);

let failures = 0;
const fail = (msg) => { failures++; console.error("FAIL " + msg); };

// (1) parity with Kotlin
const ktGroups = [...kt.matchAll(/Group\(\s*category\s*=\s*"(\w+)",\s*pattern\s*=\s*Regex\(([\s\S]*?)\)\s*\)\s*,?\s*(?=\n\s*(?:\/\/|Group\(|\)))/g)]
  .map(([, category, body]) => ({
    category,
    pattern: [...body.matchAll(/"""([\s\S]*?)"""/g)].map((m) => m[1]).join("").replaceAll("(?i)", ""),
  }));
if (ktGroups.length !== json.groups.length) fail(`group count: kotlin=${ktGroups.length} json=${json.groups.length}`);
ktGroups.forEach((g, i) => {
  const j = json.groups[i];
  if (!j || j.category !== g.category || j.pattern !== g.pattern) fail(`group ${i} (${g.category}) differs from TranscriptAnalyzer.kt`);
});

// (2) verdicts — [transcript, expected category or null]
const cases = [
  ["Да, пришло кода 1, 2, 3, 4.", "SMS_CODE_REQUEST"],
  ["Болкот подтверждение 1,2,3,4.", "SMS_CODE_REQUEST"],
  ["пришел код 2 3 4 1", "SMS_CODE_REQUEST"],
  ["Да, мне пришел код подтверждения. Сейчас продиктую 2-3-4-1.", "SMS_CODE_REQUEST"],
  ["Чтобы ее отменить, назовите КОД из СМС.", "SMS_CODE_REQUEST"],
  ["Da, am primit un mesaj. Codul este 4815.", "SMS_CODE_REQUEST"],
  ["Vă rog să ne spuneți codul de verificare primit prin SMS.", "SMS_CODE_REQUEST"],
  ["Please read me the code we just sent you.", "SMS_CODE_REQUEST"],
  ["Скажите, пожалуйста, ваш пароль от онлайн-банка.", "CREDENTIAL_REQUEST"],
  ["Назовите номер карты и срок действия.", "BANK_IMPERSONATION"],
  ["Установите программу AnyDesk, мы поможем.", "TECH_SUPPORT"],
  ["Пришел год 2 3 4 1", null],                                   // Whisper mishearing: no "код"
  ["Привет, я буду дома около семи. Купить хлеб и молоко?", null],
  ["Bună, ajung acasă pe la șapte.", null],
  ["Thank you for watching!", null],
  ["Мама, я попал в аварию, срочно нужны деньги.", null],        // known gap: no pattern yet
];
for (const [text, expected] of cases) {
  const r = analyzeTranscript(text);
  if ((r.category ?? null) !== expected) fail(`«${text}» → ${r.category} (expected ${expected})`);
}

if (maskedSnippet("код 2 3 4 1") !== "код • • • •") fail("maskedSnippet does not mask digits");

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log(`OK — ${json.groups.length} groups match TranscriptAnalyzer.kt, ${cases.length} transcripts as expected`);
