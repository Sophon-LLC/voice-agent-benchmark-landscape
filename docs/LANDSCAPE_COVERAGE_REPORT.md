# Voice Agent Benchmark Landscape — Coverage Gap & Open-Access Audit

> **Reproducible Provenance**: Generated deterministically from [`data/benchmarks.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/benchmarks.jsonl) (`25` schema-validated records · SHA-256 prefix `7deeeca3db94` · verified dates `2026-09-01` to `2027-01-02`) · Machine-readable output: [`landscape-coverage-report.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/landscape-coverage-report.json).

![Voice Agent Benchmark Coverage Matrix (25 Source-Audited Benchmarks)](voice-benchmark-coverage-matrix.svg)

## Key Empirical Findings

- **Zero-coverage intersections (`0/25`)**: **Spoken + meeting / long-form + tool use** (`0/25`), **Spoken + meeting / long-form + goal completion** (`0/25`), **Spoken + meeting / long-form + computer action** (`0/25`).
- **Sparse intersections (`1–2/25`)**: **Spoken input + meeting / long-form** (`2/25`: `OpenBench`, `NOTSOFAR-1`); **Spoken input + computer / browser action** (`1/25`: `VoiceComputerBench / TalkAct`).
- **First-party artifact availability**: `22/25` publish a GitHub repository, `16/25` publish a Hugging Face dataset card, `20/25` link a paper/arXiv preprint, and `12/25` provide all three (`24/25` `public_data=yes`, `1/25` `partial`).
- **Documented license readiness (not legal advice)**: `14/25` match recognized permissive OSI code licenses (MIT / Apache-2.0 / BSD-2/3-Clause / ISC), while `5/25` use custom, compound, or restricted terms and `6/25` are `not stated`. For datasets, `11/25` match recognized permissive open data licenses (MIT / Apache-2.0 / CC-BY-4.0 / CC0-1.0), `6/25` carry non-commercial, research-only, proprietary, or other restricted terms, and `8/25` are `varies` / `other`.

## 1. Per-Dimension Coverage Breakdown (`25` Benchmarks)

| Evaluation Dimension | `yes` | `partial` | `no` | `unclear` | `yes` % | `yes + partial` % |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Spoken input (`audio_input`) | `24/25` | `0` | `1` | `0` | `96.0%` | `96.0%` |
| Spoken output (`audio_output`) | `11/25` | `0` | `13` | `1` | `44.0%` | `44.0%` |
| Multi-turn (`multi_turn`) | `12/25` | `3` | `10` | `0` | `48.0%` | `60.0%` |
| Tool use (`tool_use`) | `8/25` | `1` | `16` | `0` | `32.0%` | `36.0%` |
| Goal completion (`goal_completion`) | `4/25` | `5` | `16` | `0` | `16.0%` | `36.0%` |
| Computer / browser action (`computer_or_browser_action`) | `1/25` | `0` | `24` | `0` | `4.0%` | `4.0%` |
| Meeting / long-form (`meeting_or_long_form`) | `3/25` | `1` | `21` | `0` | `12.0%` | `16.0%` |
| Real-time / streaming (`real_time`) | `8/25` | `0` | `16` | `1` | `32.0%` | `32.0%` |
| Public data (`public_data`) | `24/25` | `1` | `0` | `0` | `96.0%` | `100.0%` |

## 2. Multi-Dimensional Evaluation Gaps (`25` Benchmarks)

| Combined Evaluation Requirement | Coverage | Share | Matching Benchmarks |
| --- | :---: | :---: | --- |
| Spoken input + tool use | **`8/25`** | `32.0%` | `VoiceAgentBench`, `Audio2Tool`, `EVA`, `AICC Bench`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation`, `Audio Agent Bench Suite` |
| Spoken in/out + real-time + tool + goal | **`4/25`** | `16.0%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken + tool + goal (permissive code & data) | **`4/25`** | `16.0%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken input + meeting / long-form | **`2/25`** | `8.0%` | `OpenBench`, `NOTSOFAR-1` (partial: `audiobench`; transcript-only: `elitr-bench`) |
| Spoken input + computer / browser action | **`1/25`** | `4.0%` | `VoiceComputerBench / TalkAct` |
| Spoken + meeting / long-form + tool use | **`0/25`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + goal completion | **`0/25`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + computer action | **`0/25`** | `0.0%` | _None (0 matching benchmarks)_ |

## 3. Source & License Openness Breakdown

> Conservative exact-allowlist classification of documented license metadata only; unrecognized compound expressions are treated as non-permissive. Always inspect upstream LICENSE files before reuse.

| Category | Count | Benchmark IDs |
| --- | :---: | --- |
| Code: Permissive OSI (`MIT` / `Apache-2.0` / `BSD-2/3-Clause` / `ISC`) | `14/25` | `eva`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbench`, `openbenchmarks-voice-agent-latency`, `mu-bench`, `elitr-bench`, `notsofar-1`, `mmau`, `uro-bench`, `sd-eval`, `air-bench` |
| Code: Custom, compound, or restricted terms | `5/25` | `voiceagentbench`, `aicc-bench`, `audiobench`, `full-duplex-bench`, `wildspeech-bench` |
| Code: `not stated` | `6/25` | `audio2tool`, `voiceassistant-eval`, `audio-agent-bench-suite`, `dynamic-superb`, `speech-ifeval`, `voxeval` |
| Data: Permissive open (`MIT` / `Apache-2.0` / `CC-BY-4.0` / `CC0-1.0`) | `11/25` | `eva`, `voiceassistant-eval`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbenchmarks-voice-agent-latency`, `elitr-bench`, `audio-agent-bench-suite`, `uro-bench`, `voxeval` |
| Data: Non-commercial, research-only, proprietary, or other restricted terms | `6/25` | `audio2tool`, `aicc-bench`, `mu-bench`, `full-duplex-bench`, `sd-eval`, `air-bench` |
| Data: `varies` or `other` | `8/25` | `voiceagentbench`, `openbench`, `notsofar-1`, `mmau`, `audiobench`, `wildspeech-bench`, `dynamic-superb`, `speech-ifeval` |

## 4. Reproduce Locally

```bash
# Regenerate JSON, Markdown, and SVG deterministically from data/benchmarks.jsonl
npm run analyze

# Verify committed reports match data/benchmarks.jsonl byte-for-byte
npm run analyze:check
```
