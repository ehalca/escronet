// Checks the shared scam patterns with the JS analyzer: every case in
// scam-patterns.fixtures.json gets the expected verdict (including Whisper mishearings
// from test calls), and snippets are masked. The Android app runs the same fixtures
// against its ICU regex engine in debug builds (logcat tag TranscriptAnalyzer).
// Run after `tsc` in packages/shared:
//   node packages/shared/scripts/check-scam-patterns.mjs
import { readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
const require = createRequire(import.meta.url);
const { analyzeTranscript, maskedSnippet } = require(join(here, "../dist/index.js"));
const readJson = (name) => JSON.parse(readFileSync(join(here, "../src/analyzer", name), "utf8"));
const patterns = readJson("scam-patterns.json");
const { cases, excerpts } = readJson("scam-patterns.fixtures.json");

let failures = 0;
const fail = (msg) => { failures++; console.error("FAIL " + msg); };

// The Kotlin side must not drift back to its own copy of the patterns.
const kt = readFileSync(
  join(here, "../../../apps/mobile/android/app/src/main/java/com/escronet/TranscriptAnalyzer.kt"),
  "utf8",
);
if (/Regex\(\s*"""/.test(kt)) fail("TranscriptAnalyzer.kt has inline patterns again; they belong in scam-patterns.json");

for (const { text, category } of cases) {
  const r = analyzeTranscript(text);
  if ((r.category ?? null) !== category) fail(`«${text}» → ${r.category} (expected ${category})`);
}

for (const { text, excerpt } of excerpts) {
  const r = analyzeTranscript(text);
  if (r.excerpt !== excerpt) fail(`excerpt of «${text}» → «${r.excerpt}» (expected «${excerpt}»)`);
}

if (maskedSnippet("код 2 3 4 1") !== "код • • • •") fail("maskedSnippet does not mask digits");

if (failures) { console.error(`${failures} failure(s)`); process.exit(1); }
console.log(`OK — ${patterns.groups.length} groups (version ${patterns.version}), ${cases.length} transcripts and ${excerpts.length} excerpts as expected`);
