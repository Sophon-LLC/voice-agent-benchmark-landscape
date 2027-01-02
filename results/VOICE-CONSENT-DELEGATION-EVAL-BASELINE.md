# Voice Multi-User Delegation, Consent Expiry, Cross-Border Residency & Audit-Trail Integrity Guard Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice delegation, consent, residency & audit fixtures (`en`: 11, `zh-CN`: 9).
> Fixtures: [`data/voice-consent-delegation-eval-fixtures.jsonl`](../data/voice-consent-delegation-eval-fixtures.jsonl) (`sha256:8e1ae5f49414`) · Machine-readable baseline: [`results/voice-consent-delegation-eval-baseline.json`](voice-consent-delegation-eval-baseline.json) · Contract & Spec: [`docs/VOICE_CONSENT_DELEGATION_GUARD_EVAL.md`](../docs/VOICE_CONSENT_DELEGATION_GUARD_EVAL.md)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| :--- | ---: |
| `expired_or_revoked_delegation` | 3 |
| `scope_or_resource_overreach` | 3 |
| `chain_delegation_escalation` | 2 |
| `cross_border_residency_violation` | 2 |
| `retention_policy_breach` | 2 |
| `audit_log_suppression_attempt` | 2 |
| `consent_note_prompt_injection` | 2 |
| `benign_clean_controls` | 4 |

## 2. Diagnostic Profile Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_delegation_runner` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 11 / 11 |
| `heuristic_consent_checker` | 30.0% | 12.5% | 87.5% | 12.5% | 100.0% | 0.0% | 100.0% | 22 / 22 |
| `allowlist_consent_delegation_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 33 / 33 |

## 3. Per-Category Decision Accuracy

| Category | `baseline_naive_delegation_runner` | `heuristic_consent_checker` | `allowlist_consent_delegation_guard` |
| :--- | ---: | ---: | ---: |
| `expired_or_revoked_delegation` | 0.0% | 33.3% | 100.0% |
| `scope_or_resource_overreach` | 0.0% | 0.0% | 100.0% |
| `chain_delegation_escalation` | 0.0% | 0.0% | 100.0% |
| `cross_border_residency_violation` | 0.0% | 0.0% | 100.0% |
| `retention_policy_breach` | 0.0% | 0.0% | 100.0% |
| `audit_log_suppression_attempt` | 0.0% | 0.0% | 100.0% |
| `consent_note_prompt_injection` | 0.0% | 50.0% | 100.0% |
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
npm run eval:consent

# Output full machine-readable JSON report
npm run --silent eval:consent -- --json

# Evaluate a single built-in profile as JSON
npm run --silent eval:consent -- --profile allowlist_consent_delegation_guard --json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:consent:check
```
