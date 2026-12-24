# TBD — Ideas & Future Work

Ideas and features to be explored or implemented.

---

## Partner OTP Registry

**Idea:** Create a form/portal for partners (banks, services, telecoms) to register their OTP message structures and regexes. This gives us a continuously updated, partner-sourced OTP pattern library that can be consumed by the SMS OTP Banner analyzer and Guardian functions to more accurately distinguish legitimate OTP messages from scam attempts.

**Motivation:**
- OTP message formats vary per sender and change over time; hard-coding regexes doesn't scale.
- Partners have ground-truth knowledge of their own message formats.
- Reduces false positives in the analyzer when a scam-pattern rule accidentally matches a real OTP.

**Rough scope:**
- Backend: new `OtpPattern` entity (partner, regex, example, status, timestamps); CRUD endpoints behind a partner/moderator role.
- Admin/partner UI: simple form to submit, review, and activate patterns.
- Shared: export active patterns as part of the tRPC router so the mobile app can sync them.
- Analyzer/Guardian: consume the pattern list when classifying messages — if a message matches an active partner OTP pattern, downgrade its risk level accordingly.
