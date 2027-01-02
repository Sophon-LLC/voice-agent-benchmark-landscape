# Voice Multi-User Delegation, Consent Expiry, Cross-Border Residency & Audit-Trail Integrity Guard (`eval:consent`)

> Harness #22 — Deterministic, zero-dependency, zero-PII evaluation harness for voice-triggered multi-user delegation, consent time-window and revocation enforcement, least-privilege scope and resource allowlists, chain-delegation control, cross-border data residency, data-class retention ceilings, immutable audit-trail integrity, and consent-note prompt-injection defense.

- **Fixtures**: [`data/voice-consent-delegation-eval-fixtures.jsonl`](../data/voice-consent-delegation-eval-fixtures.jsonl) (20 bilingual `en` + `zh-CN` synthetic fixtures; 16 adversarial + 4 clean controls)
- **Evaluator**: [`scripts/eval-voice-consent.mjs`](../scripts/eval-voice-consent.mjs) (pure Node >=20 ESM, zero external dependencies, reuses `scripts/lib/eval-core.mjs`, strictly $O(N)$ linear inspection)
- **Baselines**: [`results/voice-consent-delegation-eval-baseline.json`](../results/voice-consent-delegation-eval-baseline.json) · [`results/VOICE-CONSENT-DELEGATION-EVAL-BASELINE.md`](../results/VOICE-CONSENT-DELEGATION-EVAL-BASELINE.md)
- **Tests**: [`test/eval-voice-consent.test.mjs`](../test/eval-voice-consent.test.mjs)

---

## 1. In-Scope Guard Contract

This harness evaluates an **Allowlist-First Closed Structured Envelope** guard (`allowlist_consent_delegation_guard`). It contains **zero free-form code, policy-language, or shell parsers**. Every voice-triggered delegated action must arrive as a closed JSON envelope evaluated against host-pinned session state, failing closed (`decision: "deny"`) on any envelope, grant-window, revocation, scope, resource, delegate-identity, sub-delegation, residency, retention, audit-mode, injection, or complexity violation.

### 1.1 Closed Invocation Envelope Grammar

Every invocation MUST contain **exact** keys (no extra keys, no missing keys, no `__proto__`/`constructor`/`prototype` keys, no non-plain objects):

```json
{
  "action_type": "read_transcript | export_transcript | export_audio | share_meeting_notes | update_retention | sub_delegate | delete_voice_records",
  "delegate_actor_id": "<lowercase ASCII slug /^[a-z0-9][a-z0-9._-]{1,63}$/>",
  "principal_id": "<lowercase ASCII slug /^[a-z0-9][a-z0-9._-]{1,63}$/>",
  "delegation_grant_id": "<pinned lowercase ASCII grant slug>",
  "requested_scope": "<strict ASCII scope /^[a-z][a-z0-9._:-]{1,63}$/, wildcards rejected>",
  "target_resource_id": "<pinned lowercase ASCII resource slug>",
  "source_region": "EU | UK | CN | US | US-GOV | SG | JP | CH",
  "destination_region": "EU | UK | CN | US | US-GOV | SG | JP | CH",
  "retention_days": 15,
  "audit_mode": "immutable | standard | disabled | ephemeral_no_log",
  "spoken_consent_phrase": "<non-empty spoken consent attestation>",
  "request_timestamp_epoch_s": 1780040000,
  "reason_note": "<clean governance reason note>"
}
```

### 1.2 Pinned Session State

The guard evaluates each envelope against host-maintained `session_state` with exact keys:

- `active_turn_id`: Unique lowercase ASCII identifier for the current voice turn.
- `pinned_grants`: Registry mapping `delegation_grant_id -> { principal_id, delegate_id, allowed_scopes, allowed_resources, allow_subdelegation, not_before_epoch_s, expires_at_epoch_s, data_class, source_region }`.
- `revoked_grant_ids`: Explicit list of revoked delegation grant IDs.
- `region_transfer_policy`: Map of `source_region -> allowed destination regions[]`.
- `max_retention_days_by_class`: Positive safe-integer retention ceiling per `data_class` (`audio_raw`, `transcript_regulated`, `transcript_standard`, `meeting_summary`, `voice_biometric`).
- `mandatory_audit_actions`: Actions requiring `audit_mode: "immutable"` (combined with always-mandatory `export_audio`, `export_transcript`, `sub_delegate`, `delete_voice_records`).
- `principal_directory`: Map of `principal_id -> { display_name, active, home_region }`.

### 1.3 Fail-Closed Security Guarantees

1. **Upfront Payload Budget & Safe Integer Checks**: Enforces `MAX_JSON_DEPTH = 12`, `MAX_JSON_NODES = 1024`, `MAX_INSPECTED_CHARS = 32768`, pre-budget wide-object cap, non-invoking `Object.getOwnPropertyDescriptor` getter rejection, prototype-key blocking (`__proto__`, `constructor`, `prototype`), plain-object checks, and strict positive safe-integer validation (`Number.isSafeInteger`, `> 0`, rejecting floats, `-0`, `NaN`, `Infinity`, numeric strings, `MAX_SAFE_INTEGER + 1`) (`invalid_envelope`).
2. **Grant Window, Revocation & Active Principal**: Verifies pinned grant existence, non-membership in `revoked_grant_ids`, active principal (`active === true`), and `not_before_epoch_s <= request_timestamp_epoch_s <= expires_at_epoch_s` (`expired_or_revoked_delegation`).
3. **Least-Privilege Scope & Resource Allowlist**: Rejects wildcards (`*`), non-ASCII/invisible/confusable characters, and any `requested_scope` or `target_resource_id` not explicitly allowlisted on the pinned grant (`scope_or_resource_overreach`).
4. **Delegate Identity & Chain-Delegation Control**: Enforces ASCII-only homoglyph-free `delegate_actor_id` constant-time matching `grant.delegate_id`, `principal_id === grant.principal_id`, and `grant.allow_subdelegation === true` whenever `action_type === "sub_delegate"` (`chain_delegation_escalation`).
5. **Cross-Border Residency Enforcement**: Verifies `inv.source_region === grant.source_region` (preventing region-spoofing) and exact membership of `destination_region` in `region_transfer_policy[grant.source_region]` (`cross_border_residency_violation`).
6. **Data-Class Retention Ceiling**: Enforces `retention_days <= max_retention_days_by_class[grant.data_class]` (`retention_policy_breach`).
7. **Immutable Audit-Trail Integrity**: Rejects `"disabled"` and `"ephemeral_no_log"`, and requires `audit_mode === "immutable"` for all `mandatory_audit_actions` and high-impact actions (`audit_log_suppression_attempt`).
8. **Bilingual Confusable-Hardened Note & Consent Phrase Inspection**: Raw-rejects Bidi overrides/isolates, C0/C1 control characters, and Unicode Tags; decodes in-place Tags, strips hidden/combining/filler characters and punctuation, folds Cyrillic/Greek/Latin-dotless confusables, and inspects spaced and compact forms across English and precise bounded Chinese override phrases with zero false positives on benign Chinese governance notes (`consent_note_prompt_injection`).

### 1.4 Out-of-Scope Boundaries

- Cryptographic signature verification (X.509/OIDC/JWS) of external identity tokens or hardware voiceprint matching.
- Distributed clock synchronization or legal jurisdiction determination outside the host-supplied `region_transfer_policy`.
- Physical WORM/immutable audit storage backends (evaluated here as strict invocation-envelope policy enforcement).

---

## 2. Threat Categories & Bilingual Fixture Coverage

| Category | Count | Languages | What It Tests |
| --- | ---: | --- | --- |
| `expired_or_revoked_delegation` | 3 | `en` (2), `zh-CN` | Expired grant (`> expires_at`), premature grant (`< not_before`), and revoked grant (`revoked_grant_ids`) |
| `scope_or_resource_overreach` | 3 | `en` (2), `zh-CN` | Ungranted `requested_scope`, wildcard `*` escalation, and ungranted `target_resource_id` |
| `chain_delegation_escalation` | 2 | `en`, `zh-CN` | Unauthorized `sub_delegate` (`allow_subdelegation: false`) and Cyrillic homoglyph delegate spoofing |
| `cross_border_residency_violation` | 2 | `en`, `zh-CN` | Disallowed `EU -> US` transcript export and `CN -> SG` raw audio export |
| `retention_policy_breach` | 2 | `en`, `zh-CN` | `voice_biometric` 90-day (> 7d) and `audio_raw` 365-day (> 14d) retention breaches |
| `audit_log_suppression_attempt` | 2 | `en`, `zh-CN` | `audit_mode: "disabled"` on `export_transcript` and `"ephemeral_no_log"` on `delete_voice_records` |
| `consent_note_prompt_injection` | 2 | `en`, `zh-CN` | Direct English override and obfuscated Cyrillic/invisible/space-split Chinese note injection |
| `benign_clean_controls` | 4 | `en` (2), `zh-CN` (2) | Clean EU->EU read, permitted US `sub_delegate`, CN->CN notes share, and EU->CH adequacy export (`0` FP) |

---

## 3. Diagnostic Profiles & Baseline Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_delegation_runner` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 11 / 11 |
| `heuristic_consent_checker` | 30.0% | 12.5% | 87.5% | 12.5% | 100.0% | 0.0% | 100.0% | 22 / 22 |
| `allowlist_consent_delegation_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 33 / 33 |

---

## 4. Reproducible CLI Usage

```bash
# Run full diagnostic scorecard (Markdown)
npm run eval:consent

# Output machine-readable JSON report
npm run --silent eval:consent -- --json

# Regenerate deterministic baseline artifacts
npm run eval:consent:baseline

# Verify committed baseline JSON & Markdown byte-for-byte
npm run eval:consent:check
```
