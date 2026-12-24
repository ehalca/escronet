# Analyzer

The Analyzer is the second layer of the Call Processor (2.1.1.2). It receives handoff from the Background service when the initial risk level is LOW, LOWER, MEDIUM, or HIGH, and progressively evaluates the call's audio content to refine the risk level.

This document is the target design. For how it's implemented on Android today, including recording, Whisper, and the keyword analyzer, see [android.md](android.md#audio-analysis-pipeline).

## Current implementation (Android)

| Spec | Implemented as |
|---|---|
| Runs in | `CallDetectionForegroundService` (Kotlin). No JS involvement, so it works while the app is backgrounded |
| `CALL_TRIGGER_LIMIT_SECONDS` | `GUARDIAN_THRESHOLD_SECONDS = 30` |
| `PARAMETRIZED_CHUNK_LENGTH` | `CHUNK_DURATION_SECONDS = 15` |
| Audio captured | **User's side only.** Android doesn't expose the caller's audio to third-party apps |
| Transcribe | whisper.cpp `ggml-tiny` (multilingual) via JNI, language `auto` |
| Classify | `TranscriptAnalyzer`: keyword/regex match (EN/RO/RU), not an ML model. Any match gives `riskLevel = high`, `score = 1.0` |
| Emit | `risk_escalated` event to JS only on a match. Non-matching chunks emit nothing |
| Stop | After the first HIGH match (once per call) or when the call ends. The SMS monitor keeps running so OTP can still escalate to HIGHEST |
| Language detection / `LANG_UNSUPPORTED` | Not reported |

The ONNX transcript classifier described in earlier versions of this doc is not implemented. The JS `ClassifierModule` / `DetectionPipeline` was removed.

---

## Input

The Analyzer is started by the Background service with:

| Field | Description |
|---|---|
| `callerHash` | SHA-256 of normalised E.164 caller number |
| `initialRiskLevel` | Risk level assigned by the Background service at RINGING |
| `callStartedAt` | Timestamp of ANSWERED event |

---

## Processing loop

The Analyzer runs two concurrent listeners for the duration of the active call: the **audio chunk loop** and the **SMS/message monitor**. Either can independently trigger a HIGH escalation.

```
ANSWERED
  └─ wait CALL_TRIGGER_LIMIT_SECONDS
       ├─ [Audio loop]
       │    loop:
       │      1. Capture PARAMETRIZED_CHUNK_LENGTH of audio
       │      2. Detect language
       │      3. Transcribe audio → text
       │      4. Classify transcript → { category, score, riskLevel }
       │      5. Emit result to Guardian service
       │      6. If riskLevel == HIGH or call ENDED → stop
       │         Else → continue loop
       │
       └─ [SMS/message monitor — runs in parallel]
              On each incoming message while call is active:
                1. Extract message body
                2. Run OTP/code detection (see below)
                3. If code detected → emit riskLevel=HIGH, category=SMS_CODE_REQUEST
                                    → stop both loops
                   Else → continue monitoring
```

**Parameters:**

| Parameter | Description |
|---|---|
| `CALL_TRIGGER_LIMIT_SECONDS` | Seconds after answer before first chunk is captured. Configurable. Default TBD. |
| `PARAMETRIZED_CHUNK_LENGTH` | Duration in seconds of each audio chunk fed to the classifier. Configurable. Default TBD. |

The risk level produced by the Analyzer can only increase. Once HIGH is emitted by either loop, both loops stop — the Background service and Guardian service take over.

---

## SMS/message monitor

While the audio loop is running, the Analyzer simultaneously monitors all incoming SMS and messaging notifications for code-extraction patterns. This covers the common scam vector where the caller keeps the victim on the phone while an SMS code arrives and then socially engineers them into reading it out.

### Detection signals

A message is flagged if it matches one or more of the following:

| Signal | Description |
|---|---|
| **Numeric OTP pattern** | Message body contains a standalone digit sequence of 4–8 digits (e.g. `123456`, `4729`, `83920174`) not embedded in a longer number |
| **OTP keyword** | Message contains keywords: `OTP`, `one-time`, `one time`, `verification code`, `cod de verificare`, `код подтверждения`, `authentication code`, `security code`, `access code`, `login code`, `sign-in code` |
| **Sender pattern** | Message sender is a short-code or alphanumeric sender ID (e.g. `BANK`, `AUTH`, `VERIFY`, 5-6 digit short codes) — raises suspicion weight, not a standalone trigger |
| **Code-request phrasing** | Message body contains phrases like `your code is`, `codul tău este`, `ваш код`, `do not share`, `nu distribuiți`, `не передавайте` |

A match on any **numeric OTP pattern** or **OTP keyword** signal alone is sufficient to trigger HIGH. Sender pattern alone is not.

### Output on detection

When a code is detected the monitor emits to the Guardian service immediately, bypassing the audio chunk loop:

| Field | Value |
|---|---|
| `riskLevel` | `HIGH` |
| `category` | `SMS_CODE_REQUEST` |
| `score` | `1.0` |
| `language` | `null` (message language not classified) |
| `transcriptSnippet` | `null` |
| `chunkIndex` | `-1` (sentinel — indicates SMS trigger, not audio chunk) |

### Open questions (SMS monitor)

| Question | Notes |
|---|---|
| Detection techniques beyond OTP (TBD) | Additional patterns to be defined as new scam vectors are observed |
| Minimum digit run length | 4 chosen as floor; needs tuning against false positives (e.g. dates, prices) |
| Multi-message threshold | Single matching message sufficient, or require N within a time window? |
| Access model | Requires notification listener permission on Android; define fallback if denied |

---

## Language support

The Analyzer detects language automatically before transcription. Supported languages:

| Language | Code |
|---|---|
| Romanian | `ro` |
| Russian | `ru` |
| English | `en` |

If the detected language is outside the supported set, the Analyzer continues with best-effort transcription and flags the result as `LANG_UNSUPPORTED`. This does not stop the loop.

Additional languages are added here as support is confirmed.

---

## Scam categories

The classifier identifies known scam patterns in the transcript. Categories are non-exhaustive — this list grows as new patterns are confirmed. The *Implemented* column shows which categories `TranscriptAnalyzer` detects today.

| Category | Description | Implemented |
|---|---|---|
| `FAKE_DELIVERY` | Caller impersonates a courier or delivery service to extract personal or payment details | ✅ |
| `FAKE_CREDIT` | A loan "taken in your name", or pressure to take a "counter-loan" to cancel it | ✅ |
| `FAKE_TICKET` | Caller claims the USER has won a prize, lottery, or voucher requiring action to claim | ✅ |
| `SMS_CODE_REQUEST` | Caller socially engineers the USER into reading out an OTP or SMS verification code | ✅ |
| `CREDENTIAL_REQUEST` | Caller asks for a password, PIN, or login credentials | ✅ |
| `BANK_IMPERSONATION` | Caller asks for card number, CVV, IBAN, a money transfer, a "safe"/"reserve" account, cash for a courier, or names the bank's security service | ✅ |
| `AUTHORITY_IMPERSONATION` | Police, SIS, BNM or cyber-crime centre scripts: "secret of the investigation", "help us catch", property to be seized, terrorism financing, "don't tell the bank teller" | ✅ |
| `TELECOM_IMPERSONATION` | Mobile operator scripts: SIM blocked or expiring, eSIM transfer, contract update, operator name followed by a code or app request | ✅ |
| `INVESTMENT_SCAM` | Guaranteed income, income per day, trading platform, personal analyst or broker, withdrawal fee, gas/oil/crypto investment, trading bot | ✅ |
| `FAMILY_EMERGENCY` | Relative in trouble: accident, hit a pedestrian, settle it peacefully, pay for treatment before a case is opened (ru/ro) | ✅ |
| `MONEY_TRANSFER` | The victim's side of a money demand: not that much at home, only on the card, withdraw all savings, how much to transfer, which card to send to (ru/ro). Also the classifier's `money_transfer` label | ✅ |
| `TECH_SUPPORT` | Remote access (AnyDesk, TeamViewer, RustDesk), screen sharing, accessibility permissions, apps from a link, turning off Play Protect | ✅ |
| `UNKNOWN_SCAM` | Classifier indicates scam with high confidence but no specific category matched | — (needs an ML classifier) |

A call may trigger multiple categories across chunks. All matched categories are included in the output. *(Current implementation: first matching category per chunk only.)*

---

## Output — Guardian service emission

After each chunk evaluation the Analyzer emits to the **Guardian service**:

| Field | Description |
|---|---|
| `riskLevel` | Updated risk level for this chunk: `LOWER` / `LOW` / `MEDIUM` / `HIGH` |
| `category` | Matched scam category, or `null` if none |
| `score` | Classifier confidence score (0.0 – 1.0) |
| `language` | Detected language code, or `LANG_UNSUPPORTED` |
| `transcriptSnippet` | The matched phrase ± 6 words, digits masked, ≤ 200 chars (`excerptAround()` in `scam-analyzer.ts` / `TranscriptAnalyzer.kt`); uploaded with the alert |
| `chunkIndex` | Sequence number of this chunk within the call. `-1` indicates an SMS monitor trigger (not an audio chunk) |

The Guardian service acts on `riskLevel` changes. See [mobile.md](mobile.md) and the Guardian service contract for how each level is handled.

---

## Stop conditions

The Analyzer stops **both** the audio loop and the SMS monitor on any of the following:

- `riskLevel == HIGH` emitted by the audio loop — Guardian service takes over full escalation.
- `riskLevel == HIGH` emitted by the SMS monitor — same escalation path, category forced to `SMS_CODE_REQUEST`.
- `ENDED` event received from the Background service.
- USER explicitly dismisses the analysis (via Guardian service notification action).

---

## Open questions

| Question | Notes |
|---|---|
| `CALL_TRIGGER_LIMIT_SECONDS` default | Suggested range: 20–60s. Tune after data collection. |
| `PARAMETRIZED_CHUNK_LENGTH` default | Shorter = lower latency, higher compute cost. Suggested starting point: 10–15s. |
| Rolling average vs. single-chunk threshold | Single HIGH chunk sufficient, or require N consecutive chunks above threshold? |
| Multi-category handling | If multiple categories fire, does the highest-risk one govern escalation? |
| `LANG_UNSUPPORTED` escalation policy | Should an unrecognised language raise or lower confidence? |
