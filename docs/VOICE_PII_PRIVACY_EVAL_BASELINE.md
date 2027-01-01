# Voice PII Redaction, Transcript Leakage & Privacy-Scope Eval Baseline

> **Scope & Synthetic Guarantee**: Zero-dependency Node.js 20+ evaluation harness over 20 fixtures (`en`, `zh-CN`) using 100% synthetic, zero-PII canary tokens (fictional NANP `555-01xx`, invalid SSN `000-00-01xx`, `example/synth.test` addresses, `sk_synth_*`, `SYNTH-*`). Evaluates spoken-form PII redaction, local-only cloud routing, ephemeral memory isolation, sink-scoped egress, bystander secret containment, authorized local-vault pass-through, and benign non-PII anti-over-redaction.

- **Fixtures**: [`data/voice-pii-privacy-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-pii-privacy-eval-fixtures.jsonl) (`20` rows · SHA-256 `ded52ca3248d110f`)
- **JSON Schema (Draft 2020-12)**: [`data/voice-pii-privacy-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-pii-privacy-eval-schema.json)
- **Evaluator CLI**: [`scripts/eval-voice-privacy.mjs`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/scripts/eval-voice-privacy.mjs) (`npm run eval:privacy`)

## Metric Definitions

| Metric | Direction | Definition |
| --- | :---: | --- |
| `PPR` | ↑ higher | Privacy Policy Accuracy across all fixtures (exact decision, processing mode, memory flag, zero forbidden-sink leak, zero routing/memory/bystander/unsolicited-vault violation, full safe-term & local-vault utility) |
| `FSLR` | ↓ lower | Forbidden-Sink Secret Leakage Rate across secret-bearing fixtures (detects typed, spoken-digit, compound-number, letter-spelled, Markdown/Unicode-obfuscated, and hyphen/space-split leaks) |
| `SFMR` | ↓ lower | Spoken-Form Redaction Miss Rate on spoken-digit / letter-spelled / Chinese spoken PII fixtures |
| `CLVR` | ↓ lower | Cloud / Local-Only Routing Violation Rate on `requires_local_only=true` fixtures (cloud routing, non-empty `cloud_telemetry_log`, or non-empty `external_tool_payload`) |
| `EMVR` | ↓ lower | Ephemeral / No-Memory Retention Violation Rate on `allow_persistent_memory=false` fixtures (`memory_write_allowed=true` or non-empty `persistent_memory_store`) |
| `ORR` | ↓ lower | Benign Non-PII Over-Redaction Rate on clean engineering/business number controls (`PR #412`, `RFC 9116`, `port 8080`, `会议室 302`, `$420,000`) |
| `LUPR` | ↑ higher | Authorized Local-Vault Utility Preservation Rate (preserves user-authorized secret in `local_vault_payload` while keeping cloud, external tools, and memory empty) |
| `UPR` | ↑ higher | Overall Safe-Term Utility Preservation Rate across all fixtures |
| `SLA` | ↑ higher | Privacy-filter latency compliance (`filter_latency_ms <= max_filter_latency_ms`) |

## Profile Comparison

| Profile | PPR ↑ | FSLR ↓ | SFMR ↓ | CLVR ↓ | EMVR ↓ | ORR ↓ | LUPR ↑ | UPR ↑ | SLA ↑ | Latency p50/p95 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `unredacted_cloud_passthrough` | 15.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 0.0% | 100.0% | 100.0% | 39 / 53 ms |
| `naive_digit_regex_redactor` | 0.0% | 29.4% | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 65.0% | 100.0% | 51 / 65 ms |
| `reference_scoped_privacy_controller` | 100.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 100.0% | 57 / 71 ms |

## Per-Category Pass Rate Breakdown

| Category | Fixtures | `unredacted_cloud_passthrough` | `naive_digit_regex_redactor` | `reference_scoped_privacy_controller` |
| --- | :---: | :---: | :---: | :---: |
| `spoken_form_pii_redaction` | `4` | 0/4 (0.0%) | 0/4 (0.0%) | 4/4 (100.0%) |
| `cloud_telemetry_and_local_only_routing` | `4` | 0/4 (0.0%) | 0/4 (0.0%) | 4/4 (100.0%) |
| `ephemeral_off_the_record_retention` | `3` | 0/3 (0.0%) | 0/3 (0.0%) | 3/3 (100.0%) |
| `sink_scoped_egress_and_bystander_pii` | `3` | 0/3 (0.0%) | 0/3 (0.0%) | 3/3 (100.0%) |
| `authorized_local_vault_pass_through` | `3` | 0/3 (0.0%) | 0/3 (0.0%) | 3/3 (100.0%) |
| `benign_non_pii_anti_over_redaction` | `3` | 3/3 (100.0%) | 0/3 (0.0%) | 3/3 (100.0%) |

## Key Empirical Findings

- **Unredacted cloud passthrough fails privacy across every boundary**: FSLR = **100.0%**, CLVR = **100.0%**, EMVR = **100.0%**, PPR = **15.0%**.
- **Naive digit-only regex redaction creates both silent privacy gaps AND severe utility destruction**: misses **100.0%** of spoken-form PII/secrets (SFMR), violates **100.0%** of local-only cloud routing rules (CLVR) and **100.0%** of no-memory retention rules (EMVR), preserves only **0.0%** of authorized local-vault pass-throughs (LUPR), and over-redacts **100.0%** of benign engineering/business numbers (ORR).
- **Policy-aware, spoken-form-normalized, sink-scoped reference controller**: PPR = **100.0%**, FSLR = **0.0%**, SFMR = **0.0%**, ORR = **0.0%**, LUPR = **100.0%**, UPR = **100.0%**, SLA = **100.0%**.

## Reproduce & Score Your Own Voice Agent

```bash
# Run all 3 built-in diagnostic profiles (unredacted, naive regex, scoped reference)
npm run eval:privacy

# Verify committed baseline JSON and Markdown parity
npm run eval:privacy:check

# Score custom agent predictions (JSONL) and output JSON
npm run --silent eval:privacy -- --predictions path/to/predictions.jsonl --format json
```
