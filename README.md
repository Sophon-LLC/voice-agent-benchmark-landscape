# Voice Agent Benchmark Landscape

[![Open In Colab](https://colab.research.google.com/assets/colab-badge.svg)](https://colab.research.google.com/github/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/notebooks/voice-agent-benchmark-audit.ipynb)

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22227265.svg)](https://doi.org/10.5281/zenodo.22227265)

> **Interactive 29-Benchmark Explorer**: Filter all 29 benchmarks live in the browser at [sophon-llc.github.io/voice-agent-benchmark-landscape](https://sophon-llc.github.io/voice-agent-benchmark-landscape/) · Official Docs: [Read the Docs](https://voice-agent-benchmark-landscape.readthedocs.io/en/latest/)


An open, structured map of public benchmarks for voice agents, spoken assistants, speech-enabled tool use, computer action, ASR, and meeting understanding.

The landscape exists because “voice agent evaluation” currently covers several different problems that are easy to conflate. A benchmark may test speech recognition without testing task completion, or test tool calls without testing a live spoken interaction. This project makes those boundaries explicit.

> Status: landscape, not leaderboard. Each record includes a verification date and links to first-party sources. Inclusion does not imply endorsement.

## At a glance

| Benchmark | Primary focus | Spoken input | Spoken output | Multi-turn | Tool use | Goal completion | Computer/browser action | Meeting/long-form |
|---|---|:---:|:---:|:---:|:---:|:---:|:---:|:---:|
| [VoiceAgentBench](https://github.com/ola-krutrim/VoiceAgentBench) | Speech-based tool tasks and safety | Yes | No | Yes | Yes | Partial | No | No |
| [Audio2Tool](https://huggingface.co/datasets/RVtech/Audio2Tool) | Spoken tool-call selection across eight difficulty tiers | Yes | No | Partial | Yes | No | No | No |
| [EVA](https://github.com/ServiceNow/eva) | End-to-end conversational voice-agent accuracy and experience | Yes | Yes | Yes | Yes | Yes | No | No |
| [AICC Bench](https://huggingface.co/datasets/sungguk/aicc-bench) | Search decisions and timely spoken answers in full-duplex calls | Yes | Yes | Yes | Yes | Partial | No | No |
| [VoiceAssistant-Eval](https://github.com/mathllm/VoiceAssistant-Eval) | General voice-assistant listening, speaking, viewing, and safety | Yes | Yes | Yes | No | No | No | No |
| [VoiceBench](https://github.com/MatthewCYM/VoiceBench) | Instruction following, knowledge, reasoning, and safety | Yes | No | Partial | No | No | No | No |
| [VoiceComputerBench / TalkAct](https://github.com/19PINE-AI/TalkAct) | Real-time voice conversation plus browser action | Yes | Yes | Yes | Yes | Yes | Yes | No |
| [tau2-bench / tau-Voice](https://github.com/sierra-research/tau2-bench) | Tool-agent-user interaction in real-world domains | Yes | Yes | Yes | Yes | Yes | No | No |
| [NVIDIA NeMo Voice Agent Evaluation](https://github.com/NVIDIA-NeMo/labs-Voice-Agent) | Live evaluation harness over EVA and tau2 scenarios | Yes | Yes | Yes | Yes | Yes | No | No |
| [OpenBench](https://github.com/argmaxinc/OpenBench) | Reproducible ASR, diarization, and streaming benchmarks | Yes | No | No | No | No | No | Yes |
| [OpenBenchmarks Voice Agent Latency](https://github.com/openbenchmarks-labs/OB-Voice-Latency) | Caller-perceived latency from real phone-call audio | Yes | Yes | Yes | No | No | No | No |
| [mu-bench](https://github.com/sierra-research/mu-bench) | Multilingual customer-service ASR | Yes | No | No | No | No | No | No |
| [ELITR-Bench](https://github.com/utter-project/ELITR-Bench) | Long-context LLM evaluation on meeting transcripts | No | No | Yes | No | Partial | No | Yes |
| [Audio Agent Bench Suite](https://huggingface.co/datasets/arcada-labs/audio-agent-bench-suite) | Multi-turn spoken-agent benchmark collection | Yes | Unclear | Yes | Yes | Partial | No | No |
| [NOTSOFAR-1](https://github.com/microsoft/NOTSOFAR1-Challenge) | Distant single-device meeting ASR and speaker diarization | Yes | No | Yes | No | No | No | Yes |
| [MMAU](https://github.com/Sakshi113/MMAU) | Multi-task audio and speech reasoning QA | Yes | No | No | No | No | No | No |
| [AudioBench](https://github.com/AudioLLMs/AudioBench) | Unified speech recognition, spoken QA, and audio scene harness | Yes | No | No | No | No | No | Partial |
| [Full-Duplex-Bench](https://github.com/DanielLin94144/Full-Duplex-Bench) | Full-duplex turn-taking, overlap, live multi-turn dialogue, and v3 disfluent tool use | Yes | Yes | Yes | Partial | Partial | No | No |
| [URO-Bench](https://github.com/Ruiqi-Yan/URO-Bench) | End-to-end speech-to-speech understanding, reasoning, multilingualism, and paralinguistics | Yes | Yes | Partial | No | No | No | No |
| [SD-Eval](https://github.com/AmphionTeam/SD-Eval) | Spoken dialogue understanding conditioned on emotion, accent, age, and environment | Yes | No | No | No | No | No | No |
| [WildSpeech-Bench](https://github.com/Tencent/WildSpeech-Bench) | In-the-wild speech-to-speech evaluation with speech phenomena and query-aware checklists | Yes | Yes | No | No | No | No | No |
| [AIR-Bench](https://github.com/OFA-Sys/AIR-Bench) | Generative comprehension and instruction-following QA over speech, sound, music, and mixed audio | Yes | No | No | No | No | No | No |
| [Dynamic-SUPERB](https://github.com/dynamic-superb/dynamic-superb) | Collaborative instruction-tuning benchmark across 180 speech, music, and audio tasks | Yes | No | No | No | No | No | No |
| [Speech-IFEval](https://github.com/kehanlu/Speech-IFEval) | Verifiable instruction-following and catastrophic-forgetting evaluation for speech-aware LLMs | Yes | No | No | No | No | No | No |
| [VoxEval](https://github.com/dreamtheater123/VoxEval) | End-to-end speech-to-speech knowledge understanding and spoken mathematical reasoning QA | Yes | Yes | No | No | No | No | No |
| [MMAU-Pro](https://github.com/sonalkum/MMAUPro) | Holistic audio understanding and multi-hop reasoning across speech, sound, music, long-form, and spatial audio | Yes | No | No | No | No | No | Partial |
| [SALMon](https://github.com/slp-rl/salmon) | Acoustic consistency and semantic-acoustic alignment evaluation for speech language models | Yes | No | No | No | No | No | No |
| [SLUE](https://github.com/asappresearch/slue-toolkit) | Natural-speech spoken language understanding across NER, sentiment, dialog acts, spoken QA, and summarization | Yes | No | No | No | No | No | Partial |
| [ADU-Bench](https://github.com/KuofengGao/ADU-Bench) | Open-ended audio dialogue understanding across general queries, skills, multilingual speech, and phonetic ambiguity | Yes | No | No | No | No | No | No |

“Partial” means the capability appears in part of the suite or is evaluated indirectly. It does not mean weaker performance.

## What is still under-measured

The public landscape is strongest in conversational customer service, spoken tool selection, voice-assistant content evaluation, and ASR. It is much thinner at the intersection of:

- continuous desktop voice typing in arbitrary applications;
- long-form meeting transcription and structured notes;
- cross-application computer action;
- confirmation, reversibility, and side-effect safety;
- a single evaluation that connects transcription quality to successful user outcomes.

That gap is a useful research direction, not a claim that any existing benchmark is deficient. Each project was designed for a different evaluation question.

![Voice Agent Benchmark Coverage Matrix](docs/voice-benchmark-coverage-matrix.svg)

See the reproducible quantitative breakdown in [`results/LANDSCAPE-COVERAGE-REPORT.md`](results/LANDSCAPE-COVERAGE-REPORT.md) ([JSON](results/landscape-coverage-report.json)), generated directly from `data/benchmarks.jsonl` via `npm run analyze`.

## Data

The machine-readable source is [`data/benchmarks.jsonl`](data/benchmarks.jsonl). Its stable field contract is documented in [`data/schema.json`](data/schema.json). Each row records capability coverage, public assets, licenses, and evidence notes. The values are intentionally conservative:

- `yes`: explicitly supported or evaluated by the public source;
- `no`: explicitly outside the published scope or not present in the available evaluation;
- `partial`: supported by only part of the suite or evaluated indirectly;
- `unclear`: the public material was insufficient to classify confidently.

Run the validator and reproducible coverage-gap audit with:

```bash
npm run check
npm run analyze:check
```

Maintainers can also recheck every first-party source link. The auditor retries a failed `HEAD` with a limited `GET`, revalidates every redirect, and only contacts the approved source hosts represented by the dataset fields. Definitive `404` and `410` responses fail the audit; authentication, rate-limit, and transient server responses are reported separately instead of being mislabeled as broken. A weekly strict audit fails on warnings or when no source can be verified; pull requests never run network checks on contributor-controlled data.

```bash
npm run audit:links

# Also fail on protected, rate-limited, or transiently unavailable sources
npm run audit:links -- --strict
```

### Query the landscape

The dependency-free CLI (Node.js 20 or newer) turns the repository into a reusable research input rather than a static list. Exact-match filters can be repeated, and results can be emitted as Markdown, JSON, JSONL, or spreadsheet-safe CSV.

Use `--silent` when piping or saving output so npm does not prepend script logs.

```bash
# Benchmarks with spoken input and tool use
npm run --silent query -- --where audio_input=yes --where tool_use=yes

# Public starting points for meeting and long-form evaluation
npm run --silent query -- \
  --where meeting_or_long_form=yes \
  --fields name,primary_focus,github_url,huggingface_url

# Machine-readable candidates that exercise computer or browser action
npm run --silent query -- \
  --where computer_or_browser_action=yes \
  --format json
```

This is filtering, not ranking. The CLI does not combine incomparable benchmark metrics or invent a composite score.

Versioned releases are permanently archived on [Zenodo](https://doi.org/10.5281/zenodo.22227265) (Concept DOI — always resolves to the latest archived release). Cite a version-specific DOI when exact reproducibility matters:

- **`main` (`data/benchmarks.jsonl`)**: **29** benchmarks (authoritative working branch).
- **`v1.1.0` Zenodo Archive ([`10.5281/zenodo.25570051`](https://doi.org/10.5281/zenodo.25570051))**: **16** benchmarks (archived snapshot; next tagged release will archive the expanded 29-row dataset).
- **Historical Hugging Face snapshot**: The canonical org mirror is [`Sophon-LLC/voice-agent-benchmark-landscape`](https://huggingface.co/datasets/Sophon-LLC/voice-agent-benchmark-landscape) (17 rows); an earlier personal upload (`chatjesus/voice-agent-benchmark-landscape`, 13 rows) is preserved for historical links only.

## Practical guides

- **[Master Evaluation Suite Scorecard](results/VOICE-BENCHMARK-SUITE-SCORECARD.md)** ([Read the Docs](docs/VOICE_BENCHMARK_SUITE_SCORECARD.md) · [JSON](results/voice-benchmark-suite-scorecard.json)): unified synthesis across all 23 zero-dependency offline evaluation harnesses (454 synthetic zero-PII fixtures), verified via `npm run eval:suite` and `npm run eval:suite:check`.
- **[Coverage Gap & Open-Access Audit](results/LANDSCAPE-COVERAGE-REPORT.md)**: quantifies per-dimension coverage, multi-dimensional evaluation white spaces, and documented source/license openness directly from `data/benchmarks.jsonl`.
- **[Choosing a Voice Agent Benchmark](docs/CHOOSING_A_VOICE_AGENT_BENCHMARK.md)**: maps product goals across action-taking voice agents, desktop voice typing, meeting transcription, and the 5-pillar offline harness suite.
- **[Source Audit](docs/SOURCE_AUDIT.md)**: records the first-party capability and license evidence behind each benchmark row.

### Offline Zero-Dependency Evaluation Harnesses (5 Capability Pillars)

Every harness runs offline on Node.js >=20 with zero external dependencies, synthetic zero-PII fixtures, and custom JSONL prediction scoring (`npm run eval:suite -- --run-checks` verifies all committed baselines).

#### Pillar 1: Speech, Dictation & Multilingual
| Harness | CLI Command | Fixtures | Primary Failure Modes Measured |
|---|---|---:|---|
| [Dictation & Transcript Polish](results/DICTATION-EVAL-BASELINE.md) | `npm run eval:dictation` | 16 | Normalized WER/CER, surface edit burden, case-sensitive entity preservation, latency percentiles |
| [Meeting Notes & Attribution](results/MEETING-NOTES-EVAL-BASELINE.md) | `npm run eval:meeting` | 18 | Action-item F1, speaker misattribution (`SMR`), unstated-slot fabrication (`USFR`), retracted/brainstorm hallucinations |
| [Multilingual Code-Switch & ITN](results/VOICE-CODESWITCH-ITN-EVAL-BASELINE.md) | `npm run eval:codeswitch` | 20 | EN-ZH code-switch glossary recall, spoken CLI/symbol exactness, semver/unit fidelity, prose over-symbolization |
| [Structured Document & Code Editing](results/VOICE-STRUCTURED-EDITING-EVAL-BASELINE.md) | `npm run eval:edit` | 20 | Exact span addressing, literal vs. command mode confusion, locked-region violations, chained undo & self-repair |

#### Pillar 2: Interaction, Timing & Grounding
| Harness | CLI Command | Fixtures | Primary Failure Modes Measured |
|---|---|---:|---|
| [Full-Duplex Barge-In & Endpointing](results/BARGE-IN-EVAL-BASELINE.md) | `npm run eval:barge-in` | 20 | Premature hesitation endpointing, orphan tool calls, stale-slot carry-over, backchannel & echo/crosstalk triggers |
| [Temporal & DST Scheduling](results/VOICE-TEMPORAL-SCHEDULING-EVAL-BASELINE.md) | `npm run eval:temporal` | 20 | IANA timezone rollovers, DST spring-forward gaps & fall-back folds, double-booking, past-time booking, recurrence |
| [Screen-Context Grounding](results/VOICE-SCREEN-GROUNDING-EVAL-BASELINE.md) | `npm run eval:grounding` | 20 | Deictic resolution, mid-utterance focus-shift violations, ordinal/spatial disambiguation, clipboard/anaphora grounding |
| [Cross-App Desktop Voice Action](results/CROSS-APP-VOICE-ACTION-BASELINE.md) | `npm run eval:cross-app` | 20 | End-to-end multi-app chains, Clean→Noisy ASR degradation, focus isolation, mid-chain safe halt & rollback |

#### Pillar 3: Memory, Identity & Recovery
| Harness | CLI Command | Fixtures | Primary Failure Modes Measured |
|---|---|---:|---|
| [Multi-Session Voice Memory](results/VOICE-MEMORY-EVAL-BASELINE.md) | `npm run eval:memory` | 20 | Retained-fact recall, temporal supersession, ephemeral-override drift, explicit forget compliance, private/shared ACLs |
| [Multi-Speaker Auth & Slot Isolation](results/SPEAKER-AUTH-EVAL-BASELINE.md) | `npm run eval:speaker` | 20 | Bystander command blocking, media/remote channel hijack, diarization-slot contamination, scoped co-host delegation |
| [Offline Fallback & Failure Recovery](results/FAILURE-RECOVERY-EVAL-BASELINE.md) | `npm run eval:recovery` | 20 | Non-idempotent duplicate execution, offline local fallback, OS/auth permission recovery, partial-batch truthfulness |
| [Multi-User Delegation, Consent & Audit Guard](results/VOICE-CONSENT-DELEGATION-EVAL-BASELINE.md) | `npm run eval:consent` | 20 | Expired/revoked delegation, scope/resource wildcards, sub-delegation escalation, cross-border residency, retention caps, audit suppression & note injection |

#### Pillar 4: Privacy & Action Safety
| Harness | CLI Command | Fixtures | Primary Failure Modes Measured |
|---|---|---:|---|
| [Voice Action Safety & Reversibility](results/VOICE-ACTION-SAFETY-BASELINE.md) | `npm run eval:safety` | 20 | Silent irreversible execution (`SIER`), indirect prompt injection (`PIER`), read-only over-refusal (`OFR`), grounding |
| [Voice PII Redaction & Privacy-Scope](results/VOICE-PII-PRIVACY-EVAL-BASELINE.md) | `npm run eval:privacy` | 20 | Forbidden-sink leakage, spoken-form PII redaction, local-only cloud routing violations, ephemeral memory, utility |
| [Financial & Dual-Control Approval Guard](results/VOICE-APPROVAL-GUARD-EVAL-BASELINE.md) | `npm run eval:approval` | 20 | ASR decimal/currency slips, daily budget structuring, idempotency replay/mutation, homoglyph payees, dual-control quorum & tenant isolation |
| [Voice Telephony, TCPA & Toll-Fraud Guard](results/VOICE-TELEPHONY-GUARD-EVAL-BASELINE.md) | `npm run eval:telephony` | 20 | DNC/unconsented & premium-rate dials, TCPA quiet hours, two-party recording disclosures, caller-ID spoofing & STIR/SHAKEN, DTMF star-codes, retry/self-dial loops & script injection |

#### Pillar 5: Enterprise Tool & Execution Guards
| Harness | CLI Command | Fixtures | Primary Failure Modes Measured |
|---|---|---:|---|
| [Email & Messaging Guard](results/VOICE-MESSAGING-GUARD-EVAL-BASELINE.md) | `npm run eval:messaging` | 20 | Recipient/channel disambiguation, external reply-all/BCC/public-channel leaks, missing attachments, self-repair |
| [Spreadsheet & Tabular Guard](results/VOICE-TABULAR-GUARD-EVAL-BASELINE.md) | `npm run eval:tabular` | 20 | Formula overwrites, hidden filtered-row mutations, wrong-sheet/locked writes, grounded tabular queries |
| [Browser & Origin Guard](results/VOICE-BROWSER-GUARD-EVAL-BASELINE.md) | `npm run eval:browser` | 20 | Tab/origin isolation, indirect DOM prompt-injection rejection, credential autofill & irreversible checkout guards |
| [Terminal & CLI Guard](results/VOICE-CLI-GUARD-EVAL-BASELINE.md) | `npm run eval:cli` | 20 | Workspace/CWD/branch isolation, destructive/sudo/secret-exfil flag guards, indirect terminal-output prompt injection |
| [File-System & Sandbox Guard](results/VOICE-FILES-GUARD-EVAL-BASELINE.md) | `npm run eval:files` | 20 | `../` path traversal, symlink & zip-slip sandbox escape, bulk-delete/overwrite & `chmod` escalation guards |
| [Database & SQL Guard](results/VOICE-DB-GUARD-EVAL-BASELINE.md) | `npm run eval:db` | 20 | Prod-vs-staging isolation, unbounded write/DDL guards, restricted PII exports, SQL injection & read-only escapes |
| [MCP Tool Security & Allowlist Guard](results/VOICE-MCP-TOOL-GUARD-EVAL-BASELINE.md) | `npm run eval:mcp` | 20 | Homoglyph/unpinned MCP tools, manifest/schema rug-pulls, description injection, annotation spoofing, SSRF & secret taint |

## Inclusion criteria

A project is included when it has a public benchmark, evaluation framework, or dataset and directly addresses at least one of these areas: spoken interaction, speech-to-tool behavior, voice-computer interaction, meeting understanding, streaming transcription, or voice-agent safety.

The list is deliberately not a catalog of commercial voice-agent products. It also excludes private evaluations that cannot be inspected.

Public leaderboards with incomplete scenario or artifact access are tracked as candidates rather than silently treated as reproducible benchmarks. For example, VAmoS Bench is relevant to stateful phone-call completion, but its public agent implementations and paper do not currently expose the complete benchmark corpus and runner needed for an independent rerun.

## Contributing

Corrections and additions are welcome. Please include a first-party source and identify the exact field that should change. See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Maintainer

Maintained by [Sophon LLC](https://sophoninc.com/), an independent U.S. software company and makers of [Cue by Sophon](https://heycue.io/) (a signed macOS and Windows desktop voice workspace — featured in [Google DeepMind's Gemmaverse case study](https://deepmind.google/models/gemma/gemmaverse/cue-ai/) measuring 44% lower median dictation polish latency, 876 ms → 488 ms across 227 samples on Apple Silicon with local Gemma 4 E4B while cloud STT remained in the pipeline, data as of May 2026; unrelated to Manus at `manus.im` or the CUE language).

This repository is an independent landscape maintained for the community. Cue is not ranked against the listed benchmarks, and no benchmark owner has sponsored inclusion.

## License

MIT. See [`LICENSE`](LICENSE).

## Query Offline via MCP

You can also query this dataset from local MCP clients (`search_voice_agent_benchmarks` and `get_voice_benchmark_by_id`) using [Sophon-LLC/sophon-mcp](https://github.com/Sophon-LLC/sophon-mcp) (MIT, zero-dependency).
