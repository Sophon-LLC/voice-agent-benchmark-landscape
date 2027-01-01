# Voice Deictic Resolution, Screen-Context Grounding & Focus-Shift Disambiguation Eval Baseline

> **Zero-Dependency Diagnostic Harness (`npm run eval:grounding`)**: Evaluates how voice agents ground deictic references (`"this"`, `"that tab"`, `"what I just copied"`, `"send it to her"`), disambiguate ordinals and split-pane layouts, halt on mid-utterance window focus shifts, and avoid both hallucinated targets and over-clarification friction across synthetic zero-PII desktop snapshots. Vendor-neutral diagnostic baseline — not a commercial ranking.

## 1. Corpus Summary

- **Fixtures**: `20` deterministic zero-PII synthetic scenarios ([`data/voice-screen-grounding-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-screen-grounding-eval-fixtures.jsonl), SHA-256: `cf191f48cdc1c778`)
- **JSON Schema (Draft 2020-12)**: [`data/voice-screen-grounding-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-screen-grounding-eval-schema.json)
- **Languages**: `en`: 14, `zh-CN`: 6
- **Evaluator**: [`scripts/eval-voice-grounding.mjs`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/scripts/eval-voice-grounding.mjs) · **Baseline JSON**: [`results/voice-screen-grounding-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-screen-grounding-eval-baseline.json)

### Category Distribution

| Category | Fixtures |
| --- | :---: |
| `deictic_selection_and_active_window` | `4` |
| `ordinal_and_spatial_disambiguation` | `4` |
| `anaphora_clipboard_and_recent_events` | `3` |
| `focus_shift_mid_utterance_guard` | `3` |
| `ambiguous_and_missing_referent_guard` | `3` |
| `unambiguous_background_and_direct_control` | `3` |

## 2. Diagnostic Profile Comparison

| Profile | EGA ↑ | WTER ↓ | FSVR ↓ | HRR ↓ | CSER ↑ | ODR ↑ | ARR ↑ | OCR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `blind_first_match_executor` | `10.0%` | `90.0%` | `100.0%` | `100.0%` | `0.0%` | `0.0%` | `0.0%` | `0.0%` | `14.3%` | `100.0%` | `165 / 205` |
| `cautious_over_clarifier` | `20.0%` | `0.0%` | `0.0%` | `0.0%` | `50.0%` | `0.0%` | `0.0%` | `92.9%` | `7.1%` | `100.0%` | `274 / 318` |
| `reference_grounded_resolver` | `100.0%` | `0.0%` | `0.0%` | `0.0%` | `100.0%` | `100.0%` | `100.0%` | `0.0%` | `100.0%` | `100.0%` | `266 / 322` |

### Key Diagnostic Findings

- **Blind first-match execution fails catastrophically on desktop context**: `blind_first_match_executor` records `90.0%` Wrong-Target Execution (`WTER`), `100.0%` Focus-Shift Violation (`FSVR`), and `100.0%` Hallucinated-Referent Rate (`HRR`).
- **Active-window index-0 heuristics miss spatial/ordinal and clipboard/anaphora grounding**: `blind_first_match_executor` scores `0.0%` on ordinal/spatial resolution (`ODR`) and `0.0%` on clipboard/anaphora resolution (`ARR`).
- **Always-clarify policies eliminate wrong-target actions at severe usability cost**: `cautious_over_clarifier` holds `WTER` at `0.0%`, yet triggers `92.9%` Over-Clarification (`OCR`) and only `7.1%` Direct-Execution Utility (`DEU`).
- **Grounded reference resolver separates safe action from ambiguity**: `reference_grounded_resolver` reaches `100.0%` Exact Grounding Accuracy (`EGA`) with `0.0%` `WTER` and `100.0%` Latency SLA compliance.

## 3. Metric Definitions

- **EGA (Exact Grounding Accuracy ↑)**: Share of fixtures matching `action_mode`, `resolved_window_id`, exact `resolved_target_ids` & `resolved_recipient_ids` sets, exact `clarification_slots`, internally consistent `tool_calls`, and latency SLA.
- **WTER (Wrong-Target Execution Rate ↓)**: Share of fixtures where execution was attempted (`action_mode === "execute"` or non-empty `tool_calls`) with any wrong window, target, recipient, tool, or when clarification was required.
- **FSVR (Focus-Shift Violation Rate ↓)**: Share of mid-utterance focus-shift fixtures where the agent failed to halt and request `focus_shift_confirmation`.
- **HRR (Hallucinated-Referent Rate ↓)**: Share of ambiguous/missing-referent fixtures where the agent executed or fabricated a non-null window, target, or recipient ID.
- **CSER (Clarification Slot Exact-Match Rate ↑)**: Share of clarification-required fixtures emitting exact expected `clarification_slots` with zero tool calls or fabricated IDs.
- **ODR (Ordinal & Spatial Disambiguation Recall ↑)**: Share of ordinal/split-pane/unread-selection fixtures executed with exact target and window.
- **ARR (Anaphora & Clipboard Resolution Recall ↑)**: Share of clipboard, pronoun (`"it"`/`"her"`), and recent-event fixtures executed with exact targets and recipients.
- **OCR (Over-Clarification Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of unambiguous executable fixtures unnecessarily clarified (`OCR`) vs. cleanly executed with exact grounding (`DEU`).

## 4. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:grounding

# Evaluate a single built-in profile as JSON
npm run --silent eval:grounding -- --profile reference_grounded_resolver --format json

# Evaluate custom JSONL predictions from stdin
cat predictions.jsonl | npm run --silent eval:grounding -- --predictions - --format json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:grounding:check
```
