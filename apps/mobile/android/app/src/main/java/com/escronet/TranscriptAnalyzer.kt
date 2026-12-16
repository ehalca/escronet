package com.escronet

/**
 * Keyword-based scam detection on Whisper transcripts.
 * Runs entirely in the foreground service — no JS, no model, no data upload.
 *
 * Detection is intentionally broad (low false-negative tolerance): a single
 * keyword match is enough to flag HIGH risk. False positives are acceptable
 * because the Guardian service shows a dismissable notification, not a block.
 */
object TranscriptAnalyzer {

    data class Result(
        val isScam: Boolean,
        val category: String?,
        val score: Float,           // 1.0 on any match, 0.0 otherwise
        val matchedKeyword: String? // first keyword that triggered, for logging
    )

    private data class Group(val category: String, val pattern: Regex)

    private val groups: List<Group> = listOf(

        // The user reads a code out loud: a "code" word in any inflection (EN/RO/RU), or
        // "подтвержд…"/"confirmation", followed closely by >= 4 spoken digits.
        // Catches real Whisper output the fixed phrases below miss, e.g.
        // "Да, пришло кода 1, 2, 3, 4." and "Болкот подтверждение 1,2,3,4."
        Group(
            category = "SMS_CODE_REQUEST",
            pattern = Regex(
                """(?i)\b((?:codes?|cod\w*|код\w*|подтвержд\w*|confirmation|verification|verificare|confirmare)""" +
                """[\s,.:\-–]{1,4}(?:(?:is|este|это|—)[\s,.:\-–]{1,3})?(?:\d[\s,.\-–]{0,3}){4,})"""
            )
        ),

        // Caller socially engineers the victim into reading out an OTP / SMS code
        Group(
            category = "SMS_CODE_REQUEST",
            pattern = Regex(
                """(?i)\b(""" +
                // English
                """otp|one[- ]?time[- ]?(password|passcode|code)|passcode|""" +
                """verification[- ]?code|access[- ]?code|security[- ]?code|""" +
                """login[- ]?code|auth(?:entication)?[- ]?code|""" +
                """give\s+(?:me|us)\s+(?:the\s+)?code|""" +
                """send\s+(?:me\s+)?(?:the\s+)?code|""" +
                """tell\s+(?:me\s+)?(?:the\s+)?code|""" +
                """read\s+(?:me\s+)?(?:the\s+)?code|""" +
                // Romanian
                """codul\s+de\s+verificare|cod\s+de\s+acces|""" +
                """spune(?:ți)?\s+(?:mi\s+)?codul|""" +
                """trimite(?:ți)?\s+codul|""" +
                // Russian (Cyrillic — no \b, ASCII boundary doesn't apply)
                """дайте?\s+код|скажите?\s+код|сообщите?\s+код|""" +
                """назовите?\s+код|ваш\s+код|одноразов\w+\s+код|""" +
                """пин[- ]?код|код[- ]?подтвержден\w*""" +
                """)\b""",
                setOf(RegexOption.IGNORE_CASE)
            )
        ),

        // Caller asks for password, PIN, or login credentials
        Group(
            category = "CREDENTIAL_REQUEST",
            pattern = Regex(
                """(?i)\b(""" +
                """password|parola|parolă|""" +
                """pin\b|login\s+credentials|""" +
                """parola\s+contului|данные[- ]?входа|""" +
                """учетные[- ]?данные|пароль""" +
                """)\b""",
                setOf(RegexOption.IGNORE_CASE)
            )
        ),

        // Caller impersonates a bank or asks for card / account / transfer details
        Group(
            category = "BANK_IMPERSONATION",
            pattern = Regex(
                """(?i)\b(""" +
                """card\s+number|numărul\s+(?:de\s+)?card|numărul\s+cardului|""" +
                """cvv|cvc|expiry\s+date|data\s+expirăr\w*|""" +
                """cont(?:ul)?\s+bancar|bank\s+account|iban|""" +
                """wire\s+transfer|virament\s+bancar|""" +
                """trimite(?:ți)?\s+bani|send\s+(?:the\s+)?money|""" +
                """номер\s+карт\w*|реквизит\w*|переведите|""" +
                """отправьте\s+деньги""" +
                """)\b""",
                setOf(RegexOption.IGNORE_CASE)
            )
        ),

        // Caller asks for remote device access
        Group(
            category = "TECH_SUPPORT",
            pattern = Regex(
                """(?i)\b(""" +
                """remote\s+access|teamviewer|anydesk|screen\s+shar(?:e|ing)|""" +
                """allow\s+(?:us|me)\s+(?:to\s+)?access|""" +
                """acces\s+de\s+la\s+distanță|acces\s+remote|""" +
                """удаленный\s+доступ|предоставьте\s+доступ|""" +
                """установите\s+программ\w*""" +
                """)\b""",
                setOf(RegexOption.IGNORE_CASE)
            )
        ),

        // Caller claims the victim has won a prize or lottery
        Group(
            category = "FAKE_TICKET",
            pattern = Regex(
                """(?i)\b(""" +
                """you(?:'ve)?\s+won|lottery\s+winner|""" +
                """claim\s+(?:your\s+)?(?:prize|reward)|""" +
                """câștigat\s+(?:un\s+)?premiu|ridicați\s+premiul|""" +
                """выиграли?\s+(?:приз|лотерею)|получите?\s+(?:свой\s+)?приз""" +
                """)\b""",
                setOf(RegexOption.IGNORE_CASE)
            )
        ),

        // Caller impersonates a courier to extract personal or payment info
        Group(
            category = "FAKE_DELIVERY",
            pattern = Regex(
                """(?i)\b(""" +
                """package\s+(?:is\s+)?hold|confirm\s+(?:your\s+)?(?:address|delivery)|""" +
                """taxă\s+vamală|dosar\s+vamal|confirm(?:ați)?\s+adresa|""" +
                """задержан\w*\s+посылк\w*|таможн\w*\s+сбор|подтвердите?\s+адрес""" +
                """)\b""",
                setOf(RegexOption.IGNORE_CASE)
            )
        ),
    )

    fun analyze(transcript: String): Result {
        for (group in groups) {
            val match = group.pattern.find(transcript)
            if (match != null) {
                return Result(
                    isScam = true,
                    category = group.category,
                    score = 1.0f,
                    matchedKeyword = match.value.trim()
                )
            }
        }
        return Result(isScam = false, category = null, score = 0.0f, matchedKeyword = null)
    }
}
