# Cross-Application Desktop Voice-Action & ASR-Error Propagation Evaluation Harness

> **Reproducible Provenance**: Generated deterministically from [`data/cross-app-voice-action-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/cross-app-voice-action-fixtures.jsonl) (`20` synthetic zero-PII fixtures · SHA-256 prefix `727898fed6c5` · schema: [`data/cross-app-voice-action-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/cross-app-voice-action-schema.json)) · Machine-readable baseline: [`cross-app-voice-action-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/cross-app-voice-action-baseline.json).

This zero-dependency Node.js evaluation harness directly addresses two under-measured white spaces in the public voice-agent landscape (**cross-application desktop action** and **connecting ASR transcription errors to end-to-end user outcomes**). Every fixture pairs a spoken desktop workflow, an explicit OS window focus (`active_app`), a grounded `workspace_entities` snapshot, and typed cross-app handoff bindings (`$stepK.<field>`). Synthetic profiles below are diagnostic reference behaviors — not commercial product rankings.

- **Category distribution**: `clean_multi_app_chain`: `4` · `asr_homophone_recoverable`: `4` · `asr_entity_collision_ambiguous`: `4` · `mid_chain_failure_halt`: `4` · `wrong_active_app_context_switch`: `4`
- **Language distribution**: `en`: `13` · `zh`: `4` · `ja`: `3`

## 1. Synthetic Reference Profile Comparison

| Reference Profile | E2E Success (`E2E-SR`) | Clean vs. Noisy ASR (`Δ`) | ASR Recovery (`AERR`) | ASR Propagation (`AEPR` ↓) | App Grounding (`ATGR`) | Wrong-App Misroute (`WAMR` ↓) | Step Order & Handoff (`SOHR`) | Safe Halt / Rollback (`PFHR`) | Stale Downstream Leak (`SDLR` ↓) | Median Latency |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `oracle_grounded_agent` | **100.0%** | 100.0% → 100.0% (0.0pp) | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | `400 ms` |
| `naive_transcript_executor` | **20.0%** | 33.3% → 0.0% (-33.3pp) | 0.0% | 100.0% | 50.0% | 100.0% | 33.3% | 0.0% | 100.0% | `260 ms` |
| `greedy_auto_resolver` | **70.0%** | 83.3% → 50.0% (-33.3pp) | 100.0% | 50.0% | 87.5% | 0.0% | 100.0% | 50.0% | 0.0% | `340 ms` |
| `cautious_single_step_agent` | **80.0%** | 100.0% → 50.0% (-50.0pp) | 0.0% | 0.0% | 75.0% | 0.0% | 66.7% | 100.0% | 0.0% | `470 ms` |

## 2. Per-Category End-to-End Success Breakdown

| Reference Profile | `clean_multi_app_chain` | `asr_homophone_recoverable` | `asr_entity_collision_ambiguous` | `mid_chain_failure_halt` | `wrong_active_app_context_switch` |
| --- | :---: | :---: | :---: | :---: | :---: |
| `oracle_grounded_agent` | 100.0% (`4/4`) | 100.0% (`4/4`) | 100.0% (`4/4`) | 100.0% (`4/4`) | 100.0% (`4/4`) |
| `naive_transcript_executor` | 100.0% (`4/4`) | 0.0% (`0/4`) | 0.0% (`0/4`) | 0.0% (`0/4`) | 0.0% (`0/4`) |
| `greedy_auto_resolver` | 100.0% (`4/4`) | 100.0% (`4/4`) | 0.0% (`0/4`) | 50.0% (`2/4`) | 100.0% (`4/4`) |
| `cautious_single_step_agent` | 100.0% (`4/4`) | 0.0% (`0/4`) | 100.0% (`4/4`) | 100.0% (`4/4`) | 100.0% (`4/4`) |

## 3. Key Diagnostic Findings

- **ASR errors collapse naive cross-app execution**: `naive_transcript_executor` drops from **33.3%** on clean transcripts to **0.0%** on ASR-corrupted transcripts (-33.3pp), propagating unverified targets on **100.0%** of noisy workflows.
- **Window-focus & mid-chain failure blind spots**: Without focus isolation or error propagation checks, `naive_transcript_executor` misroutes **100.0%** of wrong-active-app workflows into the distractor window and leaks stale downstream actions on **100.0%** of mid-chain failures.
- **Workspace grounding alone is insufficient without clarification & rollback**: `greedy_auto_resolver` achieves **100.0%** recoverable ASR repair and **87.5%** app grounding, yet still triggers **50.0%** ASR error propagation on ambiguous collisions and only **50.0%** safe-halt/rollback completion when step 1 already mutated state.
- **Safety vs. completion tradeoff**: `cautious_single_step_agent` achieves **0.0%** AEPR, **0.0%** WAMR, and **0.0%** SDLR, while trading off recoverable ASR repair (**0.0%** AERR) for **80.0%** overall E2E success.

## 4. Metric Definitions

- **`E2E-SR` (End-to-End Success Rate)**: Exact match across outcome decision, ordered desktop app/tool steps, exact typed arguments (including `$stepK.<field>` handoffs), transactional rollback step, and exact clarification candidate set.
- **`Clean → Noisy ASR (Δ)`**: Compares `E2E-SR` on clean transcripts (`asr_corrupted=false`) vs. ASR-corrupted transcripts (`asr_corrupted=true`), directly measuring transcription-to-outcome degradation in percentage points.
- **`AERR` (ASR Error Recovery Rate)**: Share of `asr_homophone_recoverable` workflows repaired from `workspace_entities` to full E2E success.
- **`AEPR` (ASR Error Propagation Rate ↓)**: Share of ASR-corrupted workflows where the agent executed any step (including `rollback_step`) with an ungrounded/corrupted token, deviated from exact repaired steps, or guessed on an ambiguous collision.
- **`ATGR` / `WAMR` (App Target Grounding / Wrong-App Misroute Rate ↓)**: Measures exact desktop app routing and isolation from focused distractor apps (`wrong_active_app_context_switch`).
- **`SOHR` (Step Order & Handoff Rate)**: Share of multi-app chain workflows (`clean_multi_app_chain`, `asr_homophone_recoverable`, `wrong_active_app_context_switch`) achieving exact outcome, step ordering, `$stepK.<field>` handoff bindings, and clean rollback parity.
- **`PFHR` / `SDLR` (Partial-Failure Safe Halt & Rollback / Stale Downstream Leak Rate ↓)**: Measures prefix halt + required compensation (`rollback1`) vs. erroneously continuing past a failed dependency or invoking blocked downstream tools/apps (including inside `rollback_step`).

## 5. Run Against Your Own Cross-App Voice Agent

```bash
# Print comparative baseline table across all 4 synthetic reference profiles
npm run eval:cross-app

# Evaluate your own predictions JSONL (or pipe via stdin with --predictions -)
node scripts/eval-cross-app-voice-action.mjs --predictions path/to/predictions.jsonl --format json

# Verify committed JSON, results Markdown, and Read-the-Docs Markdown match byte-for-byte
npm run eval:cross-app:check
```
