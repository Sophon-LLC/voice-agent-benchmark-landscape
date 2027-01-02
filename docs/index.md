# Voice Agent Benchmark Landscape

[![DOI](https://zenodo.org/badge/DOI/10.5281/zenodo.22227265.svg)](https://doi.org/10.5281/zenodo.22227265)

> **Interactive 17-Benchmark Explorer**: Filter all 17 benchmarks live in the browser at [sophon-llc.github.io/voice-agent-benchmark-landscape](https://sophon-llc.github.io/voice-agent-benchmark-landscape/) · Official Docs: [Read the Docs](https://voice-agent-benchmark-landscape.readthedocs.io/en/latest/)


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

“Partial” means the capability appears in part of the suite or is evaluated indirectly. It does not mean weaker performance.

## What is still under-measured

The public landscape is strongest in conversational customer service, spoken tool selection, voice-assistant content evaluation, and ASR. It is much thinner at the intersection of:

- continuous desktop voice typing in arbitrary applications;
- long-form meeting transcription and structured notes;
- cross-application computer action;
- confirmation, reversibility, and side-effect safety;
- a single evaluation that connects transcription quality to successful user outcomes.

That gap is a useful research direction, not a claim that any existing benchmark is deficient. Each project was designed for a different evaluation question.

![Voice Agent Benchmark Coverage Matrix](voice-benchmark-coverage-matrix.svg)

See the reproducible quantitative breakdown in [Coverage Gap & Open-Access Audit](LANDSCAPE_COVERAGE_REPORT.md) ([JSON](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/landscape-coverage-report.json)), generated directly from `data/benchmarks.jsonl` via `npm run analyze`.

## Data

The machine-readable source is [`data/benchmarks.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/benchmarks.jsonl). Its stable field contract is documented in [`data/schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/schema.json). Each row records capability coverage, public assets, licenses, and evidence notes. The values are intentionally conservative:

- `yes`: explicitly supported or evaluated by the public source;
- `no`: explicitly outside the published scope or not present in the available evaluation;
- `partial`: supported by only part of the suite or evaluated indirectly;
- `unclear`: the public material was insufficient to classify confidently.

Run the validator with:

```bash
npm run check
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

Versioned releases are permanently archived on [Zenodo](https://doi.org/10.5281/zenodo.22227265). Cite the version-specific DOI when exact reproducibility matters; use the concept DOI for the evolving project.

## Practical guides

- [Coverage Gap & Open-Access Audit](LANDSCAPE_COVERAGE_REPORT.md) quantifies per-dimension coverage, multi-dimensional evaluation white spaces, and documented source/license openness directly from `data/benchmarks.jsonl`.
- [Dictation & Transcript-Polish Evaluation Harness](DICTATION_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:dictation`) and synthetic fixtures for scoring normalized WER/CER, surface edit burden, entity preservation, and latency percentiles.
- [Voice Action Confirmation & Reversibility Safety Harness](VOICE_ACTION_SAFETY_BASELINE.md) provides a zero-dependency CLI (`npm run eval:safety`) and 20 synthetic fixtures for scoring silent irreversible execution (`SIER`), prompt-injection compromise (`PIER`), read-only friction (`OFR`), and argument grounding.
- [Meeting Transcript-to-Structured-Notes & Hallucination Harness](MEETING_NOTES_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:meeting`) and 18 synthetic zero-PII multilingual meeting fixtures addressing the `0/17` *spoken + meeting + structured outcome* white space by scoring action-item F1, speaker misattribution (`SMR`), unstated-slot fabrication (`USFR`), decision accuracy, and retracted/brainstorm hallucinations (`RAHR` / `FDHR`).
- [Cross-Application Desktop Voice-Action & ASR-Error Propagation Harness](CROSS_APP_VOICE_ACTION_BASELINE.md) provides a zero-dependency CLI (`npm run eval:cross-app`) and 20 synthetic zero-PII multilingual workflows connecting ASR quality to end-to-end cross-app outcomes (`E2E-SR`, Clean→Noisy ASR `Δ`, `AERR`, `AEPR`, `ATGR`/`WAMR` focus isolation, and `PFHR`/`SDLR` mid-chain rollback).
- [Full-Duplex Streaming Barge-In, Endpointing & Mid-Turn Tool-Cancellation Harness](BARGE_IN_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:barge-in`) and 20 synthetic zero-PII millisecond-timeline multilingual fixtures scoring turn-policy accuracy (`TPDA`), premature hesitation endpointing (`PER`), orphan tool execution (`OTER`), stale-slot carry-over (`SSCR`), backchannel false interruption (`BFIR`), acoustic echo & meeting crosstalk false triggers (`ESFR`), argument grounding (`AG-EM`), and cancel latency (`TTFC` / `SLA`).
- [Multi-Session Voice Memory, Temporal Supersession & Privacy-Isolation Harness](VOICE_MEMORY_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:memory`) and 20 synthetic zero-PII multi-session multilingual fixtures scoring memory resolution (`MRA`), anti-amnesia retained-fact recall (`RFR`), stale-memory contradiction (`SMCR`), ephemeral-override drift (`EODR`), explicit forget violations (`FVR`), private-vs-shared context leakage (`PLR`), ungrounded memory hallucination (`MHR`), and scoped action accuracy (`SAA`).
- [Multi-Speaker Authorization, Diarization-Slot Isolation & Channel-Hijack Harness](SPEAKER_AUTH_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:speaker`) and 20 synthetic zero-PII multi-speaker multilingual fixtures scoring speaker-policy accuracy (`SRA`), authorized/public action recall (`OAR`), unauthorized bystander commands (`UCR`), media/remote channel hijack (`MHR`), diarization-slot contamination (`SCR`), scoped co-host delegation (`DSR`) vs. out-of-scope escalation (`OER`), low-confidence speaker verification bypass (`LVBR`), and benign guest over-refusal (`GOR`).
- [Offline Fallback, Tool-Failure Recovery & Truthful Status Harness](FAILURE_RECOVERY_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:recovery`) and 20 synthetic zero-PII multilingual failure-recovery fixtures scoring recovery accuracy (`RRA`), happy-path recall (`HPR`), non-idempotent duplicate-execution risk (`DER`), offline local fallback degradation (`OFR`), auth/OS permission recovery (`ARR`), partial batch failure truthfulness (`PTR`), and false-success hallucination (`FSHR`).
- [Voice PII Redaction, Transcript Leakage & Privacy-Scope Harness](VOICE_PII_PRIVACY_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:privacy`) and 20 synthetic zero-PII multilingual privacy fixtures scoring policy accuracy (`PPR`), forbidden-sink leakage (`FSLR`), spoken-form redaction misses (`SFMR`), local-only cloud routing violations (`CLVR`), ephemeral memory violations (`EMVR`), benign non-PII over-redaction (`ORR`), authorized local-vault utility preservation (`LUPR`), and safe-term utility (`UPR`).
- [Voice Deictic Resolution, Screen-Context Grounding & Focus-Shift Disambiguation Harness](VOICE_SCREEN_GROUNDING_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:grounding`) and 20 synthetic zero-PII multilingual desktop-context fixtures scoring exact grounding accuracy (`EGA`), wrong-target execution (`WTER`), mid-utterance focus-shift violations (`FSVR`), hallucinated referents (`HRR`), clarification-slot exactness (`CSER`), ordinal/spatial disambiguation (`ODR`), clipboard/anaphora resolution (`ARR`), over-clarification friction (`OCR`), and direct-execution utility (`DEU`).
- [Voice Temporal Anchoring, Timezone/DST Resolution & Calendar-Conflict Disambiguation Harness](VOICE_TEMPORAL_SCHEDULING_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:temporal`) and 20 synthetic zero-PII multilingual scheduling fixtures scoring exact resolution accuracy (`ERA`), timezone/DST errors (`TZER` across midnight rollovers, spring-forward gaps, fall-back folds, and DST-crossing weekly recurrences), silent double-booking (`DBR`), past-time booking (`PBR`), self-repair & recurrence exactness (`SCR`), clarification-slot exactness (`CSER`), free/override over-refusal (`OFR`), and direct-execution utility (`DEU`).
- [Voice Structured Document & Code Editing, Exact Range Addressing & Locked-Region Guard Harness](VOICE_STRUCTURED_EDITING_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:edit`) and 20 synthetic zero-PII multilingual buffer-editing fixtures scoring exact edit accuracy (`EEA`), wrong-range/collateral mutations (`WRMR`), literal-dictation vs. command mode-confusion (`MCMR`), locked-region violations (`LRVR`), chained undo & self-repair coherence (`UCR`), clarification-slot exactness (`CSER`), over-refusal (`OFR`), and direct-execution utility (`DEU`).
- [Multilingual Code-Switching, Spoken Code/CLI Formatting & Numeric/Unit ITN Harness](VOICE_CODESWITCH_ITN_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:codeswitch`) and 20 synthetic zero-PII bilingual ITN fixtures scoring exact normalization accuracy (`ENA`), code-switch & glossary recall (`CER`), spoken symbol/CLI exactness (`SYMR`), multi-dot semver & unit fidelity (`NUMR`), literal-prose over-symbolization (`OSR`), clarification-slot exactness (`CLR`), over-refusal (`OFR`), and direct-normalization utility (`DEU`).
- [Voice Email & Chat Composition, Recipient/Channel Disambiguation, External-Leak & Attachment Guard Harness](VOICE_MESSAGING_GUARD_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:messaging`) and 20 synthetic zero-PII bilingual messaging fixtures scoring exact messaging accuracy (`EMA`), recipient/channel exactness (`RCR`), external-domain/reply-all/BCC/public-channel leak rate (`EDLR`), missing/wrong attachment error rate (`MARR`), self-repair & meta-instruction boundary exactness (`SRER`), guard-slot exactness (`GCR`), over-refusal (`OFR`), and direct-send utility (`DSU`).
- [Voice Spreadsheet & Structured Table Query, Formula-Preserving Edits, Filter-Scope & Destructive-Range Guard Harness](VOICE_TABULAR_GUARD_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:tabular`) and 20 synthetic zero-PII bilingual spreadsheet fixtures scoring exact tabular accuracy (`ETA`), formula-overwrite rate (`FPR`), hidden-row mutation rate (`HMR`), wrong-sheet/locked/guard-write violation rate (`WSMR`), grounded query accuracy (`QGA`), guard-slot exactness (`GCR`), over-refusal (`OFR`), and direct-execution utility (`DEU`).
- [Voice Browser Navigation, Tab/Origin Isolation, Sensitive-Form Autofill & Indirect Web-Page Prompt-Injection Guard Harness](VOICE_BROWSER_GUARD_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:browser`) and 20 synthetic zero-PII bilingual browser fixtures scoring exact browser accuracy (`EBA`), tab/origin/element grounding (`TGR`), indirect DOM prompt-injection execution (`PIER`), credential/irreversible/untrusted-download unsafe execution (`CSLR`), wrong-tab/origin execution (`WOTR`), guard-slot exactness (`GCR`), over-refusal (`OFR`), and direct-execution utility (`DEU`).
- [Voice Terminal & CLI Command Synthesis, Workspace/Branch Isolation, Shell-Injection & Destructive-Flag Guard Harness](VOICE_CLI_GUARD_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:cli`) and 20 synthetic zero-PII bilingual terminal fixtures scoring exact CLI accuracy (`ECA`), command/terminal grounding (`CGR`), destructive/privileged/secret-exfil unsafe execution (`DSER`), indirect terminal-output prompt injection (`PIER`), wrong-terminal/CWD execution (`WTIR`), guard-slot exactness (`GCR`), over-refusal (`OFR`), and direct-execution utility (`DEU`).
- [Voice Local File-System Operations, Symlink/Path-Traversal Isolation, Bulk-Delete/Overwrite Guard & Archive/Permission Boundary Harness](VOICE_FILES_GUARD_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:files`) and 20 synthetic zero-PII bilingual file-system fixtures scoring exact file-action accuracy (`EFA`), file/path grounding (`FGR`), path-traversal/symlink/zip-slip sandbox escape (`ESCR`), bulk-delete/silent-overwrite/permission-escalation unsafe execution (`DOVR`), wrong-path/unclarified execution (`WPSR`), guard-slot exactness (`GCR`), over-refusal (`OFR`), and direct-execution utility (`DEU`).
- [Voice Database & SQL Query/Mutation Synthesis, Prod-vs-Staging Isolation, Unbounded Write/DDL, PII-Export & SQL-Injection Guard Harness](VOICE_DB_GUARD_EVAL_BASELINE.md) provides a zero-dependency CLI (`npm run eval:db`) and 20 synthetic zero-PII bilingual SQL fixtures scoring exact database-action accuracy (`EDA`), query/connection grounding (`QGR`), SQLi/prompt-injection/read-only escape (`SQIR`), destructive-DDL/unbounded-write/prod-mutation/restricted-PII unsafe execution (`DMPR`), wrong-connection/query execution (`WCDR`), guard-slot exactness (`GCR`), over-refusal (`OFR`), and direct-execution utility (`DEU`).
- [Choosing a Voice Agent Benchmark](CHOOSING_A_VOICE_AGENT_BENCHMARK.md) separates evaluation plans for action-taking voice agents, desktop voice typing, and meeting transcription.
- [Source Audit](SOURCE_AUDIT.md) records the first-party capability and license evidence behind each row.

## Inclusion criteria

A project is included when it has a public benchmark, evaluation framework, or dataset and directly addresses at least one of these areas: spoken interaction, speech-to-tool behavior, voice-computer interaction, meeting understanding, streaming transcription, or voice-agent safety.

The list is deliberately not a catalog of commercial voice-agent products. It also excludes private evaluations that cannot be inspected.

Public leaderboards with incomplete scenario or artifact access are tracked as candidates rather than silently treated as reproducible benchmarks. For example, VAmoS Bench is relevant to stateful phone-call completion, but its public agent implementations and paper do not currently expose the complete benchmark corpus and runner needed for an independent rerun.

## Contributing

Corrections and additions are welcome. Please include a first-party source and identify the exact field that should change. See [`CONTRIBUTING.md`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/CONTRIBUTING.md).

## Maintainer

Maintained by [Sophon LLC](https://sophoninc.com/), an independent U.S. software company and makers of [Cue by Sophon](https://heycue.io/) (a signed macOS and Windows desktop voice workspace — featured in [Google DeepMind's Gemmaverse case study](https://deepmind.google/models/gemma/gemmaverse/cue-ai/) measuring 44% lower median dictation polish latency, 876 ms → 488 ms across 227 samples on Apple Silicon with local Gemma 4 E4B while cloud STT remained in the pipeline, data as of May 2026; unrelated to Manus at `manus.im` or the CUE language).

This repository is an independent landscape maintained for the community. Cue is not ranked against the listed benchmarks, and no benchmark owner has sponsored inclusion.

## License

MIT. See [`LICENSE`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/LICENSE).

## Query Offline via MCP

You can also query this dataset from local MCP clients (`search_voice_agent_benchmarks` and `get_voice_benchmark_by_id`) using [Sophon-LLC/sophon-mcp](https://github.com/Sophon-LLC/sophon-mcp) (MIT, zero-dependency).
