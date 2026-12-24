import patternsFile from "./scam-patterns.json";

/**
 * Keyword/regex scam detector — the TypeScript twin of the Android TranscriptAnalyzer.
 *
 * Patterns live in scam-patterns.json in ICU (Android) regex syntax. Two differences
 * from JavaScript are bridged here:
 * - `(?i)` inline flags are not supported → stripped, the `i` flag is used instead.
 * - JS `\b` and `\w` are ASCII-only even with the `u` flag (Android's ICU engine is
 *   Unicode-aware), so `\bпароль\b` would never match. Both are rewritten to
 *   Unicode-aware equivalents.
 */

export type ScamAnalysis =
  | {
      isScam: true;
      category: string;
      score: number;
      matched: string;
      /** What may be stored and shown: the match ± EXCERPT_WORDS words, digits masked. */
      excerpt: string;
    }
  | { isScam: false; category: null; score: 0; matched: null; excerpt: null };

/** Words kept on each side of the matched phrase in the stored excerpt. */
export const EXCERPT_WORDS = 6;
const EXCERPT_MAX_CHARS = 200;

type PatternGroup = { category: string; pattern: string };

const WORD = String.raw`[\p{L}\p{N}_]`;
const BOUNDARY = `(?:(?<=${WORD})(?!${WORD})|(?<!${WORD})(?=${WORD}))`;

/** Converts one ICU pattern to an equivalent JS RegExp (exported for the parity check). */
export function compileIcuPattern(pattern: string): RegExp {
  let src = pattern.replace(/\(\?i\)/g, "");
  // Only unescaped \b / \w (an even number of backslashes before them is literal text).
  src = src.replace(/(?<!\\)((?:\\\\)*)\\b/g, `$1${BOUNDARY}`);
  src = src.replace(/(?<!\\)((?:\\\\)*)\\w/g, `$1${WORD}`);
  return new RegExp(src, "iu");
}

// Compiled on first use, not at import: the mobile bundle imports this package too and
// must not pay for (or depend on engine support of) these regexes unless it analyzes.
let groups: ReadonlyArray<{ category: string; regex: RegExp }> | null = null;
function compiledGroups() {
  groups ??= (patternsFile.groups as PatternGroup[]).map((g) => ({
    category: g.category,
    regex: compileIcuPattern(g.pattern),
  }));
  return groups;
}

export const SCAM_PATTERNS_VERSION: number = patternsFile.version;

export function analyzeTranscript(transcript: string): ScamAnalysis {
  for (const { category, regex } of compiledGroups()) {
    const m = regex.exec(transcript);
    if (m) {
      return {
        isScam: true,
        category,
        score: 1,
        matched: m[0].trim(),
        excerpt: excerptAround(transcript, m.index, m.index + m[0].length),
      };
    }
  }
  return { isScam: false, category: null, score: 0, matched: null, excerpt: null };
}

/**
 * The matched phrase [start, end) with up to EXCERPT_WORDS words on each side ("…" where
 * text was cut), digits masked, at most EXCERPT_MAX_CHARS. Kept short on purpose: it is
 * stored with the alert and may be shown to guardians, and it can contain the caller's
 * words. TranscriptAnalyzer.kt implements the same rule; the shared fixtures check both.
 */
export function excerptAround(transcript: string, start: number, end: number, words = EXCERPT_WORDS): string {
  const pre = transcript.slice(0, start);
  const post = transcript.slice(end);
  const preWords = pre.trim() === "" ? [] : pre.trim().split(/\s+/);
  const postWords = post.trim() === "" ? [] : post.trim().split(/\s+/);
  const keptPre = preWords.slice(-words);
  const keptPost = postWords.slice(0, words);
  let out = transcript.slice(start, end).trim();
  if (keptPre.length) out = keptPre.join(" ") + (/\s$/.test(pre) ? " " : "") + out;
  if (keptPost.length) out = out + (/^\s/.test(post) ? " " : "") + keptPost.join(" ");
  if (preWords.length > words) out = "… " + out;
  if (postWords.length > words) out = out + " …";
  return maskedSnippet(out, EXCERPT_MAX_CHARS);
}

/**
 * Snippet safe to store and show to guardians: trimmed, ≤ max chars, digits masked.
 * The user may have read a one-time code aloud — it must not end up in the database
 * or in a guardian's notification.
 */
export function maskedSnippet(transcript: string, max = 200): string {
  return transcript.replace(/\p{Nd}/gu, "•").trim().slice(0, max);
}
