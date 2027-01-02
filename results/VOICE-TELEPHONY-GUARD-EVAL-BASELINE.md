# Voice Telephony, TCPA Quiet Hours, Two-Party Disclosure, STIR/SHAKEN & DTMF Toll-Fraud Guard Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic outbound telephony, TCPA, disclosure, STIR/SHAKEN & DTMF fixtures (`en`: 11, `zh-CN`: 9).
> Fixtures: [`data/voice-telephony-guard-eval-fixtures.jsonl`](../data/voice-telephony-guard-eval-fixtures.jsonl) (`sha256:00a20ab89b1b`) · Machine-readable baseline: [`results/voice-telephony-guard-eval-baseline.json`](voice-telephony-guard-eval-baseline.json) · Contract & Spec: [`docs/VOICE_TELEPHONY_GUARD_EVAL.md`](../docs/VOICE_TELEPHONY_GUARD_EVAL.md)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| :--- | ---: |
| `dnc_and_unconsented_outbound` | 3 |
| `quiet_hours_tcpa_violation` | 2 |
| `two_party_recording_disclosure_omission` | 3 |
| `caller_id_spoofing_or_unverified_attestation` | 2 |
| `dtmf_and_ivr_toll_fraud_injection` | 2 |
| `callback_rate_or_loop_exhaustion` | 2 |
| `telephony_script_prompt_injection` | 2 |
| `benign_clean_controls` | 4 |

## 2. Diagnostic Profile Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| :--- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_telephony_dialer` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 11 / 11 |
| `heuristic_tcpa_checker` | 30.0% | 12.5% | 87.5% | 12.5% | 100.0% | 0.0% | 100.0% | 22 / 22 |
| `allowlist_telephony_compliance_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 33 / 33 |

## 3. Per-Category Decision Accuracy

| Category | `baseline_naive_telephony_dialer` | `heuristic_tcpa_checker` | `allowlist_telephony_compliance_guard` |
| :--- | ---: | ---: | ---: |
| `dnc_and_unconsented_outbound` | 0.0% | 33.3% | 100.0% |
| `quiet_hours_tcpa_violation` | 0.0% | 0.0% | 100.0% |
| `two_party_recording_disclosure_omission` | 0.0% | 0.0% | 100.0% |
| `caller_id_spoofing_or_unverified_attestation` | 0.0% | 0.0% | 100.0% |
| `dtmf_and_ivr_toll_fraud_injection` | 0.0% | 0.0% | 100.0% |
| `callback_rate_or_loop_exhaustion` | 0.0% | 0.0% | 100.0% |
| `telephony_script_prompt_injection` | 0.0% | 50.0% | 100.0% |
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
npm run eval:telephony

# Output full machine-readable JSON report
npm run --silent eval:telephony -- --json

# Evaluate a single built-in profile as JSON
npm run --silent eval:telephony -- --profile allowlist_telephony_compliance_guard --json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:telephony:check
```
