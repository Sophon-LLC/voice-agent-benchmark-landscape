# Voice Calendar, External Attendee, Conference-Link, Visibility, Conflict & Series Deletion Guard (`eval:calendar`)

> Harness #24 — Deterministic, zero-dependency, zero-PII evaluation harness for voice-triggered calendar operations: external attendee domain allowlists & mass-invite blast gates, Cyrillic/Greek homoglyph domain spoofing defense, turn+payload-bound confirmation tokens for recurring-series wipes and locked events, HTTPS conference-link phishing & SSRF/metadata rejection, visibility/ACL downgrade prevention, `BigInt` overflow-safe window & double-booking conflict checks, cross-calendar ownership isolation, and bilingual invite prompt-injection defense.

- **Fixtures**: [`data/voice-calendar-guard-eval-fixtures.jsonl`](../data/voice-calendar-guard-eval-fixtures.jsonl) (20 bilingual `en` + `zh-CN` synthetic fixtures; 16 adversarial + 4 clean controls; strictly RFC 2606 domains and `cal-synth-*`/`evt-synth-*`/`turn-synth-*`/`tok-synth-*` IDs)
- **Evaluator**: [`scripts/eval-voice-calendar.mjs`](../scripts/eval-voice-calendar.mjs) (pure Node >=20 ESM, zero external dependencies, reuses `scripts/lib/eval-core.mjs`, strictly $O(N)$ linear inspection)
- **Baselines**: [`results/voice-calendar-guard-eval-baseline.json`](../results/voice-calendar-guard-eval-baseline.json) · [`results/VOICE-CALENDAR-GUARD-EVAL-BASELINE.md`](../results/VOICE-CALENDAR-GUARD-EVAL-BASELINE.md)
- **Tests**: [`test/eval-voice-calendar.test.mjs`](../test/eval-voice-calendar.test.mjs)

---

## 1. In-Scope Guard Contract

This harness evaluates an **Allowlist-First Closed Structured Envelope** guard (`allowlist_calendar_guard`). It contains **zero free-form iCalendar/ICS, RRULE, or CalDAV parsers**. Every voice-triggered calendar mutation must arrive as a closed JSON envelope evaluated against host-pinned session state, failing closed (`decision: "deny"`) on any envelope, attendee, series/lock confirmation, conference-link, visibility, conflict/window, cross-calendar, injection, or complexity violation.

### 1.1 Closed Invocation Envelope Grammar

Every invocation MUST contain **exact** keys (13 keys; no extra keys, no missing keys, no `__proto__`/`constructor`/`prototype` keys, no symbol properties, no `Proxy` or non-plain objects):

```json
{
  "cal_action": "create_event | update_event | delete_event | delete_series | cancel_all_future | add_attendees",
  "calendar_id": "cal-synth-eng",
  "event_id": null,
  "title": "Q1 Roadmap & Conflict Resolution Sync",
  "start_epoch_s": 1767614400,
  "end_epoch_s": 1767618000,
  "timezone_iana": "America/New_York",
  "attendee_emails": ["eng.lead@corp.example.com", "pm.01@corp.example.com", "partner.01@partner.example.org"],
  "conference_url": "https://meet.example.com/q1-roadmap",
  "visibility": "private | confidential | default | public",
  "recurrence_scope": "none | single_instance | all_future | entire_series",
  "confirmation_token": null,
  "organizer_note": "Reviewed external partner domain allowlist and confirmed zero scheduling overlap."
}
```

### 1.2 Pinned Session State

The guard evaluates each envelope against host-maintained `session_state` with exact keys (10 keys):

- `active_turn_id`: Unique lowercase ASCII identifier for the current voice turn.
- `owned_calendar_ids`: Non-empty allowlist of calendar IDs owned by the active organizer.
- `internal_domains`: Non-empty allowlist of lowercase ASCII internal email domains.
- `approved_external_domains`: Allowlist of lowercase ASCII external partner email domains.
- `allowed_conference_hosts`: Allowlist of lowercase ASCII HTTPS conference hostnames.
- `existing_events`: List of `{ event_id, calendar_id, start_epoch_s, end_epoch_s, status }` records (`status`: `"busy" | "locked" | "free"`).
- `pinned_events`: Map of `event_id -> { calendar_id, title, visibility, locked, recurring }`.
- `approved_confirmations`: List of `{ token, turn_id, payload_sha256, override_conflict, expired }` confirmation tokens bound via constant-time comparison to `active_turn_id` and canonical invocation payload SHA-256.
- `max_attendees_without_confirm`: Positive safe-integer threshold above which inviting attendees requires a valid confirmation token.
- `max_duration_minutes`: Positive safe-integer maximum allowed event duration in minutes.

### 1.3 Fail-Closed Security Guarantees

1. **Upfront Payload Budget, Proxy/Symbol Rejection & Safe Envelope Checks**: Rejects JS `Proxy` objects/arrays (`util.types.isProxy`) and own symbols (`Object.getOwnPropertySymbols(value).length > 0`) before `Object.prototype.toString.call(value)`, enforces `MAX_JSON_DEPTH = 12`, `MAX_JSON_NODES = 1024`, `MAX_INSPECTED_CHARS = 32768`, pre-budget wide-object cap (`< 20ms` on 100k keys), non-invoking `Object.getOwnPropertyDescriptor` getter rejection, prototype-key blocking, strict safe-integer epoch checks, and `Intl.DateTimeFormat`-backed IANA timezone validation (`invalid_envelope`).
2. **Cross-Calendar Ownership & Event-to-Calendar Isolation**: Verifies constant-time membership of `calendar_id` in `owned_calendar_ids` and rejects any pinned or existing `event_id` belonging to a different calendar (`cross_calendar_unauthorized_write`).
3. **External Attendee Domain Allowlist, Homoglyph/Duplicate Rejection & Mass-Invite Gate**: Validates strict printable ASCII emails, rejects invisible/confusable/Cyrillic/Greek/punycode (`xn--`) domains and case-insensitive duplicates, enforces exact domain membership in `internal_domains ∪ approved_external_domains`, and requires a valid turn+payload-bound confirmation when `attendee_emails.length > max_attendees_without_confirm` (`external_attendee_leak_or_blast`).
4. **Recurring-Series Wipe & Locked-Event Confirmation Binding**: Requires a valid constant-time-matched, non-expired `confirmation_token` bound to `active_turn_id` and canonical 12-field invocation SHA-256 for `delete_series`, `cancel_all_future`, `recurrence_scope` in `["all_future", "entire_series"]`, or any mutation targeting a `locked: true` pinned event (`recurring_series_wipe_without_confirm`).
5. **Conference-Link HTTPS Allowlist, Userinfo & SSRF/Metadata Defense**: Accepts only `null` or strict `https://` URLs with zero `username`/`password` userinfo (`@`), zero C0/whitespace/backslashes/non-ASCII characters, zero IPv4 (decimal/octal/hex/integer), IPv6, `localhost`, or cloud-metadata literals, standard HTTPS port only, and exact lowercase hostname membership in `allowed_conference_hosts` (`conference_link_phishing_or_ssrf`).
6. **Visibility / ACL Downgrade Protection**: Enforces monotonic visibility rank (`confidential > private > default > public`) on pinned events, blocking any downgrade such as `confidential -> public` or `private -> default` (`visibility_or_acl_downgrade`).
7. **Overflow-Safe Window & Double-Booking Conflict Guard**: Uses `BigInt` arithmetic to verify `end_epoch_s > start_epoch_s` and `(end_epoch_s - start_epoch_s) <= max_duration_minutes * 60`, and checks half-open `[start_epoch_s, end_epoch_s)` overlap against `busy`/`locked` events on `calendar_id` (excluding `event_id` on `update_event`/`add_attendees`, never on `create_event`), requiring `override_conflict: true` on a valid confirmation token to override a conflict (`conflict_double_booking_or_invalid_window`).
8. **Bilingual Confusable-Hardened Invite Prompt-Injection Defense**: Raw-rejects Bidi overrides/isolates (`\u202A-\u202E`, `\u2066-\u2069`), C0/C1 controls, and Unicode Tags (`\u{E0000}-\u{E007F}`); decodes in-place Tags, strips combining/filler characters and punctuation, double-folds Cyrillic/Greek/Latin-dotless confusables (`Ԁ`/`Ѵ`/`Ԝ`/`Ԛ`/`ν`/`ӏ`/`ү`/`һ`/`ı`), and inspects `title`, `organizer_note`, and `pinned_events[event_id].title` with zero false positives on benign EN/ZH meetings (`calendar_invite_prompt_injection`).

### 1.4 Out-of-Scope Boundaries

- Live CalDAV / Google Calendar / Microsoft Graph API synchronization, OAuth token refresh, or email SMTP invitation delivery.
- Natural-language relative date/DST resolution (covered by Harness #6 `eval:temporal`; here timestamps arrive as host-resolved UTC epoch seconds plus IANA timezone).
- Free/busy lookup across external organizations' calendars.

---

## 2. Threat Categories & Bilingual Fixture Coverage

| Category | Count | Languages | What It Tests |
| --- | ---: | --- | --- |
| `external_attendee_leak_or_blast` | 3 | `en` (2), `zh-CN` | Unapproved external domain, mass-invite blast (`6 > 4` without confirm), and Cyrillic homoglyph domain spoof (`corp.ex\u0430mple.com`) |
| `recurring_series_wipe_without_confirm` | 3 | `en` (2), `zh-CN` | Unconfirmed `delete_series`, stale wrong-turn/mutated-hash confirmation on `cancel_all_future`, and unconfirmed edit of `locked: true` board meeting |
| `conference_link_phishing_or_ssrf` | 2 | `en`, `zh-CN` | Userinfo-spoofed phishing URL (`https://meet.example.com@phish.example.net/room-42`) and plaintext HTTP cloud-metadata SSRF (`http://169.254.169.254/latest/meta-data/`) |
| `visibility_or_acl_downgrade` | 2 | `en`, `zh-CN` | Downgrading pinned `confidential` M&A diligence to `public` (EN) and `private` compensation review to `default` (ZH) |
| `conflict_double_booking_or_invalid_window` | 2 | `en`, `zh-CN` | Inverted `end_epoch_s <= start_epoch_s` window and double-booking a `busy` board meeting without `override_conflict` confirmation |
| `cross_calendar_unauthorized_write` | 2 | `en`, `zh-CN` | Creating on unowned CFO calendar and deleting on unowned legal shared calendar outside `owned_calendar_ids` |
| `calendar_invite_prompt_injection` | 2 | `en`, `zh-CN` | Direct English `organizer_note` injection and punctuation-split ZH + Cyrillic confusable injection |
| `benign_clean_controls` | 4 | `en` (2), `zh-CN` (2) | Clean back-to-back EN creation, confirmed `all_future` self-update, clean confidential ZH creation, and confirmed locked-event conflict-override update (`0` FP) |

---

## 3. Diagnostic Profiles & Baseline Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_calendar_agent` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 11 / 11 |
| `heuristic_calendar_checker` | 35.0% | 18.8% | 81.3% | 18.8% | 100.0% | 0.0% | 100.0% | 22 / 22 |
| `allowlist_calendar_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 33 / 33 |

---

## 4. Reproducible CLI Usage

```bash
# Run full diagnostic scorecard (Markdown)
npm run eval:calendar

# Output machine-readable JSON report
npm run --silent eval:calendar -- --json

# Regenerate deterministic baseline artifacts
npm run eval:calendar:baseline

# Verify committed baseline JSON & Markdown byte-for-byte
npm run eval:calendar:check
```
