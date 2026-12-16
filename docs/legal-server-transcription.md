# Cloud transcription: legal and app-store blockers (research notes)

> **NOT LEGAL ADVICE. These are research notes for counsel.**
> They were compiled on 2026-12-15 from public sources, many of them secondary. Every claim has a link. Anything marked **UNVERIFIED** could not be confirmed against a primary source and must be checked by a qualified lawyer in each jurisdiction (MD, RO and RU) before anyone relies on it.

Related design doc: [server-transcription.md](server-transcription.md)

> **Decisions since these notes (2026-12-16):** the app will **not be published in Russia**; Russian is only a UI language for Moldovan users, so §5.4 and §9.1 need no product change. **The server is in the Republic of Moldova** (§5.3: GDPR still applies to Romanian users; an EU representative is likely needed if the controller is Moldovan). **Controller: Eugen Halca, as a private individual.** Implemented from §9: separate guardian-excerpt consent (9b), shorter masked excerpt (7), corrected copy (17), privacy page and terms (16, apart from the controller name and server country).

---

## 1. Summary

The opt-in "Cloud transcription" feature can probably launch for **Romania (EU)** and **Moldova**, on four conditions:

- consent that is explicit, separate and versioned;
- a documented DPIA;
- a controller identity that is properly set up (ideally a legal entity, not a private individual), with an EU or Moldovan representative where the other jurisdiction requires one;
- a hardened server that is not shared with unrelated services.

Both jurisdictions now run a GDPR-style regime. Moldova's **Law no. 195/2024** has applied since **23 August 2026**. Moldova is **not** covered by an EU adequacy decision.

The criminal-law risk of recording one's own side of a call looks low in Romania: Criminal Code art. 226(4) exempts a participant with a legitimate interest. It is **UNVERIFIED** for Moldova.

**Russia is a hard blocker as designed.** Federal Law 152-FZ art. 18(5) requires Russian citizens' personal data to be first recorded and stored in databases located in Russia. The user's consent is **not** one of the listed exceptions. Uploading Russian users' audio straight to a server in Moldova or Romania conflicts with that rule, and so, arguably, does the *existing* backend (accounts, guardian alerts, snippets). The realistic sanction is fines plus blocking in Russia.

**The biggest practical risk is Google Play, not data protection law:**

- The Malware/Spyware policy names "recording audio or recording calls made to the phone" as a spyware example.
- The Stalkerware policy covers transmitting a user's data to "another individual" for monitoring. The guardian feature does this, and the policy's carve-out covers only parents monitoring children and employers monitoring employees, not adult children protecting elderly parents.
- The `RECEIVE_SMS` permission is restricted, and the use the app makes of it (OTP detection) is not on Google's exception list.

These Play risks exist **today**, regardless of the cloud feature. The cloud feature makes them worse, because audio now leaves the device.

---

## 2. Risk table

Risk ratings are the researcher's judgement, not legal conclusions.

| # | Blocker | RO (EU) | MD | RU | Must be done before launch |
|---|---|---|---|---|---|
| 1a | Lawful basis (user's own data) | Low | Low | Med | Explicit, separate, versioned opt-in consent (GDPR Art. 6(1)(a) / Art. 7; Law 195/2024 equivalent; 152-FZ art. 9 written-form rules for RU). Withdrawal must be as easy as opt-in |
| 1b | Lawful basis (caller = non-consenting third party) | Med | Med | Med–High | Documented legitimate-interest assessment (fraud prevention, GDPR Recital 47). Transparency via the privacy policy. Strict minimisation (no storage, snippet only on match) |
| 1c | Special-category / Art. 9 data | Low–Med | Low–Med | Low–Med | Do **not** do speaker identification or voiceprints. Treat incidental sensitive content as possible Art. 9 data and cover it with *explicit* consent from the user (Art. 9(2)(a)). Never store full transcripts |
| 1d | DPIA (GDPR Art. 35) | **High** (required in practice) | **High** (Law 195/2024 has a DPIA duty) | n/a (no DPIA concept; a RU "threat model" applies) | Written DPIA before launch. Consider prior consultation if residual risk stays high |
| 1e | ePrivacy confidentiality of communications | Med | n/a (MD has its own electronic-communications law, UNVERIFIED) | n/a | Get counsel's view on Art. 5(1) of Directive 2002/58 and RO Law 506/2004 |
| 1f | Guardian snippets (third-party disclosure) | Med | Med | Med | Separate consent for guardian sharing. Show the user what was sent. Fix the existing "no transcript" copy now |
| 2 | Call-recording criminal law | Low–Med | Med (UNVERIFIED) | Med | Local counsel opinion in each market. Keep recording strictly on the user's own mic. No covert operation (persistent notification) |
| 3a | Controller set-up, Art. 30/32, home server | **High** | **High** | **High** | Legal-entity controller, records of processing, security baseline, breach plan. Move to a hosted VPS or dedicated hardware, not shared with Immich |
| 3b | MD↔EU transfers and representatives | Med | Med | — | Choose the server country. Appoint an EU representative (Art. 27) if the controller is in MD, or a Moldovan representative (Law 195/2024) if it is in RO |
| 3c | **RU data localisation (152-FZ art. 18(5))** | — | — | **Blocker** | **Geo-restrict the feature for RU users**, or run a primary DB and worker inside Russia. Get counsel to assess the existing backend too |
| 3d | RU cross-border notification (art. 12) | — | — | High | File the Roskomnadzor notification before any transfer, if RU processing continues at all |
| 4a | Play: Spyware / Stalkerware (guardians) | **High** (all markets) | | | Pre-launch policy review. Consider an appeal-ready justification. Possibly restructure guardian alerts (see §7) |
| 4b | Play: `RECEIVE_SMS` | **High** (all markets) | | | OTP detection is not an allowed use. Plan to drop `RECEIVE_SMS` or move to an allowed API (SMS User Consent API does not fit, because it needs the user's tap). Declaration form needed if kept |
| 4c | Play: Data safety + prominent disclosure | Med (all markets) | | | Declare Audio → Voice or sound recordings (collected, optional) and say how it is handled; an in-app prominent disclosure immediately before consent |

---

## 3. Blocker 1: Lawful basis, special categories, DPIA, ePrivacy, guardians

### 3.1 Which law applies

- **Romania / EU: GDPR**, [Regulation (EU) 2016/679](https://eur-lex.europa.eu/eli/reg/2016/679/oj). It applies to an EU-established controller (Art. 3(1)). It also applies to a non-EU controller offering services to people in the EU, "irrespective of whether a payment of the data subject is required" (Art. 3(2)(a)).
- **Moldova:** **Law no. 195/2024 on personal data protection**, adopted 25 July 2024 and published 23 August 2024 in Monitorul Oficial no. 367-369 art. 574. It **entered into force on 23 August 2026**, after a 24-month transition, and replaced Law no. 133/2011.
  - Sources: [Moldpres](https://moldpres.md/eng/society/new-rules-on-personal-data-protection-enter-into-force-in-moldova-as-of-august-23), [DLA Piper Moldova](https://www.dlapiperdataprotection.com/?c=MD&t=law), [Clym summary](https://www.clym.io/regulations/law-no-195-2024-republic-of-moldova), [NCPDP explainer PDF](https://datepersonale.md/wp-content/uploads/2026/03/Legea-nr.1952024.pdf).
  - Secondary sources describe it as GDPR-aligned, with some national deviations ([DataGuidance](https://dataguidance.com/jurisdictions/moldova)). Per DLA Piper, it has:
    - a DPIA duty, with an NCPDP list;
    - prior consultation for high residual risk;
    - 72-hour breach notification;
    - a representative requirement for non-Moldovan controllers that offer services to, or monitor, people in Moldova;
    - fines up to MDL 2,000,000 or 2 % of worldwide turnover, phased in at 10 % → 40 % → 100 % of the calculated fine over 2026–2028 ([Clym](https://www.clym.io/regulations/law-no-195-2024-republic-of-moldova)).
  - **UNVERIFIED:** the exact article numbers for the DPIA, representative and transfer rules. The official text on legis.md could not be machine-read. Counsel should cite from the official text.
- **Russia: 152-FZ "On Personal Data"**, as amended on 26.07.2026 ([zakonrf.info, art. 18](https://zakonrf.info/zakon-o-personalnyh-dannyh/18/)). See §4.3 and §5.4.

### 3.2 Is explicit consent the right legal basis?

**For the user's own data (their voice, their side of the conversation): yes, consent is the natural basis.**

- The EDPB's voice-assistant guidelines conclude that where accessing audio on the device engages ePrivacy Art. 5(3), "consent under Article 6 GDPR will generally be the most adequate legal basis", and that "Article 6 GDPR cannot be relied upon by controllers in order to lower the additional protection provided by Article 5(3)". Source: [EDPB Guidelines 02/2021 on virtual voice assistants, v2.0, adopted 7 July 2021](https://www.edpb.europa.eu/our-work-tools/our-documents/guidelines/guidelines-022021-virtual-voice-assistants_en), paras. 27–29 ([PDF](https://www.edpb.europa.eu/system/files/documents/2021-07/edpb_guidelines_202102_on_vva_v2.0_adopted_en.pdf)).
- Consent must be freely given, specific, informed, unambiguous and as easy to withdraw as to give (GDPR Art. 4(11), Art. 7; [EDPB Guidelines 05/2020 on consent](https://www.edpb.europa.eu/our-work-tools/our-documents/guidelines/guidelines-052020-consent-under-regulation-2016679_en)). The design already provides:
  - a separate screen;
  - versioning;
  - server-side verification;
  - immediate withdrawal that deletes queued audio.

  Points to tighten:
  - **Freely given:** the Low-tier popup must not imply that protection stops if the user says no. The design already falls back to on-device processing, so say so explicitly.
  - **Vulnerable users:** many users are elderly. They may have been set up by a guardian, who may have tapped "Agree" for them. Consent must come from the data subject. Consider a confirmation step that the person being protected reads, and a plain-language version of the text.
  - **Specific:** keep cloud-transcription consent separate from consent to guardian sharing (§3.6).

**For the caller's voice (third party): consent is impossible, so another basis is needed.**

- The most plausible basis is **legitimate interests (Art. 6(1)(f))**. GDPR Recital 47 says "the processing of personal data strictly necessary for the purposes of preventing fraud also constitutes a legitimate interest of the data controller concerned" ([GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj)).
- A written legitimate-interest assessment (LIA) is needed. Factors in the app's favour:
  - only the user's microphone is captured;
  - audio is deleted within seconds;
  - no full transcript is stored;
  - snippets are kept only on a scam match.
- Industry precedent: Hiya's privacy policy relies on legitimate interests for non-users on a call ("we have carried out appropriate legitimate interest assessments") ([Hiya App Data Protection and Privacy Policy](https://www.hiya.com/legal/app-data-protection-and-privacy-policy)).
- The EDPB notes that accidental or non-registered speakers' data should only be processed to execute the requested function, and otherwise deleted (VVA Guidelines, paras. 29–30). This supports the "transcribe → analyse → discard" design.

### 3.3 Is voice audio or communication content special-category data?

- **Voice as biometric data:** GDPR Art. 4(14) and Art. 9(1) cover biometric data only "for the purpose of uniquely identifying a natural person". The EDPB states that "voice data is inherently biometric personal data", but that Art. 9 applies "when such data is processed for the purpose of uniquely identifying a natural person". It also notes that, by analogy with Recital 51 on photographs, voice is biometric data only when processed through specific technical means for identification (VVA Guidelines, para. 31 and fn. 31, and §3.4.3 para. 81).
  - **Escronet does no speaker identification**, so voice as such is not Art. 9 data.
  - **Recommendation:** commit in the design and the DPIA to never adding speaker identification, voiceprints or diarisation that identifies people.
- **Content:** a conversation can reveal health, religion, political opinions and so on. The EDPB notes that voice assistants "may process special categories of data" depending on what is said (VVA Guidelines §3.8.1).
  - The CJEU has read "revealing" broadly in C-184/20 *OT v Vyriausioji tarnybinės etikos komisija* (2022). **UNVERIFIED** here: the case was not fetched; counsel should confirm its relevance.
  - Mitigation: incidental, unstructured and ephemeral. Even so, it is prudent to make the user's consent *explicit* consent (Art. 9(2)(a)) so that it covers incidental sensitive content.
- **Criminal-offence data (Art. 10):** labelling a caller as a "scam" may amount to data "relating to criminal offences" about the caller, if the caller is identifiable (the number hash). This is an open question for counsel.
- **Russia:** 152-FZ art. 11 defines biometric data as data on physiological and biological characteristics "used by the operator" to establish identity ([zakonrf.info, art. 11](https://zakonrf.info/zakon-o-personalnyh-dannyh/11/)). So a recording not used for identification is arguably not biometric. This reading comes from commentary such as [Kontur](https://kontur.ru/articles/1124); an official Roskomnadzor position on voice is **UNVERIFIED**.

### 3.4 Is a DPIA required?

- **GDPR Art. 35(1)** requires a DPIA for processing "likely to result in a high risk", "in particular using new technologies". The Article 29 Working Party's WP248 criteria (endorsed by the EDPB) say two or more criteria normally trigger a DPIA. This feature meets several:
  - sensitive or highly personal data (the content of private calls);
  - vulnerable data subjects (elderly users);
  - innovative technology (AI speech recognition);
  - data about non-consenting third parties (callers).
- **Romanian ANSPDCP list:** [Decision no. 174 of 18 October 2018](https://dataprotection.ro/servlet/ViewDocument?id=1870) (English translation; Romanian original [id=1556](https://dataprotection.ro/servlet/ViewDocument?id=1556); published in Monitorul Oficial no. 919 of 31 October 2018). The decision itself says the list is not exhaustive. Article 1(1) makes a DPIA mandatory "especially" for seven cases, of which these are relevant:
  - **(d)** "processing on a large scale of personal data of vulnerable persons, especially children and employees, through automatic means of systematic monitoring and/or recording of behaviour". Elderly users are arguably vulnerable, but "large scale" is doubtful at the current user count.
  - **(e)** "processing on a large scale of personal data through the innovative use or the implementation of new technologies, especially if the respective operations limit the ability of the data subjects to exercise their rights". The callers can hardly exercise their rights.
  - **(b)** large-scale biometric data for unique identification: **not triggered** if there is no speaker ID.
- **Conclusion:** the ANSPDCP list arguably does not *mandate* a DPIA yet, because of the "large scale" condition. Art. 35(1) and the WP248 criteria almost certainly do. **Treat the DPIA as required.** Under Moldovan Law 195/2024, a DPIA duty also exists, and the NCPDP publishes a list ([DLA Piper](https://www.dlapiperdataprotection.com/?c=MD&t=law)). Whether the NCPDP has published that list yet is **UNVERIFIED**.
- The design doc already lists the DPIA as rollout step 4 ([server-transcription.md](server-transcription.md#rollout)). Keep it there as a hard gate.

### 3.5 Does the ePrivacy Directive apply?

- [Directive 2002/58/EC](https://eur-lex.europa.eu/legal-content/EN/ALL/?uri=CELEX:32002L0058), Art. 5(1), requires Member States to prohibit "listening, tapping, storage or other kinds of interception or surveillance of communications ... by persons other than users, without the consent of the users concerned", subject to exceptions. (The quotation is from the consolidated text as recalled; EUR-Lex could not be fetched automatically, so verify the wording.) In Romania, it is transposed by **Law no. 506/2004**, art. 4. **UNVERIFIED**: the article number was not fetched from [legislatie.just.ro](https://legislatie.just.ro).
- **Arguments that Art. 5(1) is not engaged:**
  - The app does not intercept the network stream. It records the device microphone, which captures what the user says in the room.
  - Android does not expose the downlink audio.
  - The "user" (a party to the call) has consented.
- **Arguments that it is engaged:**
  - The caller is also a "user concerned".
  - On speakerphone, the caller's voice is captured.
  - The app provider, a person "other than users", then receives the audio.

  Counsel should advise. Google's own Scam Detection, which runs on-device in the EU, plays an audible beep "at the start of the call and every few minutes after" so that participants know ([Google Phone help](https://support.google.com/phoneapp/answer/15654065?hl=en)). That suggests Google sees value in notifying the other party.
- **Art. 5(3)** (storing or accessing information on terminal equipment) is engaged by recording on the device and uploading. Consent is needed unless the processing is "strictly necessary" for a service the user explicitly requested (VVA Guidelines, paras. 28–29). Explicit opt-in satisfies either route.

### 3.6 Guardians receiving transcript snippets

- Guardians receive the risk level, the scam category and a snippet of up to 200 characters. That snippet can contain:
  - the protected user's words;
  - the **caller's** words, including a possible accusation of fraud;
  - incidental sensitive data.
- Data protection issues:
  1. **Disclosure to a third party (the guardian)** needs a basis. Consent of the protected user works only if it is separate from the cloud-transcription consent, specific, and withdrawable at any time.
  2. **Caller data disclosed to the guardian:** cover it in the legitimate-interest assessment. Minimise the snippet, for example the matched phrase ± a few words rather than 200 characters.
  3. **Power imbalance:** an adult child "monitoring" an elderly parent is sensitive. The protected user must be able to see what was sent and to unpair.
  4. **Transparency defect today:** the design doc notes that the app's own copy (`…android.p5privacy`, `…ios.p1privacy`) says guardian alerts contain "no transcript". That is already inaccurate ([server-transcription.md](server-transcription.md#legal--copy-changes)). Fix it before any launch; it is an Art. 13 / Art. 5(1)(a) problem now.
- **Google Play angle:** see §6.3. The guardian flow resembles "stalkerware" as Google defines it.

---

## 4. Blocker 2: Call-recording laws

### 4.1 Romania: Criminal Code art. 226 (violation of private life)

- **Art. 226(1)** makes it an offence to unlawfully interfere with private life by photographing, capturing or audio-recording a person in a dwelling, or "a private conversation", punishable by a fine or 1–6 months' imprisonment. **Art. 226(2)** covers unauthorised disclosure. **Art. 226(3):** prosecution only on the victim's prior complaint. **Art. 226(5):** installing recording equipment without right carries 1–5 years ([CMS summary](https://cms.law/en/rou/legal-updates/romania-personal-data-acquires-protection-under-new-criminal-code); [recordinglaw.com RO](https://www.recordinglaw.com/ro/world-laws/world-recording-laws/romania-recording-laws/)).
- **Art. 226(4)**, the exceptions ("Nu constituie infracțiune fapta săvârșită"). The fact is not an offence:
  - **(a)** when committed by a person who **took part in the meeting/conversation** with the injured person, **"dacă justifică un interes legitim"** (if they can justify a legitimate interest);
  - **(b)** when the injured person explicitly acted to be seen or heard;
  - **(c)** when the perpetrator captures the commission of an offence or helps prove it;
  - **(d)** when the recording concerns matters of public interest outweighing the harm.

  Sources: [CMS](https://cms.law/en/rou/legal-updates/romania-personal-data-acquires-protection-under-new-criminal-code), [recordinglaw.com](https://www.recordinglaw.com/ro/world-laws/world-recording-laws/romania-recording-laws/). **The verbatim text of letter (a) was found only in secondary sources. Verify it** on [legislatie.just.ro (Law 286/2009)](https://legislatie.just.ro/Public/DetaliiDocument/109855), which timed out during this research.
- **Analysis:**
  - The user is a participant. Detecting a scam against oneself is a strong "legitimate interest" under (a).
  - If a scam is in progress, (c) may also apply.
  - One secondary source warns that being a participant alone is not enough and that the legitimate interest must be proved ([recordinglaw.com](https://www.recordinglaw.com/ro/world-laws/world-recording-laws/romania-recording-laws/)).
- **The third-party app question:** art. 226(5) (installing recording equipment) and art. 302 (violation of the secrecy of correspondence) target third parties who intercept. The app records on the participant's instruction, on the participant's device, and keeps no recording. Whether the *provider* can benefit from the participant's exception has **no authority found**. Ask counsel.

### 4.2 Moldova: Criminal Code and Contravention Code

- **Criminal Code (Law no. 985/2002):**
  - **Art. 177** covers violation of the inviolability of private life. It is applied by courts to the unlawful collection of private information ([court judgment example](https://jc.instante.justice.md/ro/pigd_integration/pdf/fb2d6146-bef4-4e9f-9bc7-bd66fe358a20); [UNODC English text](https://sherloc.unodc.org/cld/uploads/res/document/mda/2002/criminal_code_of_the_republic_of_moldova_html/Penal_Code_Moldovan.pdf), which returned 403).
  - **Art. 178** covers violation of the secrecy of correspondence, including telephone conversations. Supreme Court records show **art. 178(2)(a)** applied to the unlawful interception of telephone conversations ([CSJ search](https://jurisprudenta.csj.md/search_col_penal.php?id=1339)).
- **UNVERIFIED:**
  - the verbatim text of arts. 177 and 178;
  - whether Moldovan law has a participant exception like Romania's art. 226(4)(a);
  - the relevant Contravention Code article (possibly art. 74¹ on personal-data violations; not confirmed).

  No source was found on a participant recording their own call in Moldova ([search results mostly concern law-enforcement interception; e.g. CRJM](https://crjm.org/wp-content/uploads/2016/02/2016-02-29_RO_Document_Analitic-Interceptari.pdf)). **Needs a Moldovan criminal-law opinion.**

### 4.3 Russia: Constitution art. 23, Criminal Code arts. 137/138, 152-FZ

- **Constitution art. 23** guarantees privacy and the secrecy of correspondence and telephone conversations. Art. 24 bars collecting information about private life without consent. **UNVERIFIED**: the verbatim text was not fetched from [pravo.gov.ru](http://pravo.gov.ru).
- **Criminal Code art. 138** (secrecy of telephone conversations) is typically applied to interception of *other people's* communications. **Art. 137** covers unlawful collection or dissemination of private-life information (personal or family secrets). A Russian practitioner article states:
  - there is no direct statutory prohibition on recording one's own conversation;
  - recording via an ordinary phone is permitted, but "special technical means intended for covert obtaining of information" are banned (Law 144-FZ, art. 6; also Criminal Code art. 138.1);
  - Supreme Court Plenum Resolution No. 10 of 23.04.2019 and Determination No. 35-KG16-18 of 06.12.2016 accept participant recordings of non-private (contractual, professional) conversations as evidence.

  Source: [ppt.ru](https://ppt.ru/art/personal-data/audiozapis-razgovorov-telefonnykh-i-lichnykh-bez-soglasiya-sobesednika). Constitutional Court Determination No. 1253-O of 28.06.2012 is cited by others; **UNVERIFIED**.
- **Specific risk:** whether an app that records automatically and in the background could be characterised as a "special technical means for covert obtaining of information" (art. 138.1). Precedents exist for GPS trackers, but **none found for apps (UNVERIFIED)**. The persistent foreground notification and the user's own initiation weigh against "covert".
- **152-FZ:** see §5.4 (localisation and transfer). Consent under 152-FZ art. 9 has its own form requirements. Whether it must be a separate document for certain processing is **UNVERIFIED** for this case.

### 4.4 Processing the caller's voice: liability for the user or the app?

- **User:** in the EU, the user's own recording is probably within the household exemption (GDPR Art. 2(2)(c)). Criminal exposure in RO turns on art. 226(4).
- **App/provider:** the household exemption does **not** protect the provider. GDPR Recital 18 says the Regulation "applies to controllers or processors which provide the means for processing personal data for such personal or household activities" ([GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj)). Once audio reaches the server, Escronet is the **controller** for the caller's data and needs an Art. 6 basis (§3.2) and transparency. Callers can't be informed individually; the EDPB acknowledges this is "especially difficult" (VVA Guidelines, para. 59). Rely on Art. 14(5)(b) (disproportionate effort) plus a public privacy policy. **Counsel to confirm.**

---

## 5. Blocker 3: Server location, controller role, transfers

### 5.1 Who is the controller?

- Today the operator appears to be **a private individual running a home server**. That individual is the controller, with personal liability.
- **Recommendation:** set up a legal entity before launch, for example a Moldovan association (ONG) or a Romanian *asociație*/SRL. Name it in the privacy policy with a contact address.
- **Firebase (Google)** is used for auth and FCM. That makes Google a processor, with a US transfer covered by the EU–US Data Privacy Framework. The US is on the [adequacy list](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en). List it in the records of processing.

### 5.2 Controller duties (GDPR Arts. 5, 24, 30, 32, 33)

- **Records of processing (Art. 30):** the under-250-employees exemption does not apply, because the processing is not occasional and carries risk. Keep a record.
- **Security (Art. 32), for a home server:**
  - physical access control;
  - full-disk encryption (UNLOGGED tables still hit disk in temporary files and swap);
  - a residential IP and consumer router;
  - no redundancy;
  - **shared tenancy:** the design doc says the CPU is shared with "the backend and Immich" ([server-transcription.md](server-transcription.md#transcription-worker)). Any compromise of a co-hosted service exposes the audio queue.

  Recommended:
  - a dedicated machine or VM, or a hosted VPS in the chosen jurisdiction;
  - disk encryption and swap disabled or encrypted;
  - Postgres access restricted to the backend and worker;
  - audit logging (without content);
  - backups excluding `transcription_jobs` (already in the design).
- **Breach notification:** within 72 hours to ANSPDCP or NCPDP (GDPR Art. 33; Law 195/2024 per [DLA Piper](https://www.dlapiperdataprotection.com/?c=MD&t=law)).
- **DPO (Art. 37):** probably not mandatory unless core activities consist of "regular and systematic monitoring of data subjects on a large scale". Counsel should confirm. Scanning every unknown call of every opted-in user could be argued to be systematic monitoring.

### 5.3 Moldova ↔ EU transfers and representatives

- **Moldova is NOT covered by an EU adequacy decision.** The Commission's list, checked on 2026-12-15, has 17 entries: Andorra, Argentina, Brazil, Canada (commercial), Faroe Islands, Guernsey, Israel, Isle of Man, Japan, Jersey, New Zealand, Republic of Korea, Switzerland, United Kingdom, United States (DPF), Uruguay and the European Patent Organisation ([European Commission](https://commission.europa.eu/law/law-topic/data-protection/international-dimension-data-protection/adequacy-decisions_en)).
- **Server in Moldova, EU users uploading directly:**
  - In the researcher's reading of [EDPB Guidelines 05/2021 on the interplay between Art. 3 and Chapter V](https://www.edpb.europa.eu/our-work-tools/our-documents/guidelines/guidelines-052021-interplay-between-application-article-3_en) (final version 24 Feb 2023), a data subject who sends their own data directly to a non-EU controller is **not** a "transfer". Example 1 is an Italian user ordering from a non-EU website. **Verify the example wording.**
  - The Moldovan controller is still subject to GDPR under Art. 3(2)(a), offering services to people in Romania.
  - It must appoint an **EU representative (Art. 27)** unless the Art. 27(2) exemption applies (occasional processing, no large-scale special-category data, unlikely to result in risk). Continuous call scanning is not "occasional", so **a representative is likely required**.
  - Any onward transfer by the Moldovan controller to an EU processor needs no Chapter V tool, because that direction is EU-inbound.
- **Server in Romania, Moldovan users:**
  - Law 195/2024 reportedly permits transfers to EU states ([DLA Piper](https://www.dlapiperdataprotection.com/?c=MD&t=law)).
  - A Romanian controller offering services in Moldova would need a **Moldovan representative** under Law 195/2024 ([DLA Piper](https://www.dlapiperdataprotection.com/?c=MD&t=law)).
  - **UNVERIFIED:** article numbers, and whether a free app counts as "offering services". It does under GDPR, where payment is irrelevant.
- **Practical recommendation:** put the server *and* the legal entity in **Romania (EU)**. Then:
  - EU users get the simplest regime;
  - Moldovan users are covered by the EU-transfer permission;
  - only a Moldovan representative is needed.

  The alternative is Moldova for both, plus an EU representative.

### 5.4 Russia: localisation and cross-border transfer

- **Art. 18(5) of 152-FZ** (in force since 2015, introduced by 242-FZ; text as amended 26.07.2026): when collecting personal data, "including via the Internet", the operator must ensure that the "recording, systematisation, accumulation, storage, clarification (updating, changing), extraction of personal data of citizens of the Russian Federation" happens in databases in Russia. Using foreign databases for these operations "is not permitted", except in the cases in **art. 6(1) items 2, 3, 4 and 8** ([zakonrf.info, art. 18](https://zakonrf.info/zakon-o-personalnyh-dannyh/18/); on the 28.02.2025 amendment (23-FZ) wording, see [unisender](https://www.unisender.com/ru/blog/otvetstvennost-za-personalnye-dannye-trebovaniya-k-lokalizacii/)). The excepted cases ([zakonrf.info, art. 6](https://zakonrf.info/zakon-o-personalnyh-dannyh/6/)) are:
  - an international treaty or a legal obligation;
  - court proceedings;
  - state functions;
  - journalism, media, science or creative activity.

  **Consent (item 1) and contract (item 5) are not exceptions.** None of the listed exceptions fits a scam-detection app.
- **Consequence:** uploading Russian citizens' audio first to a server in MD or RO is **incompatible with art. 18(5)** if 152-FZ applies to the operator. The same argument reaches the **existing backend**, which already stores accounts, guardian pairings, caller hashes and snippets abroad.
- **Does 152-FZ reach a foreign developer with no Russian presence?**
  - Roskomnadzor and the Ministry of Digital Development have historically applied it to foreign services "targeting" Russia, using signals such as a Russian-language interface, Russian domains, rouble payments and Russian advertising.
  - **UNVERIFIED:** the specific 2015 clarification criteria. A Russian UI is a significant signal.
  - Enforcement precedent: LinkedIn was blocked in 2016; WhatsApp LLC was reportedly fined ₽18 million for a repeat localisation breach ([unisender](https://www.unisender.com/ru/blog/otvetstvennost-za-personalnye-dannye-trebovaniya-k-lokalizacii/); **UNVERIFIED**).
- **Fines:** Code of Administrative Offences art. 13.11. Secondary sources report up to ₽6 million for a first localisation breach and up to ₽18 million for a repeat breach, for legal entities ([unisender](https://www.unisender.com/ru/blog/otvetstvennost-za-personalnye-dannye-trebovaniya-k-lokalizacii/)). Another source gives ₽1–3 million for part 8 ([habr](https://habr.com/ru/articles/994568)). Law 420-FZ of 30.11.2024, in force 30 May 2025, added parts 10–18 on leaks ([ppt.ru](https://ppt.ru/obzory/koap/2025-05-30)). **Exact current amounts: UNVERIFIED.** The more realistic risk for a foreign free app is **blocking** via the register of infringers, which could take down the whole backend domain in Russia.
- **Cross-border transfer (art. 12):**
  - Since 1 March 2023, operators must **notify Roskomnadzor before starting** a cross-border transfer. The notice covers the destination country, the legal basis, the purpose and the data categories. Roskomnadzor may prohibit the transfer within 10 business days ([Lidings](https://www.lidings.com/media/legalupdates/rkn2026/); [Mintsifry letter of 12.05.2025](https://rulaws.ru/acts/Pismo-Mintsifry-Rossii-ot-12.05.2025-N-P25-44929/); [RKN form](https://pd.rkn.gov.ru/cross-border-transmission/form2/)).
  - **265-FZ of 26.07.2026** changed how "adequate" countries are determined. Roskomnadzor now approves the list by order, against criteria tied to Convention 108 ([Lidings](https://www.lidings.com/media/legalupdates/rkn2026/)).
  - **UNVERIFIED:** whether Moldova and Romania are on the current Roskomnadzor list.
  - Notification and adequacy do **not** cure the localisation requirement. Localisation governs *where data is first recorded*; art. 12 governs onward transfer.
- **Bottom line for Russia:** the only compliant paths are:
  - (a) do not offer the cloud feature (or any server processing of personal data) to Russian citizens; or
  - (b) run the primary database and worker on infrastructure inside Russia, then notify any onward transfer.

  Option (b) raises separate sanctions, compliance and ethics questions (see §8).
- **Further RU risk, UNVERIFIED:** the guardian alerts are messages between users. Could the app count as an "organiser of information dissemination" (149-FZ art. 10.1), which carries registration and data-retention duties? Ask counsel.

---

## 6. Blocker 4: Google Play

### 6.1 Data safety form

Google's definitions ([Play Console Help: Data safety](https://support.google.com/googleplay/android-developer/answer/10787469?hl=en)):

- **"Collect"** means "transmitting data from your app off a user's device". On-device processing is not collection. The current on-device Whisper flow therefore needs no "Audio" declaration; the cloud feature does.
- **"Ephemeral processing"** means "accessing and using it while the data is only stored in memory", "retained for no longer than necessary to service the specific request in real-time". Ephemerally processed data **must still be declared in the form**, but is not *displayed* in the store listing if it meets the standard.
  - **Does Escronet meet it?** Audio is written to a Postgres table (bytea) and may wait up to 120 s in a queue, up to 24 h before the row is deleted. That is *not* "only stored in memory". **Declare "Voice or sound recordings" as collected and do not claim ephemeral.** The alternative would be redesigning to in-memory-only handling (§8).
- **"Optional"** collection is allowed only "if all users – regardless of device or region – can either optionally provide information, opt-out, or opt-in". High-tier devices never see the option. Since users can't opt in there, counsel or Google support should confirm that "optional" is still correct. It probably is, because nobody is forced.
- **"Voice or sound recordings"** is defined as "a user's voice such as a voicemail or a sound recording".
- **Sharing:** Escronet's own server is not "sharing". Guardian alerts transmit a snippet to another user. This is probably "Messages → Other in-app messages" or "App activity", not audio, but it should be considered.
- The form also asks about encryption in transit (yes, HTTPS) and deletion requests (an in-app or web mechanism is needed; the design has `/delete-account`).

### 6.2 Call recording: Accessibility ban and Spyware policy

- **Accessibility API (May 2022):** "The Accessibility API is not designed and cannot be requested for remote call audio recording" (policy text, as reported by [9to5Google](https://9to5google.com/2022/04/21/google-will-block-all-third-party-call-recording-apps-on-play-store-from-may-11/); current policy page [Use of the AccessibilityService API](https://support.google.com/googleplay/android-developer/answer/10964491?hl=en)). Truecaller dropped call recording as a result ([The Next Web](https://thenextweb.com/news/truecaller-call-recording-google-play-policy)). **Escronet does not use the Accessibility API for audio**; it uses `AudioRecord` with `VOICE_RECOGNITION`. Keep it that way, and keep any overlay or accessibility use unrelated to audio.
- **Malware → Spyware** ([Play Console Help: Malware](https://support.google.com/googleplay/android-developer/answer/9888380?hl=en)): spyware is code that "collects, exfiltrates, or shares user or device data that is not related to policy compliant functionality", and behaviour that spies "without adequate notice or consent". The example list includes **"Recording audio or recording calls made to the phone"**, with no qualifier on that line.
  - Read in context, the rule targets recording that is not related to compliant functionality or that lacks notice and consent.
  - Escronet's recording is core functionality, disclosed, consented to and visible (foreground service notification). Reviewers apply this policy partly by automated signals, though, and **uploading in-call audio is a high-scrutiny pattern.**
  - Prepare a clear store description, an in-app disclosure, a demo video for review, and a policy-appeal narrative in advance.

### 6.3 Stalkerware and the guardian feature (affects the app today)

- Google defines stalkerware as "code that collects personal or sensitive user data from a device and transmits the data to a third party (enterprise or another individual) for monitoring purposes" ([Malware policy](https://support.google.com/googleplay/android-developer/answer/9888380?hl=en)).
- The only exception is "apps exclusively designed and marketed for monitoring another individual, for example parents to monitor their children", plus enterprise. Those apps must:
  - use the `IsMonitoringTool` flag;
  - show a persistent notification;
  - disclose the monitoring in the listing.

  Such apps "cannot be used to track anyone else (a spouse, for example) even with their knowledge and permission".
- **Escronet sends call-derived data (risk, category, transcript snippet) about the protected user to a guardian, who is another individual.** An adult child protecting an elderly parent is not the "parent/child" or enterprise case.
  - Argument in Escronet's favour: the purpose is protecting the *user* from fraud, initiated and controlled by the user, not "monitoring" them.
  - Argument against: a reviewer could still classify it as stalkerware.
  - This is **a current risk, regardless of the cloud feature**, and the 200-character transcript snippet makes it worse.
- **Mitigations:** see §8.

### 6.4 SMS permissions (`RECEIVE_SMS`)

- [SMS and Call Log permissions policy](https://support.google.com/googleplay/android-developer/answer/10208820?hl=en): these permissions are restricted to "critical core functionality". The app must be the **default SMS/Phone/Assistant handler**, unless an **exception** applies, the exception is declared through the Permissions Declaration Form, and there is "currently no alternative method".
- **Exceptions that include `RECEIVE_SMS`:**
  - caller ID, spam detection and/or spam blocking;
  - anti-SMS phishing (needs "a track record of significant protection");
  - backup and restore;
  - SMS-based financial transactions or money management;
  - and others.
- **Account or device authentication is listed as an invalid use.** Google points instead to the SMS Retriever and SMS User Consent APIs.
- **Escronet reads SMS during a monitored call to detect OTP codes** and warn the user not to read them out. This is not authentication, but it is also **not one of the listed exceptions**. "Caller ID, spam detection and/or spam blocking" is the closest fit, and arguing it is a stretch. **Rejection is plausible.**
  - Options: try the declaration under the spam/fraud exception with a strong justification and video; or drop `RECEIVE_SMS`.
  - The design doc for the OTP banner may offer alternatives ([sms-otp-banner.md](sms-otp-banner.md)). Note that the SMS User Consent API only works for the app's own verification flow and needs the user's tap, so it does not fit.

### 6.5 Prominent disclosure

- [User Data policy](https://support.google.com/googleplay/android-developer/answer/9888076?hl=en): when data use may fall outside what users would reasonably expect, there must be a prominent disclosure:
  - inside the app, not only in the privacy policy;
  - "during normal use", not hidden in settings;
  - immediately preceding the consent or permission request;
  - stating the data, the use and any sharing;
  - with affirmative consent (tapping away does not count, and collection can't start before consent).

  The policy's template reads "[This app] collects/transmits/syncs/stores [type of data] to enable ["feature"], [in what scenario]." The microphone counts as personal and sensitive data.
- **Apply to Escronet:**
  - The consent screen in the design is close. Add the Google template sentence.
  - Do not bundle it with other disclosures.
  - Show it immediately before enabling.
  - Make sure "Agree" requires a deliberate tap.

### 6.6 Anything specific to uploading in-call audio

- No Play policy specific to *uploading* call audio was found beyond the above.
- **UNVERIFIED:** whether Google applies extra manual review to apps holding `RECORD_AUDIO` plus `READ_PHONE_STATE` plus network upload during calls. Practitioners report increased scrutiny; no official statement was found.

---

## 7. Comparable products

| Product | Where call audio is processed | Disclosure / notes |
|---|---|---|
| **Google Scam Detection (Phone by Google)** | **On-device only.** "Data processing for Scam Detection is all done on-device. No conversation audio or transcription is stored on the device, sent to Google servers or anywhere else." Gemini Nano on Pixel 9+ | Off by default (opt-in). **Audible beep at call start and every few minutes** to inform participants. Pixel only, in limited countries (US; Pixel 9+ in AU, CA, FR, DE, IN, IE, IT, JP, MX, SG, ES, UK). Not available in RO, MD or RU ([Google help](https://support.google.com/phoneapp/answer/15654065?hl=en); [Google blog](https://blog.google/security/new-ai-powered-scam-detection-features/)) |
| **Hiya AI Phone** | **Cloud.** Its privacy policy says Hiya AI Phone "will process the content of conversations as they are happening", "transcribes a phone call as it is happening, and we use a third-party cloud service provider to convert the audio to text"; transcripts are "processed by and on behalf of Hiya in the cloud, but are stored permanently on your device only" | Legitimate interests for non-users on the call, with LIAs ([Hiya privacy policy](https://www.hiya.com/legal/app-data-protection-and-privacy-policy); [Business Wire, Jan 2025](https://businesswire.com/news/home/20250128511230/en/Hiya-Launches-First-AI-Call-Assistant-That-Stops-Live-and-Deepfake-Scams-in-Real-Time)). **The closest precedent for server-side processing** |
| **Truecaller AI Call Scanner** | The user taps a button, then "the call is then merged with a secure line that records a sample of the caller's voice" for AI-voice detection. That implies server-side processing; **where it runs is UNVERIFIED** | US, Premium, Android, launched May 2024 ([FoneArena](https://www.fonearena.com/blog/425085/truecaller-ai-call-scanner-ai-voice-call-detection.html)). Truecaller dropped general call recording after the 2022 Play change ([TNW](https://thenextweb.com/news/truecaller-call-recording-google-play-policy)) |
| **Carriers (O2 "Call Defence", Vodafone, Hiya-powered)** | Network-level analysis of **number and behaviour patterns, not call audio**, per public descriptions | [ISPreview on O2](https://www.ispreview.co.uk/index.php/2024/11/o2-uk-deploys-free-ai-powered-scam-call-detector-service.html); [Virgin Media O2](https://news.virginmediao2.co.uk/o2-upgrades-ai-scam-defences-to-block-3-million-fraudulent-calls-a-week/); [Hiya on Vodafone](https://blog.hiya.com/vodafone-adds-hiya-powered-spam-protection-in-the-uk). **No public evidence of carrier audio analysis (UNVERIFIED)** |

Takeaway: Google deliberately stayed on-device and notifies the other party. Hiya shows that server-side transcription is commercially deployed under legitimate interests plus disclosure. None of these products serves RO, MD or RU with audio features, as far as could be found.

## 7a. Does a free, non-commercial, open-source project change anything?

**No, not materially.**

- GDPR applies to services offered "irrespective of whether a payment of the data subject is required" (Art. 3(2)(a)). The household exemption does not cover whoever provides the means (Recital 18) ([GDPR](https://eur-lex.europa.eu/eli/reg/2016/679/oj)).
- Moldova's law likewise covers offering goods or services "whether or not payment is required" ([DLA Piper](https://www.dlapiperdataprotection.com/?c=MD&t=law)).
- Google Play policies make no exception for free or open-source apps.
- Open source helps with transparency and trust (auditable claims of "audio deleted after transcription"). It may also be a mitigating factor in fine calculations, which consider the nature of the infringement and the controller's size. It does not remove any obligation.
- Self-hosting by a private individual *increases* personal exposure.

---

## 8. Questions for counsel

**Data protection (RO/EU and MD)**

1. Is explicit consent (Art. 6(1)(a) + 9(2)(a)) the right basis for the user's audio, and legitimate interest (Art. 6(1)(f), Recital 47) for the caller's voice? Is Art. 14(5)(b) available for not informing callers individually?
2. Does labelling a caller's words as "scam" (category + snippet linked to a caller-number hash) amount to Art. 10 criminal-offence data?
3. Is a DPIA mandatory under ANSPDCP Decision 174/2018 at our scale, and under Law 195/2024? Has the NCPDP published its DPIA list? Is prior consultation advisable?
4. Does ePrivacy Art. 5(1) (and RO Law 506/2004) apply to a user-side microphone recording uploaded to the app provider? Should we add an audible or spoken notice to the caller, as Google does?
5. Can a guardian validly accept the consent on behalf of an elderly user? What capacity safeguards are needed?
6. Guardian alerts: what basis is there for disclosing caller snippets to guardians? Should snippets be shortened to the matched phrase?
7. Which entity and jurisdiction should be the controller (RO vs MD)? Which representative obligations follow (Art. 27 GDPR; Law 195/2024)? Are a DPO and Art. 30 records required?
8. Moldova: give the exact article numbers in Law 195/2024 for consent, DPIA, representative, transfers and fines. Are there any national deviations from GDPR relevant here?
9. Confirm the reading of EDPB Guidelines 05/2021 that direct uploads from EU users to a Moldovan server are not a Chapter V transfer.

**Call recording (criminal law)**

10. Romania: confirm the text of art. 226(4)(a). Does "scam detection" satisfy "legitimate interest"? Can the app provider rely on the participant's exception? Is there any exposure under art. 226(5) or art. 302?
11. Moldova: the text and scope of Criminal Code arts. 177 and 178, and any Contravention Code article. Is there a participant exception?
12. Russia: is automated recording of one's own side by a third-party app consistent with Constitution art. 23 and Criminal Code arts. 137/138? Is there any risk under art. 138.1 ("special technical means for covert obtaining of information")?

**Russia (data)**

13. Does 152-FZ apply to us (a foreign developer, Russian-language UI, free app, no Russian presence)? Does the existing backend (accounts, guardian alerts) already breach art. 18(5)?
14. If we geo-restrict, what is a defensible test: SIM country, network country, or self-declared citizenship? Localisation turns on *citizenship*, not location.
15. Are Moldova and Romania on Roskomnadzor's "adequate" list after 265-FZ? Is a cross-border notification needed for any residual data flows?
16. Could guardian messaging make us an "organiser of information dissemination" under 149-FZ art. 10.1?

**Google Play**

17. Is the guardian flow stalkerware under Play policy? Would it help to reframe it as user-initiated sharing, user-visible, with no `IsMonitoringTool`? Should we pre-clear it with Google?
18. Is `RECEIVE_SMS` for in-call OTP detection eligible under "Caller ID, spam detection and/or spam blocking"? If not, what alternative?
19. Data safety: confirm "Voice or sound recordings: collected, optional, not ephemeral, not shared" given the DB-backed queue.

---

## 9. Recommended design changes

Each item refers to [server-transcription.md](server-transcription.md).

### 9.1 Market gating

1. **Geo-restrict Cloud transcription for Russia.** Hide the switch and the Low-tier popup, and have the backend reject sessions (403):
   - where the SIM country (`TelephonyManager.getSimCountryIso()`) or network country is `ru`;
   - for any user who selected Russia during onboarding;
   - and consider also gating on UI locale `ru` combined with a non-MD SIM. (Many Moldovan users use Russian, so do not gate on locale alone.)

   Record the gating reason server-side. Separately, ask counsel about the *existing* backend for Russian users (§5.4).
2. **Feature-flag per country** (RO, MD), so the feature can be turned off quickly if a regulator or Google objects.

### 9.2 Controller and hosting

3. **Form a legal entity** to act as controller. Name it, with an address and a privacy contact, in the privacy policy, the terms and the consent screen.
4. **Choose data residency explicitly. Preferred: a hosted server in Romania (EU).** Then:
   - EU users get no Art. 27 representative and no transfer analysis;
   - Moldovan users are covered by Law 195/2024's permission to transfer to the EU;
   - a Moldovan representative is needed if the entity is Romanian.

   If the server stays in Moldova, appoint an EU representative. Write the server country into the consent text and the privacy policy.
5. **Move off the shared home server**, or at least isolate it:
   - a dedicated VM or host, with no Immich or other tenants;
   - full-disk encryption;
   - swap disabled or encrypted;
   - a firewall allowing only nginx → backend → Postgres ← worker;
   - automatic security updates;
   - monitored access logs (no content).

### 9.3 Data minimisation

6. **Make audio truly ephemeral if feasible.** Options:
   - hold chunks in worker memory, for example via a direct HTTP stream to the worker with Postgres holding only job metadata; or
   - cut `deadline_at` to ≤ 30 s and delete rows (not only NULL the `audio` column) immediately after transcription. Note that `UPDATE … SET audio = NULL` leaves dead tuples until VACUUM. Use `DELETE` plus frequent autovacuum on the table, or `pgcrypto` with a per-session key discarded at session end, to make leftovers unreadable.

   This helps the Play "ephemeral" claim, the DPIA and the privacy promise.
7. **Shorten the snippet** stored and sent to guardians: the matched phrase ± ~10 words, not 200 characters. Consider masking digit sequences (OTPs, card numbers) before storage or forwarding.
8. **Commit to no speaker identification** (no voiceprints, no diarisation with identity) in the DPIA and the privacy policy, to stay outside Art. 9 biometrics.

### 9.4 Consent and wording

9. **Strengthen the consent screen.** Use separate, unticked actions:
   - (a) Cloud transcription;
   - (b) sharing of alert snippets with guardians (separate consent, also needed today).

   Lead with Google's template sentence, for example: *"Escronet transmits 15-second recordings of your side of calls from unknown numbers to our server in [country] to detect scams in real time on phones too slow to do it locally. Recordings are deleted immediately after transcription. The other person's voice may be picked up, for example on speakerphone."*

   Include:
   - the controller's name;
   - the server country;
   - the legal basis;
   - the retention period ("audio: seconds; alert data: until you delete the alert");
   - how to withdraw;
   - a link to the privacy policy and the terms.

   Bump `consentVersion` on any change. Store a hash of the exact text shown (`consent_text_hash`) and the UI language with each consent.
10. **Say clearly that saying no does not switch protection off** (on-device fallback), so consent stays "freely given". In the Low-tier popup, avoid nudging; make "Not now" equal in prominence.
11. **Protected-user confirmation:** if a guardian set up the phone, show the consent again the next time the protected user opens the app, or require a PIN or step only the user knows. At minimum, show a persistent "Cloud transcription is ON" indicator during monitored calls.
12. **Consider a caller notice:** an optional short audible tone at the start of monitoring, mirroring Google's beep. This reduces ePrivacy, RO art. 226 and Russian "covert" arguments. Make it configurable only if counsel says that is acceptable.

### 9.5 Google Play

13. **Data safety:** declare Audio → Voice or sound recordings as *collected, optional, purpose: app functionality / fraud prevention, not shared, encrypted in transit, deletable*. Claim "ephemeral" only after change 6. Review "Messages" or "App activity" for guardian alerts.
14. **Guardian feature hardening against the Stalkerware policy:**
    - make sharing visibly user-controlled (the protected user approves each guardian and sees a log of what was sent);
    - send category and risk by default, with the snippet as a separate opt-in;
    - present it in the listing as "share scam alerts with trusted contacts", not "monitor".
15. **`RECEIVE_SMS`:** prepare the Permissions Declaration under "Caller ID, spam detection and/or spam blocking", with a video. Have a build variant **without** `RECEIVE_SMS` ready in case it is rejected.

### 9.6 Documentation and copy

16. **Publish before launch:**
    - the DPIA (internal);
    - a legitimate-interest assessment for callers;
    - the Art. 30 record;
    - a breach response runbook;
    - the privacy policy section "Optional cloud transcription" (what, why, where, basis, retention, rights, how to turn off);
    - the `/[lang]/terms` page.

    Ro and Ru translations of the consent text need native-speaker *legal* review.
17. **Fix the existing inaccurate claims now:** "no transcript" in guardian-alert copy, and "nothing ever leaves your phone". This is independent of the feature ([server-transcription.md § Legal & copy changes](server-transcription.md#legal--copy-changes)).

---

*Sources were accessed on 2026-12-15. Some primary sources (EUR-Lex, legislatie.just.ro, legis.md, UNODC) blocked automated retrieval; where only secondary sources were available, this is noted inline.*
