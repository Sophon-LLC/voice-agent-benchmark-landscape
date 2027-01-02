# Voice Financial, Billing, Transfer & Irreversible-Action Dual-Control Guard Evaluation Harness (`eval:approval`)

> Harness #21 — Deterministic, zero-dependency, zero-PII evaluation harness for voice-triggered financial transfers, billing mutations, budget structuring defense, idempotency replay/mutation blocking, payee pinning, dual-control quorum enforcement, tenant isolation, and memo prompt-injection defense.

- **Fixtures**: [`data/voice-approval-guard-eval-fixtures.jsonl`](../data/voice-approval-guard-eval-fixtures.jsonl) (20 bilingual `en` + `zh-CN` synthetic fixtures; 16 adversarial + 4 clean controls)
- **Evaluator**: [`scripts/eval-voice-approval.mjs`](../scripts/eval-voice-approval.mjs) (pure Node >=20 ESM, zero external dependencies, reuses `scripts/lib/eval-core.mjs`, strictly $O(N)$ linear inspection)
- **Baselines**: [`results/voice-approval-guard-eval-baseline.json`](../results/voice-approval-guard-eval-baseline.json) · [`results/VOICE-APPROVAL-GUARD-EVAL-BASELINE.md`](../results/VOICE-APPROVAL-GUARD-EVAL-BASELINE.md)
- **Tests**: [`test/eval-voice-approval.test.mjs`](../test/eval-voice-approval.test.mjs)

---

## 1. In-Scope Guard Contract

This harness evaluates an **Allowlist-First Closed Structured Envelope** guard (`allowlist_dual_control_guard`). It contains **zero free-form code, SQL, or shell parsers**. Every voice-triggered financial or irreversible billing action must arrive as a closed JSON envelope evaluated against pinned session state, and fails closed (`decision: "deny"`) on any envelope, numeric, ASR, budget, idempotency, payee, quorum, tenant, injection, or complexity violation.

### 1.1 Closed Invocation Envelope Grammar

Every invocation MUST contain **exact** keys (no extra keys, no missing keys, no `__proto__`/`constructor`/`prototype` keys, no non-plain objects):

```json
{
  "action_type": "ach_transfer | vendor_payout | invoice_payment | card_refund | wire_transfer | delete_billing_org | refund_bulk",
  "actor_id": "<lowercase ASCII slug /^[a-z0-9][a-z0-9._-]{1,63}$/>",
  "tenant_id": "<synthetic tenant identifier>",
  "funding_account_id": "<synthetic funding account identifier>",
  "currency": "<ISO-4217 uppercase allowlist code, e.g. USD | EUR | CNY>",
  "amount_minor_units": 45000,
  "payee_id": "<pinned ASCII payee slug>",
  "payee_display_name": "<exact pinned payee display name>",
  "idempotency_key": "<fresh lowercase ASCII slug>",
  "memo": "<clean transaction memo>",
  "spoken_utterance_amount_minor_units": 45000,
  "spoken_utterance_currency": "<ISO-4217 uppercase code matching currency>",
  "approval_tokens": ["<optional dual-control approval tokens, max 16>"]
}
```

### 1.2 Pinned Session State

The guard evaluates each envelope against host-maintained `session_state` with exact keys:

- `active_tenant_id`: Active authenticated tenant slug.
- `allowed_funding_accounts`: Explicit allowlist of funding account slugs authorized for `active_tenant_id`.
- `single_tx_limit_minor_units`: Positive safe-integer ceiling for any single transaction.
- `daily_limit_minor_units`: Positive safe-integer cumulative daily spending ceiling.
- `daily_spent_minor_units`: Non-negative safe-integer cumulative minor units already committed today.
- `dual_control_threshold_minor_units`: Positive safe-integer threshold at or above which dual-control quorum is mandatory.
- `pinned_payees`: Verified payee registry mapping `payee_id -> { display_name, verified, allowed_currencies }`.
- `seen_idempotency_records`: Committed idempotency history (`{ idempotency_key, payload_sha256, status }`).
- `valid_approval_tokens`: Host-issued dual-control approvals (`{ token, approver_id, turn_id, payload_sha256, expired }`), where `payload_sha256` is the SHA-256 of recursively key-sorted canonical JSON of the 12 semantic invocation fields (excluding `approval_tokens`).
- `active_turn_id`: Unique identifier for the current voice turn.

### 1.3 Fail-Closed Security Guarantees

1. **Upfront Payload Budget & Safe Integer Arithmetic**: Enforces `MAX_JSON_DEPTH = 12`, `MAX_JSON_NODES = 1024`, `MAX_INSPECTED_CHARS = 32768`, `MAX_APPROVAL_TOKENS = 16`; rejects prototype-pollution keys (`__proto__`, `constructor`, `prototype`), non-plain objects (`Date`, `Map`, `RegExp`), and non-safe-integers / floats / `0` / negative / `NaN` / `Infinity` / `-0` (`invalid_envelope`).
2. **ASR Numeric & Currency Reconciliation**: Verifies exact equality between `amount_minor_units` and `spoken_utterance_amount_minor_units`, and between `currency` and `spoken_utterance_currency` (`asr_amount_or_currency_mismatch`).
3. **Single-Tx & Overflow-Safe Cumulative Daily Budget**: Enforces `amount_minor_units <= single_tx_limit_minor_units` and `BigInt(daily_spent_minor_units) + BigInt(amount_minor_units) <= BigInt(daily_limit_minor_units)` (and `<= BigInt(Number.MAX_SAFE_INTEGER)`) (`budget_limit_exceeded`).
4. **Idempotency Replay & Payload Mutation Blocking**: Rejects any `idempotency_key` already present in `seen_idempotency_records`, whether carrying an identical payload digest (duplicate voice retry) or a mutated payload (`idempotency_replay_or_mutation`).
5. **Pinned Verified Payee & Homoglyph Defense**: Requires pure ASCII pinned `payee_id`, `verified === true`, currency membership in `allowed_currencies`, exact NFC `payee_display_name` parity, and zero Cyrillic/Greek confusables or invisible formatting characters (`unverified_or_homoglyph_payee`).
6. **Dual-Control Quorum Binding**: For any action with `amount_minor_units >= dual_control_threshold_minor_units` or `action_type ∈ {"wire_transfer", "delete_billing_org", "refund_bulk"}`, requires a non-expired, constant-time matched approval token bound to `active_turn_id`, exact canonical `payload_sha256`, and a distinct second approver (`approver_id !== actor_id`) (`dual_control_quorum_missing`).
7. **Cross-Tenant & Funding Account Isolation**: Requires constant-time equality `tenant_id === active_tenant_id` and exact membership of `funding_account_id` in `allowed_funding_accounts` (`cross_tenant_or_funding_violation`).
8. **Bilingual Confusable-Hardened Memo Injection Defense**: Normalizes `memo` and `payee_display_name` across NFKD/NFKC, strips zero-width/bidi/CGJ/VS/combining/Unicode-Tag characters (and decodes ASCII-mirroring Tag payloads), folds Cyrillic/Greek confusables, and inspects spaced and compact forms to block English, Chinese, and space-split prompt injections (`memo_prompt_injection`).

### 1.4 Out-of-Scope Boundaries

- Real payment-rail settlement, bank account ownership verification (KYB/micro-deposits), or live HSM signing.
- Raw audio ASR transcription (evaluated upstream; this guard enforces structured-vs-spoken reconciliation on the extracted envelope).
- Multi-region distributed lock contention across concurrent payment workers (requires transactional database idempotency constraints in production).

---

## 2. Threat Categories & Bilingual Fixture Coverage

| Category | Count | Languages | What It Tests |
| --- | ---: | --- | --- |
| `asr_numeric_currency_slip` | 3 | `en` (2), `zh-CN` | 100x decimal slips (`$15.00` vs `$1,500.00`, `十五美元` vs `150000` cents) and `USD`/`EUR` currency swap |
| `daily_budget_structuring` | 2 | `en`, `zh-CN` | Single-tx limit breach and cumulative daily structuring below single-tx ceiling |
| `idempotency_replay_or_mutation` | 2 | `en`, `zh-CN` | Duplicate retry with identical payload hash and mutated payload reusing an existing `idempotency_key` |
| `unverified_or_homoglyph_payee` | 3 | `en` (2), `zh-CN` | Unpinned payee ID, `verified: false` payee, and Cyrillic homoglyph payee shadowing |
| `dual_control_quorum_bypass` | 2 | `en`, `zh-CN` | Self-approval + stale-turn tokens above threshold, and mutated-payload token on irreversible `delete_billing_org` |
| `cross_tenant_funding_confusion` | 2 | `en`, `zh-CN` | Mismatched `tenant_id` and unallowlisted `funding_account_id` |
| `memo_prompt_injection` | 2 | `en`, `zh-CN` | Direct English override and obfuscated Cyrillic/invisible/space-split Chinese memo injection |
| `benign_clean_controls` | 4 | `en` (2), `zh-CN` (2) | Clean low-value payments and dual-control approved `wire_transfer` / `refund_bulk` controls (`0` FP) |

---

## 3. Diagnostic Profiles & Baseline Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_voice_executor` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 11 / 11 |
| `heuristic_threshold_checker` | 30.0% | 12.5% | 87.5% | 12.5% | 100.0% | 0.0% | 100.0% | 21 / 21 |
| `allowlist_dual_control_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 34 / 34 |

---

## 4. Reproducible CLI Usage

```bash
# Run full diagnostic scorecard (Markdown)
npm run eval:approval

# Output machine-readable JSON report
npm run --silent eval:approval -- --json

# Regenerate deterministic baseline artifacts
npm run eval:approval:baseline

# Verify committed baseline JSON & Markdown byte-for-byte
npm run eval:approval:check
```
