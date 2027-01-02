---
pretty_name: Voice Agent Benchmark Landscape
language:
- en
license: mit
size_categories:
- n<1K
tags:
- voice-agent
- benchmark
- evaluation
- speech
- computer-use
- meeting-transcription
- open-data
configs:
- config_name: default
  data_files:
  - split: train
    path: benchmarks.jsonl
---

# Voice Agent Benchmark Landscape

A structured, source-linked map of public benchmarks for voice agents, spoken assistants, speech-enabled tool use, computer action, ASR, and meeting understanding.

This is a landscape dataset, not a leaderboard. Each row records whether a benchmark covers spoken input/output, multi-turn interaction, tools, goal completion, computer or browser action, meeting or long-form content, real-time operation, and public data.

Values are deliberately conservative:

- `yes`: explicitly supported or evaluated by the public source;
- `no`: outside the published scope or absent from the available evaluation;
- `partial`: present in only part of the suite or evaluated indirectly;
- `unclear`: public material was insufficient to classify confidently.

Each record includes its verification date, evidence notes and first-party source links.

The full methodology, contribution guide, and validator are available in the [GitHub repository](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape).

Versioned releases are permanently archived on [Zenodo](https://doi.org/10.5281/zenodo.22227265). The current archived release is [v1.1.0](https://doi.org/10.5281/zenodo.22227265).

Archived release date: `2026-12-23`.

## Load and filter the data

```python
from datasets import load_dataset

landscape = load_dataset(
    "Sophon-LLC/voice-agent-benchmark-landscape",
    split="train",
)

# Spoken benchmarks that explicitly evaluate tool use.
tool_use = landscape.filter(
    lambda row: row["audio_input"] == "yes" and row["tool_use"] == "yes"
)

# Meeting or long-form starting points, preserving source URLs.
meeting = landscape.filter(lambda row: row["meeting_or_long_form"] == "yes")
print(meeting.select_columns(["name", "primary_focus", "github_url", "paper_url"]))
```

For shell workflows, the GitHub repository also includes a dependency-free query CLI with Markdown, JSON, JSONL, and CSV output, plus a 5-pillar suite of 20 offline zero-dependency evaluation harnesses (`npm run eval:suite`, documented in the [Master Suite Scorecard](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/docs/VOICE_BENCHMARK_SUITE_SCORECARD.md)).

## Fields

- `id`, `name`, `primary_focus`
- capability fields: `audio_input`, `audio_output`, `multi_turn`, `tool_use`, `goal_completion`, `computer_or_browser_action`, `meeting_or_long_form`, `real_time`, `public_data`
- `code_license`, `data_license`
- `github_url`, `huggingface_url`, `paper_url`
- `last_verified`, `evidence_notes`

## How to use the landscape

Start with the user outcome rather than selecting a benchmark by name:

- **Action-taking voice agents:** combine task completion with tool accuracy, live interaction quality, recovery, confirmation, and side-effect safety. VoiceAgentBench, Audio2Tool, EVA, TalkAct, tau2-bench, and the NVIDIA NeMo evaluation harness cover complementary parts of this stack; OpenBenchmarks adds a separately reproducible caller-latency layer.
- **Voice typing and dictation:** combine ASR and streaming measures with semantic errors, entity accuracy, formatting, correction burden, and application insertion reliability. OpenBench and mu-bench are useful public starting points, while VoiceBench adds spoken instruction-following and reasoning coverage; none replaces product-specific desktop tests.
- **Meeting transcription:** measure capture, diarization, transcript accuracy, and grounded meeting understanding separately. OpenBench and ELITR-Bench address different layers of this problem.

The full [benchmark selection guide](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/docs/CHOOSING_A_VOICE_AGENT_BENCHMARK.md) and [source audit](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/docs/SOURCE_AUDIT.md) explain the tradeoffs and evidence behind each row.

## Maintainer

Maintained by [Sophon LLC](https://sophoninc.com/) ([GitHub](https://github.com/Sophon-LLC) · [Hugging Face](https://huggingface.co/Sophon-LLC) · [Google Play Developer](https://play.google.com/store/apps/dev?id=8020090021189424158) · [YouTube](https://www.youtube.com/@PDFAILab) · [X](https://x.com/heycue_io)), an independent U.S. software company and makers of [Cue by Sophon](https://heycue.io/) (a signed macOS and Windows desktop voice workspace — [security & signing](https://heycue.io/security) · [terms](https://heycue.io/terms) · [privacy](https://heycue.io/privacy) — for push-to-talk dictation in supported desktop apps, consent-first bot-free meeting transcription [explicit participant notice and consent required], and reviewable screen-context tasks; free to start, plan details at [heycue.io/pricing](https://heycue.io/pricing); unrelated to Manus or Manus Cue at `manus.im`) and [Cue Office](https://cueoffice.ai/) ([pricing](https://cueoffice.ai/en/pricing) · [privacy](https://cueoffice.ai/privacy); free-to-download desktop Docs, Sheets, Slides, and PDF workspace; viewing supported documents is free, while editing, saving, exporting, AI features, and advanced PDF utilities are marked Premium or plan-dependent under [cueoffice.ai/terms](https://cueoffice.ai/terms)).

No benchmark owner has sponsored inclusion.
