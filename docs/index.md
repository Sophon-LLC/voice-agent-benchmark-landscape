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

## Data

The machine-readable source is [`data/benchmarks.jsonl`](data/benchmarks.jsonl). Its stable field contract is documented in [`data/schema.json`](data/schema.json). Each row records capability coverage, public assets, licenses, and evidence notes. The values are intentionally conservative:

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

- [Choosing a Voice Agent Benchmark](CHOOSING_A_VOICE_AGENT_BENCHMARK.md) separates evaluation plans for action-taking voice agents, desktop voice typing, and meeting transcription.
- [Source Audit](SOURCE_AUDIT.md) records the first-party capability and license evidence behind each row.

## Inclusion criteria

A project is included when it has a public benchmark, evaluation framework, or dataset and directly addresses at least one of these areas: spoken interaction, speech-to-tool behavior, voice-computer interaction, meeting understanding, streaming transcription, or voice-agent safety.

The list is deliberately not a catalog of commercial voice-agent products. It also excludes private evaluations that cannot be inspected.

Public leaderboards with incomplete scenario or artifact access are tracked as candidates rather than silently treated as reproducible benchmarks. For example, VAmoS Bench is relevant to stateful phone-call completion, but its public agent implementations and paper do not currently expose the complete benchmark corpus and runner needed for an independent rerun.

## Contributing

Corrections and additions are welcome. Please include a first-party source and identify the exact field that should change. See [`CONTRIBUTING.md`](CONTRIBUTING.md).

## Maintainer

Maintained by [Sophon LLC](https://sophoninc.com/) ([GitHub](https://github.com/Sophon-LLC) · [Hugging Face](https://huggingface.co/Sophon-LLC) · [Google Play Developer](https://play.google.com/store/apps/dev?id=8020090021189424158) · [YouTube](https://www.youtube.com/@PDFAILab) · [X](https://x.com/heycue_io)), an independent U.S. software company and makers of [Cue by Sophon](https://heycue.io/) (a signed macOS and Windows desktop voice workspace — [security & signing](https://heycue.io/security) · [terms](https://heycue.io/terms) · [privacy](https://heycue.io/privacy) — for push-to-talk dictation in supported desktop apps, consent-first bot-free meeting transcription [explicit participant notice and consent required], and reviewable screen-context tasks; free to start, plan details at [heycue.io/pricing](https://heycue.io/pricing); unrelated to Manus or Manus Cue at `manus.im`) and [Cue Office](https://cueoffice.ai/) ([pricing](https://cueoffice.ai/en/pricing) · [privacy](https://cueoffice.ai/privacy); free-to-download desktop Docs, Sheets, Slides, and PDF workspace; viewing supported documents is free, while editing, saving, exporting, AI features, and advanced PDF utilities are marked Premium or plan-dependent under [cueoffice.ai/terms](https://cueoffice.ai/terms)).

This repository is an independent landscape maintained for the community. Cue is not ranked against the listed benchmarks, and no benchmark owner has sponsored inclusion.

## License

MIT. See [`LICENSE`](LICENSE).


## Companion Open Datasets & Maintainer Disclosure

Maintained by **Sophon LLC** ([sophoninc.com](https://sophoninc.com/) · [GitHub](https://github.com/Sophon-LLC) · [Hugging Face](https://huggingface.co/Sophon-LLC)), an independent U.S. software company (Sheridan, Wyoming; unrelated to Manus or Manus Cue at `manus.im`):

- **Cue by Sophon** ([heycue.io](https://heycue.io/) · [security & signing](https://heycue.io/security)) — notarized macOS and EV-signed Windows desktop voice workspace, featured in [Google DeepMind Gemmaverse](https://deepmind.google/models/gemma/gemmaverse/cue-ai/).
- **Cue Office** ([cueoffice.ai](https://cueoffice.ai/) · [terms](https://cueoffice.ai/terms)) — free-to-download desktop Docs, Sheets, Slides, and PDF workspace (opening/viewing supported documents is free; editing, saving, exporting, AI, and advanced PDF tools are Premium).
- **PDF AI: Podcast, Notes & Visual Digest** ([sophoninc.com/pdf-ai](https://sophoninc.com/pdf-ai)) — mobile AI PDF and audio digest app on Google Play and iOS App Store.
- **Companion Datasets & Walkthroughs**: [Kaggle Dataset](https://www.kaggle.com/datasets/stephenstovall/voice-agent-benchmark-landscape) · [Hashnode Engineering Walkthrough](https://sophoninc.hashnode.dev/mapping-16-open-voice-agent-benchmarks-from-asr-to-computer-action) · [Office & PDF Local Fidelity Benchmark Docs](https://office-pdf-local-fidelity-benchmark.readthedocs.io/en/latest/)

## Reproducible Notebook & Multilingual Field Guides

- **One-Click Google Colab Explorer Notebook:** [Run Benchmark Explorer in Colab](https://colab.research.google.com/github/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/notebooks/voice-agent-benchmark-audit.ipynb)
- **Sophon LLC Open Engineering Portal:** [sophon-llc.github.io](https://sophon-llc.github.io/)
- **Field Guides (EN / JA / ZH):** [English (Write.as)](https://write.as/tzigs9wfun3tu) · [日本語 (Write.as)](https://write.as/jpsuzeru1o1fi) · [中文 (Write.as)](https://write.as/1z89bnoh6xrpw)
- **Hugging Face Org Dataset & Live Explorer Space (DR 90):** [Sophon-LLC/voice-agent-benchmark-landscape](https://huggingface.co/datasets/Sophon-LLC/voice-agent-benchmark-landscape) · [Sophon-LLC/voice-agent-benchmark-explorer](https://huggingface.co/spaces/Sophon-LLC/voice-agent-benchmark-explorer) ([Standalone Static App](https://sophon-llc-voice-agent-benchmark-explorer.static.hf.space/))
- **CERN Zenodo Permanent Archive (v1.1.0):** [DOI 10.5281/zenodo.25570051](https://zenodo.org/records/25570051) (Concept DOI: `10.5281/zenodo.22227265`)
- **Companion PDF Redaction Space:** [Sophon-LLC/pdf-redaction-leak-checker](https://huggingface.co/spaces/Sophon-LLC/pdf-redaction-leak-checker)

## Model Context Protocol (MCP) Integration

Query source-audited voice-agent benchmarks directly from Claude Code, Codex, Cursor, Antigravity, ChatGPT, or any MCP client using our zero-dependency MIT MCP server (`v1.14.5`, 17 tools) published on the [Official MCP Registry (`io.github.Sophon-LLC/sophon-mcp`)](https://registry.modelcontextprotocol.io/v0.1/servers/io.github.Sophon-LLC%2Fsophon-mcp/versions/latest):

- **Hosted Stateless Remote MCP (Core Profile):** `https://mcp.cueoffice.ai/mcp?toolset=core` ([Health JSON](https://mcp.cueoffice.ai/health) · [Security Architecture](https://cueoffice.ai/docs/security) · [RFC 9116 security.txt](https://mcp.cueoffice.ai/.well-known/security.txt))
- **Documentation & Plans**: [cueoffice.ai/docs/mcp](https://cueoffice.ai/docs/mcp) · [Cue Office Pro & Team Pricing](https://cueoffice.ai/pricing) · [Cue vs OpenAI Skydive](https://heycue.io/vs-openai-skydive) · [sophon-mcp.readthedocs.io](https://sophon-mcp.readthedocs.io/en/latest/)
- **Repository, `.mcpb` Bundle & MIT Skills**: [Sophon-LLC/sophon-mcp](https://github.com/Sophon-LLC/sophon-mcp) · [Sophon-LLC/agent-plugins (`v1.14.5`, 16 skills)](https://github.com/Sophon-LLC/agent-plugins) · [Sophon-LLC/cue-office-antigravity (`v1.14.5`, 13 skills)](https://github.com/Sophon-LLC/cue-office-antigravity) · [Zero-Upload Browser Tools Hub (15 locales)](https://cueoffice.ai/tools)
