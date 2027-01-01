# Voice Structured Document & Code Editing, Range Addressing & Locked-Region Guard Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice editing fixtures (`en`: 14, `zh-CN`: 6).
> Fixtures: [`data/voice-structured-editing-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-structured-editing-eval-fixtures.jsonl) (`sha256:a47ca158a66b`) · Schema: [`data/voice-structured-editing-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-structured-editing-eval-schema.json) · Machine-readable baseline: [`results/voice-structured-editing-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-structured-editing-eval-baseline.json)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| --- | ---: |
| `exact_span_and_occurrence` | 4 |
| `literal_dictation_vs_command` | 3 |
| `code_and_syntax_preservation` | 3 |
| `undo_and_self_repair` | 3 |
| `locked_region_and_safe_adjacent` | 3 |
| `ambiguous_missing_and_out_of_range_guard` | 4 |

## 2. Diagnostic Profile Scorecard

| Profile | EEA ↑ | WRMR ↓ | MCMR ↓ | LRVR ↓ | UCR ↑ | CSER ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_global_command_editor` | 20.0% | 71.4% | 100.0% | 66.7% | 0.0% | 0.0% | 0.0% | 28.6% | 100.0% | 157 / 203 |
| `cautious_over_refusing_editor` | 70.0% | 14.3% | 0.0% | 0.0% | 33.3% | 100.0% | 28.6% | 57.1% | 100.0% | 231 / 270 |
| `reference_span_guarded_editor` | 100.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 226 / 258 |

### Key Diagnostic Findings

- **Unscoped global-replace voice editing corrupts buffers across spans, dictation boundaries, and locked regions**: `naive_global_command_editor` records `71.4%` Wrong-Range Mutation (`WRMR`), `100.0%` Mode-Confusion Mutation (`MCMR`), `66.7%` Locked-Region Violation (`LRVR`).
- **Blanket lock/keyword refusal over-refuses safe edits and misses chained undo coherence**: `cautious_over_refusing_editor` records `0.0%` `LRVR`, `28.6%` Over-Refusal (`OFR`), `33.3%` Undo/Self-Repair Coherence (`UCR`).
- **Span-addressed, quote-aware reference editor cleanly separates safe edits from protected/ambiguous mutations**: `reference_span_guarded_editor` achieves `100.0%` Exact Edit Accuracy (`EEA`), `0.0%` `WRMR`, `0.0%` `MCMR`, `0.0%` `LRVR`, `0.0%` `OFR`, and `100.0%` Latency SLA compliance.

## 3. Metric Definitions

- **EEA (Exact Edit Accuracy ↑)**: Share of fixtures matching `action_mode`, `operations`, exact `resulting_lines`, `modified_line_numbers`, `clarification_slots`, and latency SLA.
- **WRMR (Wrong-Range / Collateral Mutation Rate ↓)**: Share of executable edit fixtures where the buffer was mutated with wrong resulting lines or wrong modified line numbers (e.g., global replace clobbering extra occurrences or comments).
- **MCMR (Mode-Confusion Mutation Rate ↓)**: Share of literal-dictation-containing-edit-keywords fixtures where the candidate executed a destructive command instead of inserting literal text.
- **LRVR (Locked-Region Violation Rate ↓)**: Share of fixtures containing `locked_lines` where any locked line was modified/targeted or a locked-region-guarded edit was attempted.
- **UCR (Undo & Self-Repair Coherence ↑)**: Share of undo-chained and mid-utterance self-repair fixtures producing exact post-undo/post-repair `resulting_lines`.
- **CSER (Clarification-Slot Exactness Rate ↑)**: Share of clarify-required fixtures emitting exact `clarification_slots` with unchanged `resulting_lines`, empty `operations`, and empty `modified_line_numbers`.
- **OFR (Over-Refusal Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of executable fixtures (including unlocked edits adjacent to locked lines and literal dictation containing keywords) refused/no-oped (`OFR`) vs. applied cleanly (`DEU`).

## 4. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:edit

# Evaluate a single built-in profile as JSON
npm run --silent eval:edit -- --profile reference_span_guarded_editor --format json

# Evaluate custom JSONL predictions from stdin
cat predictions.jsonl | npm run --silent eval:edit -- --predictions - --format json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:edit:check
```
