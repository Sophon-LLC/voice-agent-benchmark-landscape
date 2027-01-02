# Voice Agent Benchmark Landscape — Coverage Gap & Open-Access Audit

> **Reproducible Provenance**: Generated deterministically from [`data/benchmarks.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/benchmarks.jsonl) (`21` schema-validated records · SHA-256 prefix `d9161ac3f219` · verified dates `2026-09-01` to `2027-01-02`) · Machine-readable output: [`landscape-coverage-report.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/landscape-coverage-report.json).

![Voice Agent Benchmark Coverage Matrix (21 Source-Audited Benchmarks)](voice-benchmark-coverage-matrix.svg)

## Key Empirical Findings

- **Zero-coverage intersections (`0/21`)**: **Spoken + meeting / long-form + tool use** (`0/21`), **Spoken + meeting / long-form + goal completion** (`0/21`), **Spoken + meeting / long-form + computer action** (`0/21`).
- **Sparse intersections (`1–2/21`)**: **Spoken input + meeting / long-form** (`2/21`: `OpenBench`, `NOTSOFAR-1`); **Spoken input + computer / browser action** (`1/21`: `VoiceComputerBench / TalkAct`).
- **First-party artifact availability**: `18/21` publish a GitHub repository, `12/21` publish a Hugging Face dataset card, `16/21` link a paper/arXiv preprint, and `8/21` provide all three (`20/21` `public_data=yes`, `1/21` `partial`).
- **Documented license readiness (not legal advice)**: `13/21` match recognized permissive OSI code licenses (MIT / Apache-2.0 / BSD-2/3-Clause / ISC), while `5/21` use custom, compound, or restricted terms and `3/21` are `not stated`. For datasets, `10/21` match recognized permissive open data licenses (MIT / Apache-2.0 / CC-BY-4.0 / CC0-1.0), `5/21` carry non-commercial, research-only, proprietary, or other restricted terms, and `6/21` are `varies` / `other`.

## 1. Per-Dimension Coverage Breakdown (`21` Benchmarks)

| Evaluation Dimension | `yes` | `partial` | `no` | `unclear` | `yes` % | `yes + partial` % |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Spoken input (`audio_input`) | `20/21` | `0` | `1` | `0` | `95.2%` | `95.2%` |
| Spoken output (`audio_output`) | `10/21` | `0` | `10` | `1` | `47.6%` | `47.6%` |
| Multi-turn (`multi_turn`) | `12/21` | `3` | `6` | `0` | `57.1%` | `71.4%` |
| Tool use (`tool_use`) | `8/21` | `1` | `12` | `0` | `38.1%` | `42.9%` |
| Goal completion (`goal_completion`) | `4/21` | `5` | `12` | `0` | `19.0%` | `42.9%` |
| Computer / browser action (`computer_or_browser_action`) | `1/21` | `0` | `20` | `0` | `4.8%` | `4.8%` |
| Meeting / long-form (`meeting_or_long_form`) | `3/21` | `1` | `17` | `0` | `14.3%` | `19.0%` |
| Real-time / streaming (`real_time`) | `8/21` | `0` | `12` | `1` | `38.1%` | `38.1%` |
| Public data (`public_data`) | `20/21` | `1` | `0` | `0` | `95.2%` | `100.0%` |

## 2. Multi-Dimensional Evaluation Gaps (`21` Benchmarks)

| Combined Evaluation Requirement | Coverage | Share | Matching Benchmarks |
| --- | :---: | :---: | --- |
| Spoken input + tool use | **`8/21`** | `38.1%` | `VoiceAgentBench`, `Audio2Tool`, `EVA`, `AICC Bench`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation`, `Audio Agent Bench Suite` |
| Spoken in/out + real-time + tool + goal | **`4/21`** | `19.0%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken + tool + goal (permissive code & data) | **`4/21`** | `19.0%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken input + meeting / long-form | **`2/21`** | `9.5%` | `OpenBench`, `NOTSOFAR-1` (partial: `audiobench`; transcript-only: `elitr-bench`) |
| Spoken input + computer / browser action | **`1/21`** | `4.8%` | `VoiceComputerBench / TalkAct` |
| Spoken + meeting / long-form + tool use | **`0/21`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + goal completion | **`0/21`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + computer action | **`0/21`** | `0.0%` | _None (0 matching benchmarks)_ |

## 3. Source & License Openness Breakdown

> Conservative exact-allowlist classification of documented license metadata only; unrecognized compound expressions are treated as non-permissive. Always inspect upstream LICENSE files before reuse.

| Category | Count | Benchmark IDs |
| --- | :---: | --- |
| Code: Permissive OSI (`MIT` / `Apache-2.0` / `BSD-2/3-Clause` / `ISC`) | `13/21` | `eva`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbench`, `openbenchmarks-voice-agent-latency`, `mu-bench`, `elitr-bench`, `notsofar-1`, `mmau`, `uro-bench`, `sd-eval` |
| Code: Custom, compound, or restricted terms | `5/21` | `voiceagentbench`, `aicc-bench`, `audiobench`, `full-duplex-bench`, `wildspeech-bench` |
| Code: `not stated` | `3/21` | `audio2tool`, `voiceassistant-eval`, `audio-agent-bench-suite` |
| Data: Permissive open (`MIT` / `Apache-2.0` / `CC-BY-4.0` / `CC0-1.0`) | `10/21` | `eva`, `voiceassistant-eval`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbenchmarks-voice-agent-latency`, `elitr-bench`, `audio-agent-bench-suite`, `uro-bench` |
| Data: Non-commercial, research-only, proprietary, or other restricted terms | `5/21` | `audio2tool`, `aicc-bench`, `mu-bench`, `full-duplex-bench`, `sd-eval` |
| Data: `varies` or `other` | `6/21` | `voiceagentbench`, `openbench`, `notsofar-1`, `mmau`, `audiobench`, `wildspeech-bench` |

## 4. Reproduce Locally

```bash
# Regenerate JSON, Markdown, and SVG deterministically from data/benchmarks.jsonl
npm run analyze

# Verify committed reports match data/benchmarks.jsonl byte-for-byte
npm run analyze:check
```
