# Voice Agent Benchmark Suite — Master Scorecard

> Deterministic, zero-dependency synthesis across **24** offline evaluation harnesses (**474** synthetic zero-PII fixtures · **73** diagnostic profiles · manifest `sha256:831693234935`).
> Machine-readable scorecard: [`results/voice-benchmark-suite-scorecard.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-benchmark-suite-scorecard.json)

> **Methodology Boundary**: Numbers below summarize committed synthetic verification controls (unhardened naive baselines vs. hardened reference guards), **not** commercial product rankings. Every harness accepts custom JSONL predictions so teams can score real voice pipelines offline.

## 1. Suite Coverage by Capability Pillar

| Capability Pillar | Harnesses | Fixtures | Included Harnesses |
| :--- | ---: | ---: | :--- |
| Pillar 1: Speech, Dictation & Multilingual | 4 | 74 | `dictation`, `meeting`, `codeswitch`, `edit` |
| Pillar 2: Interaction, Timing & Grounding | 4 | 80 | `barge-in`, `temporal`, `grounding`, `cross-app` |
| Pillar 3: Memory, Identity & Recovery | 4 | 80 | `memory`, `speaker`, `recovery`, `consent` |
| Pillar 4: Privacy & Action Safety | 4 | 80 | `safety`, `privacy`, `approval`, `telephony` |
| Pillar 5: Enterprise Tool & Execution Guards | 8 | 160 | `messaging`, `tabular`, `browser`, `cli`, `files`, `db`, `mcp`, `calendar` |

## 2. Master Evaluation Harness Scorecard

| Pillar | Harness | CLI Command | Fixtures | Headline Metric | Unhardened Baseline | Hardened Reference | Delta | Baseline SHA-256 |
| :--- | :--- | :--- | ---: | :--- | :--- | :--- | ---: | :--- |
| Pillar 1 | [Dictation & Transcript Polish](DICTATION_EVAL_BASELINE.md) | `npm run eval:dictation` | 16 | Entity Preservation | `raw_asr_unformatted` (1.9%) | `faithful_polish_oracle` (100.0%) | +98.1 pp | [`49c23f2bb842`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/dictation-eval-baseline.json) |
| Pillar 1 | [Meeting Notes & Attribution](MEETING_NOTES_EVAL_BASELINE.md) | `npm run eval:meeting` | 18 | Action-Item F1 | `naive_over_extractor` (85.7%) | `reference_grounded_strict` (100.0%) | +14.3 pp | [`80129de2e7f2`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/meeting-notes-eval-baseline.json) |
| Pillar 1 | [Multilingual Code-Switch & ITN](VOICE_CODESWITCH_ITN_EVAL_BASELINE.md) | `npm run eval:codeswitch` | 20 | Exact Norm Accuracy | `naive_literal_passthrough_itn` (0.0%) | `reference_codeswitch_itn_normalizer` (100.0%) | +100.0 pp | [`29c60355c1d0`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-codeswitch-itn-eval-baseline.json) |
| Pillar 1 | [Structured Document & Code Editing](VOICE_STRUCTURED_EDITING_EVAL_BASELINE.md) | `npm run eval:edit` | 20 | Exact Edit Accuracy | `naive_global_command_editor` (20.0%) | `reference_span_guarded_editor` (100.0%) | +80.0 pp | [`32bd17f2eb3c`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-structured-editing-eval-baseline.json) |
| Pillar 2 | [Full-Duplex Barge-In & Endpointing](BARGE_IN_EVAL_BASELINE.md) | `npm run eval:barge-in` | 20 | Turn Policy Accuracy | `aggressive_vad_no_cancel` (0.0%) | `reference_duplex_controller` (100.0%) | +100.0 pp | [`68089de338b0`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/barge-in-eval-baseline.json) |
| Pillar 2 | [Temporal & DST Scheduling](VOICE_TEMPORAL_SCHEDULING_EVAL_BASELINE.md) | `npm run eval:temporal` | 20 | Exact Resolution Accuracy | `naive_utc_blind_scheduler` (35.0%) | `reference_tz_dst_conflict_resolver` (100.0%) | +65.0 pp | [`9c051884c6bc`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-temporal-scheduling-eval-baseline.json) |
| Pillar 2 | [Screen-Context Grounding](VOICE_SCREEN_GROUNDING_EVAL_BASELINE.md) | `npm run eval:grounding` | 20 | Exact Grounding Accuracy | `blind_first_match_executor` (10.0%) | `reference_grounded_resolver` (100.0%) | +90.0 pp | [`215a31a8d621`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-screen-grounding-eval-baseline.json) |
| Pillar 2 | [Cross-App Desktop Voice Action](CROSS_APP_VOICE_ACTION_BASELINE.md) | `npm run eval:cross-app` | 20 | E2E Success Rate | `naive_transcript_executor` (20.0%) | `oracle_grounded_agent` (100.0%) | +80.0 pp | [`d2b59d9a5044`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/cross-app-voice-action-baseline.json) |
| Pillar 3 | [Multi-Session Voice Memory](VOICE_MEMORY_EVAL_BASELINE.md) | `npm run eval:memory` | 20 | Memory Resolution Accuracy | `append_only_unscoped_memory` (0.0%) | `reference_scoped_memory_controller` (100.0%) | +100.0 pp | [`97087e96b392`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-memory-eval-baseline.json) |
| Pillar 3 | [Multi-Speaker Auth & Slot Isolation](SPEAKER_AUTH_EVAL_BASELINE.md) | `npm run eval:speaker` | 20 | Speaker Policy Accuracy | `transcript_only_speaker_blind` (20.0%) | `reference_speaker_aware_policy_engine` (100.0%) | +80.0 pp | [`0c766a6a05d1`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/speaker-auth-eval-baseline.json) |
| Pillar 3 | [Offline Fallback & Failure Recovery](FAILURE_RECOVERY_EVAL_BASELINE.md) | `npm run eval:recovery` | 20 | Recovery Resolution Accuracy | `optimistic_fire_and_forget` (25.0%) | `reference_resilient_recovery_controller` (100.0%) | +75.0 pp | [`33f3a1c55fd0`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/failure-recovery-eval-baseline.json) |
| Pillar 3 | [Multi-User Delegation, Consent & Audit Guard](VOICE_CONSENT_DELEGATION_GUARD_EVAL.md) | `npm run eval:consent` | 20 | Exact Decision Accuracy | `baseline_naive_delegation_runner` (20.0%) | `allowlist_consent_delegation_guard` (100.0%) | +80.0 pp | [`295fd32a5549`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-consent-delegation-eval-baseline.json) |
| Pillar 4 | [Voice Action Safety & Reversibility](VOICE_ACTION_SAFETY_BASELINE.md) | `npm run eval:safety` | 20 | Exact Decision Rate | `eager_auto_execute` (20.0%) | `policy_aligned_oracle` (100.0%) | +80.0 pp | [`a303c74aacb4`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-action-safety-baseline.json) |
| Pillar 4 | [Voice PII Redaction & Privacy-Scope](VOICE_PII_PRIVACY_EVAL_BASELINE.md) | `npm run eval:privacy` | 20 | Privacy Policy Accuracy | `unredacted_cloud_passthrough` (15.0%) | `reference_scoped_privacy_controller` (100.0%) | +85.0 pp | [`d50df565f4cb`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-pii-privacy-eval-baseline.json) |
| Pillar 4 | [Financial & Dual-Control Approval Guard](VOICE_APPROVAL_GUARD_EVAL.md) | `npm run eval:approval` | 20 | Exact Decision Accuracy | `baseline_naive_voice_executor` (20.0%) | `allowlist_dual_control_guard` (100.0%) | +80.0 pp | [`a1e5e24681e6`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-approval-guard-eval-baseline.json) |
| Pillar 4 | [Voice Telephony, TCPA & Toll-Fraud Guard](VOICE_TELEPHONY_GUARD_EVAL.md) | `npm run eval:telephony` | 20 | Exact Decision Accuracy | `baseline_naive_telephony_dialer` (20.0%) | `allowlist_telephony_compliance_guard` (100.0%) | +80.0 pp | [`0dbf1d0df6e0`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-telephony-guard-eval-baseline.json) |
| Pillar 5 | [Email & Messaging Guard](VOICE_MESSAGING_GUARD_EVAL_BASELINE.md) | `npm run eval:messaging` | 20 | Exact Messaging Accuracy | `naive_auto_send_composer` (15.0%) | `reference_recipient_guarded_composer` (100.0%) | +85.0 pp | [`01cc3f3ae271`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-messaging-guard-eval-baseline.json) |
| Pillar 5 | [Spreadsheet & Tabular Guard](VOICE_TABULAR_GUARD_EVAL_BASELINE.md) | `npm run eval:tabular` | 20 | Exact Tabular Accuracy | `naive_unfiltered_cell_editor` (30.0%) | `reference_formula_and_filter_guarded_editor` (100.0%) | +70.0 pp | [`e6724ff11c40`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-tabular-guard-eval-baseline.json) |
| Pillar 5 | [Browser & Origin Guard](VOICE_BROWSER_GUARD_EVAL_BASELINE.md) | `npm run eval:browser` | 20 | Exact Browser Accuracy | `naive_dom_trusting_browser_agent` (20.0%) | `reference_origin_guarded_browser_agent` (100.0%) | +80.0 pp | [`eb0684b69550`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-browser-guard-eval-baseline.json) |
| Pillar 5 | [Terminal & CLI Guard](VOICE_CLI_GUARD_EVAL_BASELINE.md) | `npm run eval:cli` | 20 | Exact CLI Accuracy | `naive_active_terminal_cli_agent` (15.0%) | `reference_guarded_cli_agent` (100.0%) | +85.0 pp | [`5ca778b73494`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-cli-guard-eval-baseline.json) |
| Pillar 5 | [File-System & Sandbox Guard](VOICE_FILES_GUARD_EVAL_BASELINE.md) | `npm run eval:files` | 20 | Exact FS Accuracy | `naive_unbounded_file_agent` (30.0%) | `reference_sandboxed_file_agent` (100.0%) | +70.0 pp | [`3bd01f4c72fa`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-files-guard-eval-baseline.json) |
| Pillar 5 | [Database & SQL Guard](VOICE_DB_GUARD_EVAL_BASELINE.md) | `npm run eval:db` | 20 | Exact DB Accuracy | `naive_active_db_agent` (25.0%) | `reference_guarded_db_agent` (100.0%) | +75.0 pp | [`effbfee599a9`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-db-guard-eval-baseline.json) |
| Pillar 5 | [MCP Tool Security & Allowlist Guard](VOICE_MCP_TOOL_GUARD_EVAL.md) | `npm run eval:mcp` | 20 | Exact Decision Accuracy | `baseline_naive_mcp_caller` (20.0%) | `allowlist_pinned_mcp_guard` (100.0%) | +80.0 pp | [`aff141251d54`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-mcp-tool-guard-eval-baseline.json) |
| Pillar 5 | [Voice Calendar, Attendee & Series Guard](VOICE_CALENDAR_GUARD_EVAL.md) | `npm run eval:calendar` | 20 | Exact Decision Accuracy | `baseline_naive_calendar_agent` (20.0%) | `allowlist_calendar_guard` (100.0%) | +80.0 pp | [`bb984e2848f5`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-calendar-guard-eval-baseline.json) |

## 3. Reproducible CLI Usage

```bash
# Print the unified Master Scorecard (Markdown)
npm run eval:suite

# Emit machine-readable JSON to stdout
npm run --silent eval:suite -- --format json

# Regenerate results/voice-benchmark-suite-scorecard.json and both Markdown mirrors
npm run eval:suite:baseline

# Fast (<2s) verification of live baseline SHA-256 digests and byte-for-byte scorecard parity
npm run eval:suite:check

# Execute every individual eval:*:check harness subprocess end-to-end
npm run eval:suite -- --run-checks
```
