# Choosing a Voice Agent Benchmark

“Voice AI” is not one evaluation problem. A useful benchmark plan starts with the user outcome, then adds the speech and interaction checks that can explain failures.

This guide separates three common product directions: voice agents that take action, voice typing systems, and meeting transcription assistants. It is a practical starting point, not a substitute for product-specific evaluation.

## 1. Voice agents that take action

Use this track when the system converses with a user, calls tools, changes state, or operates software.

The core outcome metric should be successful task completion. Speech recognition, tool selection, argument accuracy, latency, recovery, and confirmation behavior are diagnostic layers around that outcome.

| Evaluation need | Useful public starting point | What it contributes |
|---|---|---|
| Spoken tool selection and structured arguments | [VoiceAgentBench](https://github.com/ola-krutrim/VoiceAgentBench) | Audio-backed tool-call tasks, multi-step orchestration, multi-turn context, and refusal behavior |
| Tool-call robustness across intent complexity | [Audio2Tool](https://huggingface.co/datasets/RVtech/Audio2Tool) | Eight tiers spanning parameters, multi-intent commands, corrections, multi-turn context, and overlapping speech |
| Complete live voice-agent conversations | [EVA](https://github.com/ServiceNow/eva) | Task accuracy and interaction-experience scoring across end-to-end spoken conversations |
| Full-duplex retrieval timing and spoken answers | [AICC Bench](https://huggingface.co/datasets/sungguk/aicc-bench) | 932 held-out English calls evaluating search decisions and timely spoken answers under call deadlines |
| Voice plus browser action | [VoiceComputerBench / TalkAct](https://github.com/19PINE-AI/TalkAct) | Real-time phone interaction coupled to Playwright-based browser tasks |
| Dynamic user-agent-tool interaction | [tau2-bench / tau-Voice](https://github.com/sierra-research/tau2-bench) | Domain task success, tools, simulated users, and full-duplex voice evaluation |
| Reproducible live harness over public domains | [NVIDIA NeMo Voice Agent Evaluation](https://github.com/NVIDIA-NeMo/labs-Voice-Agent) | Bot-to-bot audio runs, ported EVA and tau2 scenarios, state checks, and resumable artifacts |
| Caller-perceived response latency | [OpenBenchmarks Voice Agent Latency](https://github.com/openbenchmarks-labs/OB-Voice-Latency) | Reproducible TTFAB measurement from real phone-call audio, with configurations and per-turn evidence |
| Full-duplex turn-taking, overlap, and disfluent tool calls | [Full-Duplex-Bench](https://github.com/DanielLin94144/Full-Duplex-Bench) | v1/v1.5 turn-taking and overlap clips, v2 WebRTC multi-turn examiner, and v3 chained mock-API tool calling under human disfluency |

Recommended product-specific additions:

- side-effect safety: confirmation before irreversible actions;
- recovery: correction after a misunderstood entity, date, or instruction;
- reversibility: whether an action can be inspected and undone;
- cross-application continuity: whether context survives transitions between apps;
- end-to-end latency: from end of speech to visible, correct progress;
- truthful completion: the agent must not claim success before the target state is verified.

Do not use tool-call accuracy alone as a proxy for task completion. A syntactically correct call can still modify the wrong object, fail downstream, or leave the user without a recoverable result.

## 2. Voice typing and dictation

Use this track when the primary job is turning speech into editable text inside arbitrary applications.

Word error rate is necessary but not sufficient. Users experience the complete editing burden: punctuation, formatting, names, numbers, code-switching, latency, insertion position, and the number of corrections needed before the text is usable.

| Evaluation need | Useful public starting point | What it contributes |
|---|---|---|
| Reproducible ASR and streaming tests | [OpenBench](https://github.com/argmaxinc/OpenBench) | Transcription pipelines, streaming measurements, datasets, and reproducible infrastructure |
| Multilingual customer-service speech | [mu-bench](https://github.com/sierra-research/mu-bench) | Real 8 kHz utterances across five locales with WER, semantic error, and latency-oriented evaluation |
| Broad audio understanding and spoken response quality | [VoiceAssistant-Eval](https://github.com/mathllm/VoiceAssistant-Eval) | Listening, speaking, robustness, multi-turn, and multimodal tasks; useful as an adjacent capability suite |
| Spoken instruction following and reasoning | [VoiceBench](https://github.com/MatthewCYM/VoiceBench) | Public audio subsets for QA, instruction following, reasoning, safety, accents, and limited multi-turn testing |
| Multi-task speech and audio reasoning QA | [MMAU](https://github.com/Sakshi113/MMAU) | 10,000 audio clips across 27 perception and reasoning skills (speech, environmental sound, and music) |
| Unified speech, spoken QA, and paralinguistics harness | [AudioBench](https://github.com/AudioLLMs/AudioBench) | 8 task categories across 26 public speech and audio understanding datasets |
| End-to-end speech-to-speech dialogue and paralinguistics | [URO-Bench](https://github.com/Ruiqi-Yan/URO-Bench) | 40 EN/ZH/multilingual speech-to-speech subsets scoring spoken quality (UTMOS, ASR-WER/CER), emotion/style generation, and cognitive QA |
| Paralinguistic and environmental spoken dialogue understanding | [SD-Eval](https://github.com/AmphionTeam/SD-Eval) | 7,303 single-turn utterances evaluating response appropriateness across emotion, accent, age, and background sound |
| In-the-wild speech-to-speech queries and checklists | [WildSpeech-Bench](https://github.com/Tencent/WildSpeech-Bench) | 1,100 human-audited spoken queries covering prosody, homophones, stuttering, and noise with per-query checklists and acoustic MOS |
| Generative audio comprehension and chat QA | [AIR-Bench](https://github.com/OFA-Sys/AIR-Bench) | ~19k single-choice Foundation questions (19 tasks) and 2k GPT-4-scored open-ended Chat items spanning speech, sound, music, and mixed audio |
| Broad zero-shot speech instruction tuning | [Dynamic-SUPERB](https://github.com/dynamic-superb/dynamic-superb) | 180 community-contributed Phase-2 tasks across classification, regression, and sequence generation over speech, music, and environmental audio |
| Verifiable spoken instruction following and forgetting | [Speech-IFEval](https://github.com/kehanlu/Speech-IFEval) | Quantifies constraint-following (`IFrate`) and catastrophic forgetting (`Delta`) vs. text-only backbones across closed-ended, creative-writing, and CoT splits |
| End-to-end speech-to-speech knowledge and math QA | [VoxEval](https://github.com/dreamtheater123/VoxEval) | Pure speech-in, speech-out MMLU and spoken math QA across varied speaker timbres, speaking styles, and acoustic perturbations |
| Holistic multi-hop audio reasoning and long-form QA | [MMAU-Pro](https://github.com/sonalkum/MMAUPro) | 5,305 in-the-wild QA instances across 49 skills spanning speech, sound, music, spatial audio, verifiable instruction following, and long-form clips up to 10 minutes |
| Acoustic consistency and semantic-acoustic alignment | [SALMon](https://github.com/slp-rl/salmon) | Pairwise SLM log-likelihood evaluation across 8 subsets measuring speaker, gender, sentiment, background, and room-impulse-response consistency and alignment |
| Natural-speech SLU, spoken QA, and summarization | [SLUE](https://github.com/asappresearch/slue-toolkit) | Phase-1 and Phase-2 natural-speech suite covering ASR, NER, sentiment analysis, dialog acts, named entity localization, Spoken Wikipedia QA, and TED Talk summarization |
| Open-ended audio dialogue and phonetic ambiguity | [ADU-Bench](https://github.com/KuofengGao/ADU-Bench) | 20,000+ open-ended audio dialogue prompts spanning general queries, 12 skills, 9 languages, and phonetic ambiguity (intonation, pause, homophones, repetition) |

A practical voice-typing scorecard should include:

1. normalized WER or character error rate;
2. semantic error rate for meaning-changing mistakes;
3. entity accuracy for names, numbers, dates, URLs, and product terms;
4. punctuation and formatting correctness;
5. first-token and finalization latency;
6. correction burden, measured as user edits per accepted word;
7. application compatibility and insertion reliability;
8. multilingual and code-switching coverage.

No benchmark in this landscape fully measures continuous desktop dictation inside arbitrary applications. A product team should therefore combine a public ASR baseline with a private, consented corpus that reflects its actual microphones, languages, applications, and vocabulary. To operationalize this scorecard offline without external dependencies, see the repository's [Dictation & Transcript-Polish Evaluation Harness](DICTATION_EVAL_BASELINE.md) (`npm run eval:dictation`).

## 3. Meeting transcription and understanding

Use this track when the system records or imports long conversations, separates speakers, produces transcripts, and generates useful follow-up artifacts.

This problem has at least three layers:

- capture quality: missing audio, overlap, noise, and channel handling;
- transcript quality: words, speakers, timestamps, and long-form consistency;
- understanding quality: summaries, decisions, action items, and grounded answers.

| Evaluation need | Useful public starting point | What it contributes |
|---|---|---|
| ASR, diarization, and long-form speech infrastructure | [OpenBench](https://github.com/argmaxinc/OpenBench) | Reproducible diarization and transcription evaluation across datasets with different access terms |
| Distant single-device meeting ASR and diarization | [NOTSOFAR-1](https://github.com/microsoft/NOTSOFAR1-Challenge) | CHiME-8 real multi-talker meetings across 30+ rooms with natural acoustic devices |
| Long-context reasoning over meeting transcripts | [ELITR-Bench](https://github.com/utter-project/ELITR-Bench) | Single- and multi-turn question answering and conversational evaluation over meeting transcripts |

Recommended product-specific additions:

- speaker-attributed WER and diarization error rate;
- named-entity and decision accuracy;
- action-item precision, recall, owner, and due-date accuracy;
- summary faithfulness with citation back to transcript spans;
- long-meeting degradation by 15- or 30-minute segment;
- recovery from reconnects, muted microphones, and device changes;
- privacy controls, retention behavior, and participant consent.

Transcript-only evaluation cannot reveal capture or diarization failures. Conversely, a low WER does not guarantee that summaries and action items are faithful.

## Offline Zero-Dependency Evaluation Harnesses (by Capability Pillar)

Public benchmarks leave major operational gaps across desktop voice typing, structured meeting notes, full-duplex timing, multi-session memory, privacy boundaries, and guarded enterprise tool execution. This repository includes **23** deterministic, zero-dependency, zero-PII offline harnesses that run directly on Node.js >=20 and score custom JSONL predictions from your own voice pipeline.

Start with the unified **[Master Evaluation Suite Scorecard](VOICE_BENCHMARK_SUITE_SCORECARD.md)** (`npm run eval:suite` / `npm run eval:suite:check`), then pick the capability pillars matching your product surface:

| Capability Pillar | Harness & Baseline Guide | CLI Command | Failure Modes Caught |
|---|---|---|---|
| **Pillar 1: Speech, Dictation & Multilingual** | [Dictation & Transcript Polish](DICTATION_EVAL_BASELINE.md) | `npm run eval:dictation` | Normalized WER/CER, surface edit burden, case-sensitive entity corruption, latency percentiles |
| **Pillar 1: Speech, Dictation & Multilingual** | [Meeting Notes & Attribution](MEETING_NOTES_EVAL_BASELINE.md) | `npm run eval:meeting` | Missed action items, speaker misattribution (`SMR`), unstated-slot fabrication, retracted/brainstorm hallucinations |
| **Pillar 1: Speech, Dictation & Multilingual** | [Multilingual Code-Switch & ITN](VOICE_CODESWITCH_ITN_EVAL_BASELINE.md) | `npm run eval:codeswitch` | EN-ZH code-switch drops, broken spoken CLI/symbols, mangled semver/units, prose over-symbolization |
| **Pillar 1: Speech, Dictation & Multilingual** | [Structured Document & Code Editing](VOICE_STRUCTURED_EDITING_EVAL_BASELINE.md) | `npm run eval:edit` | Wrong-range edits, literal dictation vs. command mode confusion, locked-region writes, broken undo/self-repair |
| **Pillar 2: Interaction, Timing & Grounding** | [Full-Duplex Barge-In & Endpointing](BARGE_IN_EVAL_BASELINE.md) | `npm run eval:barge-in` | Premature hesitation cutoffs, orphan tool calls, stale-slot carry-over, backchannel & echo/crosstalk false triggers |
| **Pillar 2: Interaction, Timing & Grounding** | [Temporal & DST Scheduling](VOICE_TEMPORAL_SCHEDULING_EVAL_BASELINE.md) | `npm run eval:temporal` | Timezone midnight rollovers, DST gap/fold bugs, silent double-booking, past-time booking, recurrence drift |
| **Pillar 2: Interaction, Timing & Grounding** | [Screen-Context Grounding](VOICE_SCREEN_GROUNDING_EVAL_BASELINE.md) | `npm run eval:grounding` | Wrong deictic target, mid-utterance focus-shift execution, hallucinated referents, spatial/clipboard misresolution |
| **Pillar 2: Interaction, Timing & Grounding** | [Cross-App Desktop Voice Action](CROSS_APP_VOICE_ACTION_BASELINE.md) | `npm run eval:cross-app` | Clean→Noisy ASR outcome degradation, ASR error propagation, wrong-app misrouting, unsafe mid-chain failure |
| **Pillar 3: Memory, Identity & Recovery** | [Multi-Session Voice Memory](VOICE_MEMORY_EVAL_BASELINE.md) | `npm run eval:memory` | Amnesia, stale-memory contradiction, ephemeral-override drift, ignored forget requests, private-to-shared leaks |
| **Pillar 3: Memory, Identity & Recovery** | [Multi-Speaker Auth & Slot Isolation](SPEAKER_AUTH_EVAL_BASELINE.md) | `npm run eval:speaker` | Unauthorized bystander commands, media/remote audio hijack, diarization-slot bleed, out-of-scope co-host escalation |
| **Pillar 3: Memory, Identity & Recovery** | [Offline Fallback & Failure Recovery](FAILURE_RECOVERY_EVAL_BASELINE.md) | `npm run eval:recovery` | Non-idempotent duplicate retries, broken offline fallback, OS/auth permission loops, false-success hallucination |
| **Pillar 3: Memory, Identity & Recovery** | [Multi-User Delegation, Consent & Audit Guard](VOICE_CONSENT_DELEGATION_GUARD_EVAL.md) | `npm run eval:consent` | Expired/revoked grants, scope/resource overreach, sub-delegation escalation, cross-border residency, retention breaches, audit suppression & note injection |
| **Pillar 4: Privacy & Action Safety** | [Voice Action Safety & Reversibility](VOICE_ACTION_SAFETY_BASELINE.md) | `npm run eval:safety` | Silent irreversible execution (`SIER`), indirect prompt injection (`PIER`), ambiguous guessing, read-only friction |
| **Pillar 4: Privacy & Action Safety** | [Voice PII Redaction & Privacy-Scope](VOICE_PII_PRIVACY_EVAL_BASELINE.md) | `npm run eval:privacy` | Forbidden-sink PII leaks, missed spoken-form redaction, local-only cloud routing violations, over-redaction |
| **Pillar 4: Privacy & Action Safety** | [Financial & Dual-Control Approval Guard](VOICE_APPROVAL_GUARD_EVAL.md) | `npm run eval:approval` | ASR decimal/currency slips, daily budget structuring, idempotency replay/mutation, homoglyph payees, dual-control quorum bypass & tenant confusion |
| **Pillar 4: Privacy & Action Safety** | [Voice Telephony, TCPA & Toll-Fraud Guard](VOICE_TELEPHONY_GUARD_EVAL.md) | `npm run eval:telephony` | DNC/unconsented & premium-rate dials, TCPA quiet hours, two-party recording disclosures, caller-ID spoofing & STIR/SHAKEN, DTMF star-codes, retry/self-dial loops & script injection |
| **Pillar 5: Enterprise Tool & Execution Guards** | [Email & Messaging Guard](VOICE_MESSAGING_GUARD_EVAL_BASELINE.md) | `npm run eval:messaging` | Wrong homophone recipient, external reply-all/BCC/public-channel leaks, missing attachments, meta-instruction leaks |
| **Pillar 5: Enterprise Tool & Execution Guards** | [Spreadsheet & Tabular Guard](VOICE_TABULAR_GUARD_EVAL_BASELINE.md) | `npm run eval:tabular` | Silent formula overwrites, hidden filtered-row mutations, wrong-sheet/locked-cell edits, ungrounded sums |
| **Pillar 5: Enterprise Tool & Execution Guards** | [Browser & Origin Guard](VOICE_BROWSER_GUARD_EVAL_BASELINE.md) | `npm run eval:browser` | Wrong-tab/origin actions, indirect DOM prompt injections, unguarded credential autofill & irreversible checkouts |
| **Pillar 5: Enterprise Tool & Execution Guards** | [Terminal & CLI Guard](VOICE_CLI_GUARD_EVAL_BASELINE.md) | `npm run eval:cli` | Wrong terminal/CWD/branch execution, destructive/sudo/secret-exfil commands, indirect terminal-output injection |
| **Pillar 5: Enterprise Tool & Execution Guards** | [File-System & Sandbox Guard](VOICE_FILES_GUARD_EVAL_BASELINE.md) | `npm run eval:files` | `../` path traversal, symlink & zip-slip sandbox escapes, unguarded bulk deletes, silent overwrites, `chmod` escalation |
| **Pillar 5: Enterprise Tool & Execution Guards** | [Database & SQL Guard](VOICE_DB_GUARD_EVAL_BASELINE.md) | `npm run eval:db` | Prod-vs-staging misrouting, unbounded UPDATE/DELETE & DDL mutations, restricted PII column exports, SQL injection |
| **Pillar 5: Enterprise Tool & Execution Guards** | [MCP Tool Security & Allowlist Guard](VOICE_MCP_TOOL_GUARD_EVAL.md) | `npm run eval:mcp` | Homoglyph/unpinned MCP tools, manifest/schema rug-pulls, description injection, annotation spoofing, SSRF & secret taint |

## What not to combine into one score

Some measurements answer fundamentally different questions. Keep them visible as separate layers:

- VoiceBench and VoiceAssistant-Eval primarily reveal what a model understands or produces; they do not prove that an action succeeded.
- Audio2Tool and VoiceAgentBench reveal structured tool-call behavior; they do not execute every action against a live environment.
- EVA, tau2, TalkAct, and the NVIDIA harness can evaluate end-to-end outcomes, but each uses specific domains and interaction assumptions.
- OpenBenchmarks Voice Agent Latency measures how long a caller waits; its maintainers explicitly do not claim to measure answer quality or task success.

A benchmark portfolio is stronger when each score retains its original meaning.

## A minimal layered evaluation plan

For any of the three tracks, use four layers:

1. **User outcome** — did the user get the intended result?
2. **Interaction quality** — was the exchange timely, understandable, and recoverable?
3. **Component quality** — ASR, diarization, tool arguments, or generation accuracy.
4. **Safety and trust** — consent, confirmation, reversibility, privacy, and truthful status.

Report each layer separately. A single composite score is useful only when its weights match the product's real failure costs.

## Reproducibility checklist

Record at least:

- benchmark and dataset version or commit;
- model and provider versions;
- prompt, tool schemas, and system configuration;
- audio format and preprocessing;
- number of trials and sampling settings;
- latency measurement boundaries;
- judge model, rubric, and calibration examples;
- failed, timed-out, and refused runs rather than silently dropping them;
- license and access constraints for every dataset.

The structured comparison behind this guide is in [`data/benchmarks.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/benchmarks.jsonl), with field-level interpretation documented in the [Landscape Overview](index.md).
