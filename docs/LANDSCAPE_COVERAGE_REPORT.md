# Voice Agent Benchmark Landscape — Coverage Gap & Open-Access Audit

> **Reproducible Provenance**: Generated deterministically from [`data/benchmarks.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/benchmarks.jsonl) (`17` schema-validated records · SHA-256 prefix `dd1ed85b20e2` · verified dates `2026-09-01` to `2026-12-21`) · Machine-readable output: [`landscape-coverage-report.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/landscape-coverage-report.json).

![Voice Agent Benchmark Coverage Matrix (17 Source-Audited Benchmarks)](voice-benchmark-coverage-matrix.svg)

## Key Empirical Findings

- **Zero-coverage intersections (`0/17`)**: **Spoken + meeting / long-form + tool use** (`0/17`), **Spoken + meeting / long-form + goal completion** (`0/17`), **Spoken + meeting / long-form + computer action** (`0/17`).
- **Sparse intersections (`1–2/17`)**: **Spoken input + meeting / long-form** (`2/17`: `OpenBench`, `NOTSOFAR-1`); **Spoken input + computer / browser action** (`1/17`: `VoiceComputerBench / TalkAct`).
- **First-party artifact availability**: `14/17` publish a GitHub repository, `9/17` publish a Hugging Face dataset card, `12/17` link a paper/arXiv preprint, and `5/17` provide all three (`16/17` `public_data=yes`, `1/17` `partial`).
- **Documented license readiness (not legal advice)**: `11/17` match recognized permissive OSI code licenses (MIT / Apache-2.0 / BSD-2/3-Clause / ISC), while `3/17` use custom, compound, or restricted terms and `3/17` are `not stated`. For datasets, `9/17` match recognized permissive open data licenses (MIT / Apache-2.0 / CC-BY-4.0 / CC0-1.0), `3/17` carry non-commercial, research-only, proprietary, or other restricted terms, and `5/17` are `varies` / `other`.

## 1. Per-Dimension Coverage Breakdown (`17` Benchmarks)

| Evaluation Dimension | `yes` | `partial` | `no` | `unclear` | `yes` % | `yes + partial` % |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Spoken input (`audio_input`) | `16/17` | `0` | `1` | `0` | `94.1%` | `94.1%` |
| Spoken output (`audio_output`) | `7/17` | `0` | `9` | `1` | `41.2%` | `41.2%` |
| Multi-turn (`multi_turn`) | `11/17` | `2` | `4` | `0` | `64.7%` | `76.5%` |
| Tool use (`tool_use`) | `8/17` | `0` | `9` | `0` | `47.1%` | `47.1%` |
| Goal completion (`goal_completion`) | `4/17` | `4` | `9` | `0` | `23.5%` | `47.1%` |
| Computer / browser action (`computer_or_browser_action`) | `1/17` | `0` | `16` | `0` | `5.9%` | `5.9%` |
| Meeting / long-form (`meeting_or_long_form`) | `3/17` | `1` | `13` | `0` | `17.6%` | `23.5%` |
| Real-time / streaming (`real_time`) | `7/17` | `0` | `9` | `1` | `41.2%` | `41.2%` |
| Public data (`public_data`) | `16/17` | `1` | `0` | `0` | `94.1%` | `100.0%` |

## 2. Multi-Dimensional Evaluation Gaps (`17` Benchmarks)

| Combined Evaluation Requirement | Coverage | Share | Matching Benchmarks |
| --- | :---: | :---: | --- |
| Spoken input + tool use | **`8/17`** | `47.1%` | `VoiceAgentBench`, `Audio2Tool`, `EVA`, `AICC Bench`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation`, `Audio Agent Bench Suite` |
| Spoken in/out + real-time + tool + goal | **`4/17`** | `23.5%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken + tool + goal (permissive code & data) | **`4/17`** | `23.5%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken input + meeting / long-form | **`2/17`** | `11.8%` | `OpenBench`, `NOTSOFAR-1` (partial: `audiobench`; transcript-only: `elitr-bench`) |
| Spoken input + computer / browser action | **`1/17`** | `5.9%` | `VoiceComputerBench / TalkAct` |
| Spoken + meeting / long-form + tool use | **`0/17`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + goal completion | **`0/17`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + computer action | **`0/17`** | `0.0%` | _None (0 matching benchmarks)_ |

## 3. Source & License Openness Breakdown

> Conservative exact-allowlist classification of documented license metadata only; unrecognized compound expressions are treated as non-permissive. Always inspect upstream LICENSE files before reuse.

| Category | Count | Benchmark IDs |
| --- | :---: | --- |
| Code: Permissive OSI (`MIT` / `Apache-2.0` / `BSD-2/3-Clause` / `ISC`) | `11/17` | `eva`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbench`, `openbenchmarks-voice-agent-latency`, `mu-bench`, `elitr-bench`, `notsofar-1`, `mmau` |
| Code: Custom, compound, or restricted terms | `3/17` | `voiceagentbench`, `aicc-bench`, `audiobench` |
| Code: `not stated` | `3/17` | `audio2tool`, `voiceassistant-eval`, `audio-agent-bench-suite` |
| Data: Permissive open (`MIT` / `Apache-2.0` / `CC-BY-4.0` / `CC0-1.0`) | `9/17` | `eva`, `voiceassistant-eval`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbenchmarks-voice-agent-latency`, `elitr-bench`, `audio-agent-bench-suite` |
| Data: Non-commercial, research-only, proprietary, or other restricted terms | `3/17` | `audio2tool`, `aicc-bench`, `mu-bench` |
| Data: `varies` or `other` | `5/17` | `voiceagentbench`, `openbench`, `notsofar-1`, `mmau`, `audiobench` |

## 4. Reproduce Locally

```bash
# Regenerate JSON, Markdown, and SVG deterministically from data/benchmarks.jsonl
npm run analyze

# Verify committed reports match data/benchmarks.jsonl byte-for-byte
npm run analyze:check
```
