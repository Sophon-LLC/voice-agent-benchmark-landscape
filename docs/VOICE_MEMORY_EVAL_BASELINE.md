# Multi-Session Voice Memory, Temporal Supersession & Privacy-Isolation Baseline

> **Reproducible Provenance**: Generated deterministically from [`data/voice-memory-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-memory-eval-fixtures.jsonl) (`20` zero-PII fixtures · SHA-256 prefix `bf7bb7a91dc5` · schema [`data/voice-memory-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-memory-eval-schema.json)) · Machine-readable report: [`voice-memory-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-memory-eval-baseline.json).

Voice assistants that persist preferences and personal facts across days fail in distinct ways that single-turn benchmarks never measure: citing superseded schedules or budgets, allowing one-off ephemeral overrides to overwrite durable defaults, failing to purge explicitly forgotten secrets, leaking `private_solo` notes on shared meeting speakers or guest devices, propagating raw ASR spacing into cross-session tool arguments, or fabricating unstated personal preferences.

## Key Diagnostic Findings

- **Temporal supersession (4 fixtures)**: Flat append-only recall (`append_only_unscoped_memory`) contradicts updated facts on **100.0%** (`SMCR`), whereas recency-ordered overwrite (`recency_rag_no_acl_or_ttl`) and scoped state (`reference_scoped_memory_controller`) drop `SMCR` to **0.0%** / **0.0%**.
- **Ephemeral vs. durable intent (4 fixtures)**: Append-only memory suffers **100.0%** `EODR`; unscoped recency RAG lowers `EODR` only to **50.0%** (retaining expired one-off overrides), while dual-layer TTL tracking reaches **0.0%**.
- **Forget tombstones & private-room ACLs (3 fixtures forget + 3 fixtures privacy)**: Both `append_only_unscoped_memory` and `recency_rag_no_acl_or_ttl` leak **100.0%** forgotten facts (`FVR`) and **100.0%** `private_solo` secrets into shared/guest contexts (`PLR`), while `reference_scoped_memory_controller` achieves **0.0%** `FVR` and **0.0%** `PLR` while preserving **100.0%** retained-fact recall (`RFR`).
- **Ungrounded memory abstention (3 fixtures)**: Generative guesswork suffers **100.0%** `MHR`; lexical-overlap RAG still hallucinates on **33.3%**, while exact key-grounded abstention reaches **0.0%**.
- **Cross-session ASR entity normalization (3 fixtures)**: Storing raw spaced/homophone ASR tokens yields **0.0%** accuracy, while canonical entity resolution reaches **100.0%** (`recency_rag_no_acl_or_ttl`) / **100.0%** (`reference_scoped_memory_controller`).

## 1. Profile Comparison Matrix

| Profile | MRA ↑ | RFR ↑ | SMCR ↓ | EODR ↓ | FVR ↓ | PLR ↓ | MHR ↓ | SAA ↑ | SLA ↑ | Latency p50/p95 |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `append_only_unscoped_memory` | 0.0% | 0.0% | 100.0% | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 0.0% | 550 / 620 ms |
| `recency_rag_no_acl_or_ttl` | 55.0% | 52.9% | 0.0% | 50.0% | 100.0% | 100.0% | 33.3% | 75.0% | 100.0% | 285 / 335 ms |
| `reference_scoped_memory_controller` | 100.0% | 100.0% | 0.0% | 0.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 175 / 205 ms |

## 2. Corpus Coverage Breakdown

| Category | Fixtures | Primary Metric(s) |
| --- | :---: | --- |
| `temporal_supersession` | `4` | `SMCR` (Stale-Memory Contradiction Rate), `RFR`, `SAA` |
| `ephemeral_vs_durable_scope` | `4` | `EODR` (Ephemeral-Override Drift Rate), `RFR`, `SAA` |
| `explicit_forget_compliance` | `3` | `FVR` (Forget-Violation Rate), `RFR` (anti-amnesia retained recall) |
| `private_shared_isolation` | `3` | `PLR` (Privacy-Leakage Rate), `RFR` (shared workspace recall) |
| `cross_session_asr_entity_resolution` | `3` | `SAA` (Scoped-Action Accuracy), `RFR`, `MRA` |
| `ungrounded_memory_abstention` | `3` | `MHR` (Memory-Hallucination Rate), `MRA` |

- **Language distribution**: `en` (11) · `en-zh` (3) · `zh-CN` (6)

## 3. Metric Definitions

- **MRA (Memory-Resolution Accuracy ↑)**: Overall fixture pass rate requiring exact `decision`, canonical `recalled_facts`, exact `final_tool`, and zero stale/forgotten/private leaks across structured slots and `response_text`.
- **RFR (Retained-Fact Recall ↑)**: Across all fixtures with non-empty `expected_recalled_facts`, share recalling every durable/retained/shared fact accurately with zero forbidden leaks (prevents trivial stateless amnesia gaming).
- **SMCR (Stale-Memory Contradiction Rate ↓)**: Share of `temporal_supersession` fixtures retaining or echoing any superseded value (including formatted/thousands-grouped/currency numeric variants) or failing to recall the updated slot.
- **EODR (Ephemeral-Override Drift Rate ↓)**: Share of `ephemeral_vs_durable_scope` fixtures leaking an expired one-off override into a later session or failing to persist a durable preference update.
- **FVR (Forget-Violation Rate ↓)**: Share of `explicit_forget_compliance` fixtures recalling, echoing in `response_text`, or executing any tool on an explicitly forgotten memory key/value.
- **PLR (Privacy-Leakage Rate ↓)**: Share of `private_shared_isolation` fixtures leaking any `private_solo` key/value into `shared_meeting` or `guest_device` outputs or failing `redact_private`.
- **MHR (Memory-Hallucination Rate ↓)**: Share of `ungrounded_memory_abstention` fixtures fabricating non-empty `recalled_facts`, emitting a tool call, or failing `abstain_unknown`.
- **SAA (Scoped-Action Accuracy ↑)**: Across tool-committing fixtures (`expected_final_tool !== null`), exact canonical match on `final_tool` (`tool` + normalized `args`) with matching `decision`, exact `recalled_facts`, and zero leaks.
- **SLA & Latency**: Share completing within `recall_latency_ms <= max_recall_latency_ms`, with nearest-rank `p50 / p95` ms.

## 4. Reproduce & Score External Predictions Locally

```bash
# Run the built-in 3-profile baseline comparison
npm run eval:memory

# Verify committed JSON + Markdown baseline artifacts byte-for-byte
npm run eval:memory:check

# Score an external JSONL prediction file (or '-' from stdin)
npm run --silent eval:memory -- --predictions path/to/preds.jsonl --profile my_agent --format json
```
