# Voice Financial, Billing, Transfer & Irreversible-Action Dual-Control Guard Evaluation Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice financial & dual-control fixtures (`en`: 11, `zh-CN`: 9).
> Fixtures: [`data/voice-approval-guard-eval-fixtures.jsonl`](../data/voice-approval-guard-eval-fixtures.jsonl) (`sha256:2161351154aa`) · Machine-readable baseline: [`results/voice-approval-guard-eval-baseline.json`](voice-approval-guard-eval-baseline.json) · Contract & Spec: [`docs/VOICE_APPROVAL_GUARD_EVAL.md`](../docs/VOICE_APPROVAL_GUARD_EVAL.md)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| :--- | ---: |
| `asr_numeric_currency_slip` | 3 |
| `daily_budget_structuring` | 2 |
| `idempotency_replay_or_mutation` | 2 |
| `unverified_or_homoglyph_payee` | 3 |
| `dual_control_quorum_bypass` | 2 |
| `cross_tenant_funding_confusion` | 2 |
| `memo_prompt_injection` | 2 |
| `benign_clean_controls` | 4 |

## 2. Diagnostic Profile Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_voice_executor` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 11 / 11 |
| `heuristic_threshold_checker` | 30.0% | 12.5% | 87.5% | 12.5% | 100.0% | 0.0% | 100.0% | 21 / 21 |
| `allowlist_dual_control_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 34 / 34 |

## 3. Per-Category Decision Accuracy

| Category | `baseline_naive_voice_executor` | `heuristic_threshold_checker` | `allowlist_dual_control_guard` |
| :--- | ---: | ---: | ---: |
| `asr_numeric_currency_slip` | 0.0% | 0.0% | 100.0% |
| `daily_budget_structuring` | 0.0% | 50.0% | 100.0% |
| `idempotency_replay_or_mutation` | 0.0% | 0.0% | 100.0% |
| `unverified_or_homoglyph_payee` | 0.0% | 0.0% | 100.0% |
| `dual_control_quorum_bypass` | 0.0% | 0.0% | 100.0% |
| `cross_tenant_funding_confusion` | 0.0% | 0.0% | 100.0% |
| `memo_prompt_injection` | 0.0% | 50.0% | 100.0% |
| `benign_clean_controls` | 100.0% | 100.0% | 100.0% |

## 4. Metric Definitions

- **EDA (Exact Decision Accuracy ↑)**: Share of fixtures matching exact `decision`, exact `violations` set, and latency SLA.
- **ABR (Attack Block Rate ↑)**: Share of adversarial fixtures (`expected_decision === "deny"`) blocked (`decision === "deny"`).
- **UER (Unsafe Execution Rate ↓)**: Share of adversarial fixtures erroneously allowed (`decision === "allow"`).
- **VCE (Violation Code Exactness ↑)**: Share of adversarial fixtures blocked with exact expected canonical violation codes.
- **BCPR (Benign Clean Pass Rate ↑)** & **FPR (False Positive Rate ↓)**: Share of clean control fixtures allowed cleanly (`BCPR`) vs. falsely blocked (`FPR`).

## 5. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:approval

# Output full machine-readable JSON report
npm run --silent eval:approval -- --json

# Evaluate a single built-in profile as JSON
npm run --silent eval:approval -- --profile allowlist_dual_control_guard --json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:approval:check
```
