package com.escronet

import android.content.Context
import android.util.Log
import org.json.JSONArray
import org.json.JSONObject

/**
 * Keyword-based scam detection on Whisper transcripts.
 * Runs entirely in the foreground service — no JS, no model, no data upload.
 *
 * Detection is intentionally broad (low false-negative tolerance): a single
 * keyword match is enough to flag HIGH risk. False positives are acceptable
 * because the Guardian service shows a dismissable notification, not a block.
 *
 * The patterns are not in this file: they come from
 * packages/shared/src/analyzer/scam-patterns.json, which the backend analyzer uses too.
 * Gradle copies it into the APK's assets (`copyScamPatterns` in app/build.gradle).
 * Android's ICU regex engine makes `\b` and `\w` Unicode-aware, which the patterns rely
 * on for Cyrillic and Romanian letters. Debug builds also check the shared fixtures at
 * startup (scam-patterns.fixtures.json) and log any mismatch.
 */
object TranscriptAnalyzer {

    const val TAG = "TranscriptAnalyzer"
    private const val PATTERNS_ASSET = "scam-patterns.json"
    private const val FIXTURES_ASSET = "scam-patterns.fixtures.json" // debug builds only

    data class Result(
        val isScam: Boolean,
        val category: String?,
        val score: Float,           // 1.0 on any match, 0.0 otherwise
        val matchedKeyword: String?, // first keyword that triggered, for logging
        /** What may be stored with the alert and shown to guardians: see [excerptAround]. */
        val excerpt: String? = null,
    )

    /** Words kept on each side of the matched phrase in the stored excerpt (same as the backend). */
    const val EXCERPT_WORDS = 6
    private const val EXCERPT_MAX_CHARS = 200
    private val WHITESPACE = Regex("\\s+")
    private val DIGIT = Regex("\\p{Nd}")

    private data class Group(val category: String, val pattern: Regex)

    @Volatile private var groups: List<Group> = emptyList()
    @Volatile private var loaded = false

    /** Version of the loaded scam-patterns.json, or 0 if it did not load. */
    @Volatile var patternsVersion: Int = 0
        private set

    /**
     * Loads the patterns from assets. Idempotent and cheap (a few KB of JSON, a handful
     * of regexes); call it before the first [analyze], e.g. from the service's onCreate.
     */
    @Synchronized
    fun init(context: Context) {
        if (loaded) return
        val app = context.applicationContext
        try {
            val json = JSONObject(readAsset(app, PATTERNS_ASSET))
            groups = parseGroups(json.getJSONArray("groups"))
            patternsVersion = json.optInt("version", 0)
            Log.i(TAG, "Loaded ${groups.size} pattern groups (version $patternsVersion)")
        } catch (e: Exception) {
            // Gradle fails the build when the file is missing, so this means a broken file.
            Log.e(TAG, "Failed to load assets/$PATTERNS_ASSET — scam detection is OFF", e)
        }
        loaded = true
        if (BuildConfig.DEBUG) {
            Thread({ selfTest(app) }, "analyzer-selftest").apply { isDaemon = true }.start()
        }
    }

    fun analyze(transcript: String): Result {
        if (!loaded) Log.e(TAG, "analyze() before init(): no patterns loaded")
        for (group in groups) {
            val match = group.pattern.find(transcript)
            if (match != null) {
                return Result(
                    isScam = true,
                    category = group.category,
                    score = 1.0f,
                    matchedKeyword = match.value.trim(),
                    excerpt = excerptAround(transcript, match.range.first, match.range.last + 1),
                )
            }
        }
        return Result(isScam = false, category = null, score = 0.0f, matchedKeyword = null)
    }

    /**
     * The matched phrase [start, end) with up to [EXCERPT_WORDS] words on each side ("…"
     * where text was cut), digits masked (the user may have read a code aloud), at most
     * [EXCERPT_MAX_CHARS]. Same rule as excerptAround() in packages/shared/src/analyzer/
     * scam-analyzer.ts; the shared fixtures check both.
     */
    fun excerptAround(transcript: String, start: Int, end: Int, words: Int = EXCERPT_WORDS): String {
        val pre = transcript.substring(0, start)
        val post = transcript.substring(end)
        val preWords = if (pre.isBlank()) emptyList() else pre.trim().split(WHITESPACE)
        val postWords = if (post.isBlank()) emptyList() else post.trim().split(WHITESPACE)
        val keptPre = preWords.takeLast(words)
        val keptPost = postWords.take(words)
        var out = transcript.substring(start, end).trim()
        if (keptPre.isNotEmpty()) out = keptPre.joinToString(" ") + (if (pre.lastOrNull()?.isWhitespace() == true) " " else "") + out
        if (keptPost.isNotEmpty()) out = out + (if (post.firstOrNull()?.isWhitespace() == true) " " else "") + keptPost.joinToString(" ")
        if (preWords.size > words) out = "… $out"
        if (postWords.size > words) out = "$out …"
        return out.replace(DIGIT, "•").trim().take(EXCERPT_MAX_CHARS)
    }

    // ── private ───────────────────────────────────────────────────────────────

    /** A group whose pattern doesn't compile is skipped (and logged); the others still work. */
    private fun parseGroups(arr: JSONArray): List<Group> = (0 until arr.length()).mapNotNull { i ->
        val g = arr.getJSONObject(i)
        val category = g.getString("category")
        try {
            Group(category, Regex(g.getString("pattern"), RegexOption.IGNORE_CASE))
        } catch (e: Exception) {
            Log.e(TAG, "Pattern group $i ($category) does not compile — skipped", e)
            null
        }
    }

    private fun readAsset(context: Context, name: String): String =
        context.assets.open(name).bufferedReader(Charsets.UTF_8).use { it.readText() }

    /** Runs the shared fixtures through this engine; mismatches mean ICU and JS disagree. */
    private fun selfTest(context: Context) {
        val fixtures = try {
            JSONObject(readAsset(context, FIXTURES_ASSET))
        } catch (e: Exception) {
            Log.w(TAG, "Self-test skipped: no assets/$FIXTURES_ASSET")
            return
        }
        val cases = fixtures.getJSONArray("cases")
        var failures = 0
        for (i in 0 until cases.length()) {
            val c = cases.getJSONObject(i)
            val text = c.getString("text")
            val expected = if (c.isNull("category")) null else c.getString("category")
            val actual = analyze(text).category
            if (actual != expected) {
                failures++
                Log.e(TAG, "Self-test FAIL: «$text» → $actual (expected $expected)")
            }
        }
        val excerpts = fixtures.optJSONArray("excerpts") ?: JSONArray()
        for (i in 0 until excerpts.length()) {
            val c = excerpts.getJSONObject(i)
            val text = c.getString("text")
            val actual = analyze(text).excerpt
            if (actual != c.getString("excerpt")) {
                failures++
                Log.e(TAG, "Self-test FAIL: excerpt of «$text» → «$actual» (expected «${c.getString("excerpt")}»)")
            }
        }
        val total = cases.length() + excerpts.length()
        if (failures == 0) Log.i(TAG, "Self-test OK: ${cases.length()} transcripts and ${excerpts.length()} excerpts as expected")
        else Log.e(TAG, "Self-test: $failures of $total failed")
    }
}
