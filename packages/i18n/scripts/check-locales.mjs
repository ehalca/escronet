// Checks that en, ro and ru have the same keys and the same {{placeholders}}.
// Plural forms are compared by their base key: en needs _one/_other, ro also
// _few, ru also _few/_many (CLDR rules used by i18next).
//   node packages/i18n/scripts/check-locales.mjs
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

const dir = join(dirname(fileURLToPath(import.meta.url)), "../src/locales");
const LOCALES = { en: ["one", "other"], ro: ["one", "few", "other"], ru: ["one", "few", "many", "other"] };
const PLURAL = /_(zero|one|two|few|many|other)$/;

const flatten = (obj, prefix = "", out = new Map()) => {
  for (const [k, v] of Object.entries(obj)) {
    const key = prefix ? `${prefix}.${k}` : k;
    if (v && typeof v === "object" && !Array.isArray(v)) flatten(v, key, out);
    else out.set(key, String(v));
  }
  return out;
};
const vars = (s) => [...s.matchAll(/\{\{\s*([\w.]+)[^}]*\}\}/g)].map((m) => m[1]).sort().join(",");

/** base key → { forms: Set, vars: Set of placeholder lists } */
const summarise = (flat) => {
  const out = new Map();
  for (const [key, value] of flat) {
    const m = key.match(PLURAL);
    const base = m ? key.slice(0, -m[0].length) : key;
    const entry = out.get(base) ?? { forms: new Set(), vars: new Set() };
    if (m) entry.forms.add(m[1]);
    entry.vars.add(vars(value));
    out.set(base, entry);
  }
  return out;
};

const data = Object.fromEntries(
  Object.keys(LOCALES).map((l) => [l, summarise(flatten(JSON.parse(readFileSync(join(dir, `${l}.json`), "utf8"))))]),
);

const errors = [];
const allKeys = new Set(Object.values(data).flatMap((m) => [...m.keys()]));
for (const key of [...allKeys].sort()) {
  const plural = Object.values(data).some((m) => m.get(key)?.forms.size);
  for (const [locale, forms] of Object.entries(LOCALES)) {
    const entry = data[locale].get(key);
    if (!entry) { errors.push(`${locale}: missing "${key}"`); continue; }
    if (plural) {
      const missing = forms.filter((f) => !entry.forms.has(f));
      if (missing.length) errors.push(`${locale}: "${key}" lacks plural form(s) ${missing.map((f) => "_" + f).join(", ")}`);
    }
    // Placeholders must match en, except {{count}}, which a plural form may leave out.
    const strip = (set) => new Set([...set].map((v) => v.split(",").filter((x) => x && x !== "count").join(",")));
    const en = data.en.get(key);
    if (locale !== "en" && en) {
      const a = [...strip(en.vars)].sort().join("|");
      const b = [...strip(entry.vars)].sort().join("|");
      if (a !== b) errors.push(`${locale}: "${key}" placeholders {${b}} differ from en {${a}}`);
    }
  }
}

if (errors.length) {
  console.error(errors.join("\n"));
  console.error(`\n${errors.length} locale problem(s)`);
  process.exit(1);
}
console.log(`OK — ${allKeys.size} keys match across ${Object.keys(LOCALES).join(", ")}`);
