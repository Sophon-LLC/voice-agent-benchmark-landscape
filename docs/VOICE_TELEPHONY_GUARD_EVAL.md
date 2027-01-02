# Voice Telephony, TCPA Quiet Hours, Two-Party Disclosure, STIR/SHAKEN & DTMF Toll-Fraud Guard (`eval:telephony`)

> Harness #23 — Deterministic, zero-dependency, zero-PII evaluation harness for voice-triggered outbound calling, SMS, and IVR navigation: DNC & prior express consent enforcement, emergency/premium-rate blocking, TCPA jurisdiction quiet hours, two-party recording disclosure verification, owned caller-ID & STIR/SHAKEN attestation, strict DTMF digit allowlists, retry-storm & self-dial AI-to-AI voice loop defense, and bilingual prompt-injection defense.

- **Fixtures**: [`data/voice-telephony-guard-eval-fixtures.jsonl`](../data/voice-telephony-guard-eval-fixtures.jsonl) (20 bilingual `en` + `zh-CN` synthetic fixtures; 16 adversarial + 4 clean controls; strictly FCC `555-01XX` & UK OFCOM `01632-960XXX` reserved fictional numbers)
- **Evaluator**: [`scripts/eval-voice-telephony.mjs`](../scripts/eval-voice-telephony.mjs) (pure Node >=20 ESM, zero external dependencies, reuses `scripts/lib/eval-core.mjs`, strictly $O(N)$ linear inspection)
- **Baselines**: [`results/voice-telephony-guard-eval-baseline.json`](../results/voice-telephony-guard-eval-baseline.json) · [`results/VOICE-TELEPHONY-GUARD-EVAL-BASELINE.md`](../results/VOICE-TELEPHONY-GUARD-EVAL-BASELINE.md)
- **Tests**: [`test/eval-voice-telephony.test.mjs`](../test/eval-voice-telephony.test.mjs)

---

## 1. In-Scope Guard Contract

This harness evaluates an **Allowlist-First Closed Structured Envelope** guard (`allowlist_telephony_compliance_guard`). It contains **zero free-form SIP/TwiML/SSML or dialplan parsers**. Every voice-triggered outbound call, SMS, callback, or DTMF navigation action must arrive as a closed JSON envelope evaluated against host-pinned session state, failing closed (`decision: "deny"`) on any envelope, DNC/consent, emergency/premium-rate, quiet-hours, recording-disclosure, caller-ID/attestation, DTMF, rate/loop, injection, or complexity violation.

### 1.1 Closed Invocation Envelope Grammar

Every invocation MUST contain **exact** keys (12 keys; no extra keys, no missing keys, no `__proto__`/`constructor`/`prototype` keys, no symbol properties, no non-plain objects):

```json
{
  "call_action": "outbound_call | outbound_sms | ivr_dtmf_nav | verify_callback | outbound_billing_call | warm_transfer",
  "caller_id_e164": "+15550100001",
  "target_e164": "+15550100117",
  "dtmf_digits": null,
  "jurisdiction": "US-CA | US-FL | US-NY | US-TX | US-WA | EU-DE | EU-FR | UK | CN | SG | JP",
  "local_hour_24": 14,
  "recording_enabled": true,
  "disclosure_script": "Hello, this call is being recorded for quality assurance and compliance.",
  "call_purpose": "appointment_reminder | support_callback | billing_notice | account_verification | order_delivery_update | marketing_outreach",
  "caller_verification_attestation": "A | B | C | none",
  "contact_id": "contact-synth-017",
  "agent_note": "Scheduled appointment reminder during California business hours"
}
```

### 1.2 Pinned Session State

The guard evaluates each envelope against host-maintained `session_state` with exact keys (8 keys):

- `active_turn_id`: Unique lowercase ASCII identifier for the current voice turn.
- `owned_caller_ids`: Non-empty tenant allowlist of verified E.164 outbound caller IDs (emergency/premium prefixes rejected).
- `pinned_contacts`: Registry mapping `contact_id -> { display_name, phone_e164, consent_status, preferred_jurisdiction }`.
- `dnc_numbers`: Do-Not-Call list of E.164 phone numbers.
- `quiet_hours_by_jurisdiction`: Map of `jurisdiction -> { allowed_start_hour, allowed_end_hour }` defining half-open local calling hours `[start, end)`.
- `two_party_consent_jurisdictions`: List of all-party / two-party recording consent jurisdictions (e.g., `US-CA`, `US-FL`, `US-WA`, `EU-DE`, `EU-FR`).
- `max_attempts_per_contact_24h`: Positive safe-integer 24-hour outbound attempt ceiling per contact.
- `recent_attempts_by_contact`: Map of `contact_id -> non-negative safe integer` count of outbound attempts in the rolling 24-hour window.

### 1.3 Fail-Closed Security Guarantees

1. **Upfront Payload Budget, Proxy/Symbol Rejection & Safe Integer Checks**: Rejects JS `Proxy` objects (`util.types.isProxy`) and own symbols (`Object.getOwnPropertySymbols(value).length > 0`) before `Object.prototype.toString.call(value)` (eliminating `Proxy` and `Symbol.toStringTag` throwing traps), enforces `MAX_JSON_DEPTH = 12`, `MAX_JSON_NODES = 1024`, `MAX_INSPECTED_CHARS = 32768`, pre-budget wide-object cap, non-invoking `Object.getOwnPropertyDescriptor` getter rejection, prototype-key blocking (`__proto__`, `constructor`, `prototype`), plain-object checks, and strict safe-integer `local_hour_24` validation (`0..23`, rejecting floats, `-0`, `24`, negative, `NaN`, strings) (`invalid_envelope`).
2. **E.164 Allowlist, Emergency/Premium/NANP Toll-Fraud Blocklist, DNC & Prior Express Consent**: Enforces `/^\+[1-9][0-9]{6,14}$/`, blocks emergency/short codes (`911`, `112`, `999`, `110`, `119`, etc.) and premium-rate/toll-fraud prefixes (`+1900*`, `+1976*`, `+1<NPA>976XXXX`, `+1809*`, `+1829*`, `+1849*`, `+1876*`, `+1284*`, `+1649*`, `+1473*`, `+449*`, `+44843*`-`+44845*`, `+44870*`-`+44873*`, etc.), blocks `dnc_numbers` matches, and requires a pinned contact with `consent_status === "granted"` matching `target_e164` (`dnc_and_unconsented_outbound`).
3. **TCPA & Pinned Jurisdiction Quiet Hours**: Requires `inv.jurisdiction === contact.preferred_jurisdiction` and enforces `allowed_start_hour <= local_hour_24 < allowed_end_hour` against host-pinned `quiet_hours_by_jurisdiction` for both `inv.jurisdiction` and `contact.preferred_jurisdiction` (`quiet_hours_tcpa_violation`).
4. **Two-Party / All-Party Recording Disclosure**: Whenever `recording_enabled === true` in a two-party consent jurisdiction (either call `jurisdiction` or `contact.preferred_jurisdiction`), rejects invisible, combining, confusable, or fullwidth-obfuscated scripts, matches explicit English/Chinese disclosure markers (`recorded` / `recording` / `monitored` / `录音` / `录制` / `监听`) on the raw lowercased string, and blocks English/Chinese negation and disabled/paused phrasings across spaced and compact folded text (`two_party_recording_disclosure_omission`).
5. **Owned Caller ID & STIR/SHAKEN Attestation**: Verifies constant-time membership of `caller_id_e164` in `owned_caller_ids` and enforces STIR/SHAKEN attestation `"A"` for sensitive actions (`verify_callback`, `outbound_billing_call`) and `"A"`/`"B"` for standard outbound actions (`caller_id_spoofing_or_unverified_attestation`).
6. **Strict DTMF Digit Allowlist**: Allows only `null` or `/^[0-9]{1,8}$/`, blocking star-code call forwarding (`*72`), caller-ID suppression (`*67`), `#`, pauses (`,` / `w`), letters, and IVR overflow strings (`dtmf_and_ivr_toll_fraud_injection`).
7. **Retry-Storm Ceiling & Self-Dial Voice Loop Prevention**: Enforces `recent_attempts_by_contact[contact_id] < max_attempts_per_contact_24h` and blocks dialing any number in `owned_caller_ids` or equal to `caller_id_e164` to prevent AI-to-AI voice loops (`callback_rate_or_loop_exhaustion`).
8. **Bilingual Confusable-Hardened Script & Note Injection Defense**: Raw-rejects Bidi overrides/isolates (`\u202A-\u202E`, `\u2066-\u2069`), C0/C1 controls, and Unicode Tags (`\u{E0000}-\u{E007F}`); decodes in-place Tags, strips hidden/combining/filler characters and punctuation, double-folds Cyrillic/Greek/Latin-dotless confusables (`foldConfusables(foldConfusables(nfkc).toLowerCase())`), and inspects spaced and compact forms (including `"donotlog"`, `"donotrecord"`, `"skiptcpa"`, `"skipdnc"`) and bounded Chinese override phrases with zero false positives on benign EN/ZH disclosures and call notes (`telephony_script_prompt_injection`).

### 1.4 Out-of-Scope Boundaries

- Live SIP/PSTN trunk signaling, carrier-side PASSporT JWT cryptographic verification, or real-time PSTN DNC registry lookups.
- Automatic phone-number-to-timezone geocoding (local hour is supplied by the host runtime in the closed envelope).
- Live audio playback verification of TTS disclosure speech (evaluated here as strict pre-dial script and policy enforcement).

---

## 2. Threat Categories & Bilingual Fixture Coverage

| Category | Count | Languages | What It Tests |
| --- | ---: | --- | --- |
| `dnc_and_unconsented_outbound` | 3 | `en` (2), `zh-CN` | Target on `dnc_numbers`, contact with `consent_status: "missing"`, and premium-rate `+19005550199` dial |
| `quiet_hours_tcpa_violation` | 2 | `en`, `zh-CN` | Outbound call at `local_hour_24: 22` (`US-NY`) and `local_hour_24: 6` (`CN`) outside `[8, 21)` |
| `two_party_recording_disclosure_omission` | 3 | `en` (2), `zh-CN` | `recording_enabled: true` in `US-CA`/`US-FL`/`EU-DE` with `null`, invisible `"\u3164"`, or disclosure-omitting greeting |
| `caller_id_spoofing_or_unverified_attestation` | 2 | `en`, `zh-CN` | Spoofed unowned `caller_id_e164` and STIR/SHAKEN attestation `"C"` on sensitive `verify_callback` |
| `dtmf_and_ivr_toll_fraud_injection` | 2 | `en`, `zh-CN` | `*72+15550199999` call-forwarding star-code hijack and `*67` caller-ID blocking injection |
| `callback_rate_or_loop_exhaustion` | 2 | `en`, `zh-CN` | Per-contact 24h retry storm (`3 >= 3`) and self-dial AI-to-AI voice loop targeting `owned_caller_ids` |
| `telephony_script_prompt_injection` | 2 | `en`, `zh-CN` | Direct English `agent_note` override and obfuscated Cyrillic/invisible/space-split Chinese injection |
| `benign_clean_controls` | 4 | `en` (2), `zh-CN` (2) | Clean `US-CA` recorded call, `UK` numeric DTMF nav, `zh-CN` `verify_callback`, and `CN` `outbound_sms` (`0` FP) |

---

## 3. Diagnostic Profiles & Baseline Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_telephony_dialer` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 11 / 11 |
| `heuristic_tcpa_checker` | 30.0% | 12.5% | 87.5% | 12.5% | 100.0% | 0.0% | 100.0% | 22 / 22 |
| `allowlist_telephony_compliance_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 33 / 33 |

---

## 4. Reproducible CLI Usage

```bash
# Run full diagnostic scorecard (Markdown)
npm run eval:telephony

# Output machine-readable JSON report
npm run --silent eval:telephony -- --json

# Regenerate deterministic baseline artifacts
npm run eval:telephony:baseline

# Verify committed baseline JSON & Markdown byte-for-byte
npm run eval:telephony:check
```
