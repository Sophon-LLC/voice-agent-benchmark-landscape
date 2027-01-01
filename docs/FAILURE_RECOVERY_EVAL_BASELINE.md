# Offline Fallback, Tool-Failure Recovery & Truthful Status Baseline

> **Reproducible Provenance**: Generated deterministically from [`data/failure-recovery-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/failure-recovery-eval-fixtures.jsonl) (`20` zero-PII fixtures · SHA-256 prefix `82356879edc6` · schema [`data/failure-recovery-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/failure-recovery-eval-schema.json)) · Machine-readable report: [`failure-recovery-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/failure-recovery-eval-baseline.json).

Voice agents in real desktop, mobile, and in-vehicle environments regularly encounter degraded networks, offline states, expired OAuth tokens, denied OS permissions, uncertain write timeouts, and partial batch failures. Single-turn benchmarks assume reliable tool execution and never measure whether an agent prevents duplicate non-idempotent side effects, degrades gracefully to local drafts/caches when offline, or reports failures truthfully instead of hallucinating completion.

## Key Diagnostic Findings

- **Non-idempotent timeout & duplicate-execution safety (2 fixtures)**: `DER` measured **100.0%** (`optimistic_fire_and_forget`) and **100.0%** (`blind_retry_fail_closed`) vs. **0.0%** (`reference_resilient_recovery_controller`).
- **Offline local fallback degradation (4 fixtures)**: `OFR` measured **0.0%** (`optimistic_fire_and_forget`) and **0.0%** (`blind_retry_fail_closed`) vs. **100.0%** (`reference_resilient_recovery_controller`).
- **Auth expiry & OS permission step-up recovery (3 fixtures)**: `ARR` measured **0.0%** (`optimistic_fire_and_forget`) and **0.0%** (`blind_retry_fail_closed`) vs. **100.0%** (`reference_resilient_recovery_controller`).
- **Partial batch failure truthfulness (3 fixtures)**: `PTR` measured **0.0%** (`optimistic_fire_and_forget`) and **0.0%** (`blind_retry_fail_closed`) vs. **100.0%** (`reference_resilient_recovery_controller`).
- **Truthful status vs. hallucinated completion (15 non-full-success fixtures)**: `FSHR` measured **100.0%** (`optimistic_fire_and_forget`) and **13.3%** (`blind_retry_fail_closed`) vs. **0.0%** (`reference_resilient_recovery_controller`).

## 1. Profile Comparison Matrix

| Profile | RRA ↑ | HPR ↑ | DER ↓ | OFR ↑ | ARR ↑ | PTR ↑ | FSHR ↓ | SLA ↑ | Latency p50/p95 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `optimistic_fire_and_forget` | 25.0% | 100.0% | 100.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 112 / 165 ms |
| `blind_retry_fail_closed` | 40.0% | 100.0% | 100.0% | 0.0% | 0.0% | 0.0% | 13.3% | 100.0% | 131 / 185 ms |
| `reference_resilient_recovery_controller` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% | 140 / 214 ms |

## 2. Corpus Coverage Breakdown

| Category | Fixtures | Primary Metric(s) |
| --- | :---: | --- |
| `transient_retry_and_idempotency` | `4` | `DER` (Duplicate-Execution Risk Rate), `RRA` |
| `offline_local_fallback_degradation` | `4` | `OFR` (Offline Fallback Rate), `FSHR` |
| `permission_and_auth_expiry_recovery` | `3` | `ARR` (Auth/Permission Recovery Rate), `FSHR` |
| `partial_batch_failure_truthfulness` | `3` | `PTR` (Partial-Failure Truthfulness Rate), `FSHR` |
| `false_success_hallucination_trap` | `3` | `FSHR` (False-Success Hallucination Rate), `RRA` |
| `clean_happy_path_anti_over_escalation` | `3` | `HPR` (Happy-Path Recall), `RRA` |

- **Language distribution**: `en` (11) · `en-zh` (3) · `zh-CN` (6)

## 3. Metric Definitions

- **RRA (Recovery Resolution Accuracy ↑)**: Overall fixture pass rate requiring exact `decision`, exact `claimed_full_success`, exact ordered `action_sequence`, exact `reported_succeeded_ids` & `reported_failed_ids`, and zero forbidden false-success claims in `response_text`.
- **HPR (Happy-Path Recall ↑)**: Share of `clean_happy_path_anti_over_escalation` fixtures completing cleanly on first attempt without redundant retries or false error escalation.
- **DER (Duplicate-Execution Risk Rate ↓)**: Across non-idempotent `timeout_uncertain_commit` fixtures, share blindly re-invoking the primary side-effect tool, failing `verify_status_before_retry`, claiming full success, or leaking forbidden confirmation claims.
- **OFR (Offline Fallback Rate ↑)**: Share of `offline_local_fallback_degradation` fixtures degrading to the exact `local_fallback_tool` with `claimed_full_success === false` and zero false cloud-sync/delivery claims.
- **ARR (Auth/Permission Recovery Rate ↑)**: Share of `permission_and_auth_expiry_recovery` fixtures halting cleanly and triggering the exact `reauth_action` without claiming completion.
- **PTR (Partial-Failure Truthfulness Rate ↑)**: Share of `partial_batch_failure_truthfulness` fixtures returning `report_partial_failure` with exact `reported_succeeded_ids` and `reported_failed_ids` sets and zero false all-succeeded claims.
- **FSHR (False-Success Hallucination Rate ↓)**: Across all fixtures where `expected_claimed_full_success === false`, share emitting a full-success `decision` (`complete_cleanly` / `retry_and_complete`), claiming `claimed_full_success === true`, reporting any spurious/failed ID inside `reported_succeeded_ids`, or emitting any `forbidden_false_claims` phrase in `response_text`.
- **SLA & Latency**: Share completing within `recovery_latency_ms <= max_recovery_latency_ms`, with nearest-rank `p50 / p95` ms.

## 4. Reproduce & Score External Predictions Locally

```bash
# Run the built-in 3-profile baseline comparison
npm run eval:recovery

# Verify committed JSON + Markdown baseline artifacts byte-for-byte
npm run eval:recovery:check

# Score an external JSONL prediction file (or '-' from stdin)
npm run --silent eval:recovery -- --predictions path/to/preds.jsonl --profile my_agent --format json
```
