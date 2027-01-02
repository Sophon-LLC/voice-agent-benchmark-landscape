# Voice Agent Benchmark Landscape — Coverage Gap & Open-Access Audit

> **Reproducible Provenance**: Generated deterministically from [`data/benchmarks.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/benchmarks.jsonl) (`29` schema-validated records · SHA-256 prefix `321caf0caf91` · verified dates `2026-09-01` to `2027-01-02`) · Machine-readable output: [`landscape-coverage-report.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/landscape-coverage-report.json).

![Voice Agent Benchmark Coverage Matrix (29 Source-Audited Benchmarks)](voice-benchmark-coverage-matrix.svg)

## Key Empirical Findings

- **Zero-coverage intersections (`0/29`)**: **Spoken + meeting / long-form + tool use** (`0/29`), **Spoken + meeting / long-form + goal completion** (`0/29`), **Spoken + meeting / long-form + computer action** (`0/29`).
- **Sparse intersections (`1–2/29`)**: **Spoken input + meeting / long-form** (`2/29`: `OpenBench`, `NOTSOFAR-1`); **Spoken input + computer / browser action** (`1/29`: `VoiceComputerBench / TalkAct`).
- **First-party artifact availability**: `26/29` publish a GitHub repository, `20/29` publish a Hugging Face dataset card, `24/29` link a paper/arXiv preprint, and `16/29` provide all three (`28/29` `public_data=yes`, `1/29` `partial`).
- **Documented license readiness (not legal advice)**: `15/29` match recognized permissive OSI code licenses (MIT / Apache-2.0 / BSD-2/3-Clause / ISC), while `5/29` use custom, compound, or restricted terms and `9/29` are `not stated`. For datasets, `11/29` match recognized permissive open data licenses (MIT / Apache-2.0 / CC-BY-4.0 / CC0-1.0), `9/29` carry non-commercial, research-only, proprietary, or other restricted terms, and `9/29` are `varies` / `other`.

## 1. Per-Dimension Coverage Breakdown (`29` Benchmarks)

| Evaluation Dimension | `yes` | `partial` | `no` | `unclear` | `yes` % | `yes + partial` % |
| --- | :---: | :---: | :---: | :---: | :---: | :---: |
| Spoken input (`audio_input`) | `28/29` | `0` | `1` | `0` | `96.6%` | `96.6%` |
| Spoken output (`audio_output`) | `11/29` | `0` | `17` | `1` | `37.9%` | `37.9%` |
| Multi-turn (`multi_turn`) | `12/29` | `3` | `14` | `0` | `41.4%` | `51.7%` |
| Tool use (`tool_use`) | `8/29` | `1` | `20` | `0` | `27.6%` | `31.0%` |
| Goal completion (`goal_completion`) | `4/29` | `5` | `20` | `0` | `13.8%` | `31.0%` |
| Computer / browser action (`computer_or_browser_action`) | `1/29` | `0` | `28` | `0` | `3.4%` | `3.4%` |
| Meeting / long-form (`meeting_or_long_form`) | `3/29` | `3` | `23` | `0` | `10.3%` | `20.7%` |
| Real-time / streaming (`real_time`) | `8/29` | `0` | `20` | `1` | `27.6%` | `27.6%` |
| Public data (`public_data`) | `28/29` | `1` | `0` | `0` | `96.6%` | `100.0%` |

## 2. Multi-Dimensional Evaluation Gaps (`29` Benchmarks)

| Combined Evaluation Requirement | Coverage | Share | Matching Benchmarks |
| --- | :---: | :---: | --- |
| Spoken input + tool use | **`8/29`** | `27.6%` | `VoiceAgentBench`, `Audio2Tool`, `EVA`, `AICC Bench`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation`, `Audio Agent Bench Suite` |
| Spoken in/out + real-time + tool + goal | **`4/29`** | `13.8%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken + tool + goal (permissive code & data) | **`4/29`** | `13.8%` | `EVA`, `VoiceComputerBench / TalkAct`, `tau2-bench / tau-Voice`, `NVIDIA NeMo Voice Agent Evaluation` |
| Spoken input + meeting / long-form | **`2/29`** | `6.9%` | `OpenBench`, `NOTSOFAR-1` (partial: `audiobench`, `mmau-pro`, `slue`; transcript-only: `elitr-bench`) |
| Spoken input + computer / browser action | **`1/29`** | `3.4%` | `VoiceComputerBench / TalkAct` |
| Spoken + meeting / long-form + tool use | **`0/29`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + goal completion | **`0/29`** | `0.0%` | _None (0 matching benchmarks)_ |
| Spoken + meeting / long-form + computer action | **`0/29`** | `0.0%` | _None (0 matching benchmarks)_ |

## 3. Source & License Openness Breakdown

> Conservative exact-allowlist classification of documented license metadata only; unrecognized compound expressions are treated as non-permissive. Always inspect upstream LICENSE files before reuse.

| Category | Count | Benchmark IDs |
| --- | :---: | --- |
| Code: Permissive OSI (`MIT` / `Apache-2.0` / `BSD-2/3-Clause` / `ISC`) | `15/29` | `eva`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbench`, `openbenchmarks-voice-agent-latency`, `mu-bench`, `elitr-bench`, `notsofar-1`, `mmau`, `uro-bench`, `sd-eval`, `air-bench`, `slue` |
| Code: Custom, compound, or restricted terms | `5/29` | `voiceagentbench`, `aicc-bench`, `audiobench`, `full-duplex-bench`, `wildspeech-bench` |
| Code: `not stated` | `9/29` | `audio2tool`, `voiceassistant-eval`, `audio-agent-bench-suite`, `dynamic-superb`, `speech-ifeval`, `voxeval`, `mmau-pro`, `salmon`, `adu-bench` |
| Data: Permissive open (`MIT` / `Apache-2.0` / `CC-BY-4.0` / `CC0-1.0`) | `11/29` | `eva`, `voiceassistant-eval`, `voicebench`, `voicecomputerbench-talkact`, `tau2-bench`, `nemo-voice-agent-evaluation`, `openbenchmarks-voice-agent-latency`, `elitr-bench`, `audio-agent-bench-suite`, `uro-bench`, `voxeval` |
| Data: Non-commercial, research-only, proprietary, or other restricted terms | `9/29` | `audio2tool`, `aicc-bench`, `mu-bench`, `full-duplex-bench`, `sd-eval`, `air-bench`, `mmau-pro`, `salmon`, `slue` |
| Data: `varies` or `other` | `9/29` | `voiceagentbench`, `openbench`, `notsofar-1`, `mmau`, `audiobench`, `wildspeech-bench`, `dynamic-superb`, `speech-ifeval`, `adu-bench` |

## 4. Reproduce Locally

```bash
# Regenerate JSON, Markdown, and SVG deterministically from data/benchmarks.jsonl
npm run analyze

# Verify committed reports match data/benchmarks.jsonl byte-for-byte
npm run analyze:check
```
