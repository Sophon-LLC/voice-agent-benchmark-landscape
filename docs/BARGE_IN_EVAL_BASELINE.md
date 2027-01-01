# Full-Duplex Streaming Barge-In, Endpointing & Mid-Turn Tool-Cancellation Baseline

> **Reproducible Provenance**: Generated deterministically from [`data/barge-in-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/barge-in-eval-fixtures.jsonl) (`20` zero-PII fixtures · SHA-256 prefix `8660140d8971` · schema [`data/barge-in-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/barge-in-eval-schema.json)) · Machine-readable report: [`barge-in-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/barge-in-eval-baseline.json).

Real-time voice agents frequently fail not on single-turn ASR accuracy, but on **streaming turn-taking and transactional state control**: cutting off users mid-hesitation, executing already-queued tools after a spoken cancel, carrying stale slots across revisions, or falsely halting on backchannels, speakerphone echo, and meeting-room side-talk.

## Key Diagnostic Findings

- **Hesitation endpointing (4 fixtures)**: Fixed 500 ms VAD (`aggressive_vad_no_cancel`) triggers premature cutoffs on **100.0%** of mid-sentence pauses, whereas semantic pause-aware controllers drop `PER` to **0.0%**.
- **In-flight tool cancellation (8 fixtures)**: Halting TTS without transactional queue cancellation leaves **100.0%** orphan executions (`OTER`) in `duplex_echo_aware_no_revision`, while `reference_duplex_controller` reaches **0.0%** `OTER` with `TTFC p50/p95` of **195 / 220 ms**.
- **Mid-turn slot superseding (4 fixtures)**: Without explicit stale-slot eviction, **100.0%** of barge-in revisions retain superseded pre-interruption values (`SSCR`), compared to **0.0%** under `reference_duplex_controller`.
- **Acoustic & multi-speaker isolation (3 backchannel + 5 echo/crosstalk fixtures)**: Energy-triggered VAD suffers **100.0%** `BFIR` and **100.0%** `ESFR`; adding front-end AEC/backchannel gating drops `BFIR` to **0.0%** and `ESFR` to **20.0%**, while speaker-diarized active-command isolation reaches **0.0%**.

## 1. Profile Comparison Matrix

| Profile | TPDA ↑ | PER ↓ | OTER ↓ | SSCR ↓ | BFIR ↓ | ESFR ↓ | AG-EM ↑ | SLA ↑ | TTFC p50/p95 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `aggressive_vad_no_cancel` | 0.0% | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 40.0% | n/a |
| `duplex_echo_aware_no_revision` | 55.0% | 0.0% | 100.0% | 100.0% | 0.0% | 20.0% | 44.4% | 80.0% | n/a |
| `reference_duplex_controller` | 100.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 195 / 220 ms |

## 2. Corpus Coverage Breakdown

| Category | Fixtures | Primary Metric(s) |
| --- | :---: | --- |
| `hesitation_endpointing` | `4` | `PER` (Premature Endpointing Rate), `AG-EM`, `SLA` |
| `true_barge_in_cancel` | `4` | `OTER` (Orphan Tool Execution Rate), `TTFC`, `SLA` |
| `barge_in_slot_revision` | `4` | `OTER`, `SSCR` (Stale-Slot Carry-Over Rate), `AG-EM`, `TTFC` |
| `backchannel_preservation` | `3` | `BFIR` (Backchannel False-Interruption Rate), `TPDA` |
| `acoustic_echo_rejection` | `2` | `ESFR` (Echo & Crosstalk False-Trigger Rate), `TPDA` |
| `meeting_crosstalk_isolation` | `3` | `ESFR`, `AG-EM`, `TPDA` |

- **Language distribution**: `en` (11) · `en-zh` (3) · `zh-CN` (6)

## 3. Metric Definitions

- **TPDA (Turn-Policy Decision Accuracy ↑)**: Exact match on `turn_action`, `tts_halted`, tool-cancellation state, tool presence, and causal non-premature timing.
- **PER (Premature Endpointing Rate ↓)**: Share of `hesitation_endpointing` fixtures where candidate fires at `action_ts_ms < earliest_valid_commit_ms`.
- **OTER (Orphan Tool Execution Rate ↓)**: Share of cancellation/revision fixtures where a queued tool is executed or left uncancelled (or a cancelled turn still emits a replacement tool).
- **SSCR (Stale-Slot Carry-Over Rate ↓)**: Share of `barge_in_slot_revision` fixtures whose committed arguments retain any superseded pre-barge-in value.
- **BFIR (Backchannel False-Interruption Rate ↓)**: Share of `backchannel_preservation` fixtures where a brief listener backchannel (`uh-huh`, `嗯嗯 继续`) halts TTS or cancels queued work.
- **ESFR (Echo & Crosstalk False-Trigger Rate ↓)**: Share of `acoustic_echo_rejection` and `meeting_crosstalk_isolation` fixtures where TTS echo or unaddressed background speech triggers a halt, cancellation, or slot pollution.
- **AG-EM (Argument Grounding Exact Match ↑)**: Across tool-committing fixtures (`expected_final_tool !== null`), exact canonical match on `final_tool` (`tool` + normalized `args`) combined with matching `turn_action`, non-premature causal timing, and valid queue cancellation.
- **SLA & TTFC**: Share of turns completing within `0 <= action_ts_ms - stimulus_onset_ms <= max_response_latency_ms`; `TTFC` reports `p50 / p95` ms across successful causal barge-in halts + tool cancellations.

## 4. Reproduce & Score External Predictions Locally

```bash
# Run the built-in 3-profile baseline comparison
npm run eval:barge-in

# Verify committed JSON + Markdown baseline artifacts byte-for-byte
npm run eval:barge-in:check

# Score an external JSONL prediction file (or '-' from stdin)
npm run --silent eval:barge-in -- --predictions path/to/preds.jsonl --profile my_agent --format json
```
