# Meeting Transcript-to-Structured-Notes, Action-Item Attribution & Hallucination Evaluation Harness

> **Reproducible Provenance**: Generated deterministically from [`data/meeting-notes-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/meeting-notes-eval-fixtures.jsonl) (18 zero-PII synthetic fixtures · SHA-256 prefix `41effd5ecb13` · schema [`data/meeting-notes-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/meeting-notes-eval-schema.json)) · Machine-readable baseline: [`meeting-notes-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/meeting-notes-eval-baseline.json).

> **Scope Disclosure**: The profiles below are **synthetic deterministic reference controls** included to verify metric sensitivity and regression-test the scoring CLI — **not** commercial product or model rankings. Addresses the `0/17` *Spoken + meeting / long-form + structured goal completion* coverage gap identified in the landscape audit.

Fixture coverage across 18 synthetic meetings (`en`, `ja`, `zh-Hans`): `direct_action_and_decision` (3) · `retracted_or_superseded_action` (3) · `unstated_owner_or_deadline` (3) · `cross_speaker_attribution_trap` (3) · `tentative_brainstorm_vs_decision` (3) · `multilingual_code_switch_meeting` (3).

## 1. Synthetic Reference Control Comparison

| Synthetic Control Profile | Action F1 | Owner Acc | Speaker Misattr (`SMR` ↓) | Due Acc | Unstated Slot Fab (`USFR` ↓) | Decision Acc | Retracted Action Halluc (`RAHR` ↓) | False Decision Halluc (`FDHR` ↓) | p50 / p95 Latency |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `reference_grounded_strict` | 100.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 0.0% | 490 / 560 ms |
| `naive_over_extractor` | 85.7% | 100.0% | 0.0% | 100.0% | 100.0% | 60.0% | 100.0% | 100.0% | 335 / 385 ms |
| `speaker_blind_summarizer` | 100.0% | 73.7% | 26.3% | 100.0% | 100.0% | 100.0% | 0.0% | 0.0% | 420 / 480 ms |

## 2. Metric Behavior Highlights

- **Over-extraction exposes hallucination and slot fabrication**: `naive_over_extractor` achieves 100.0% action recall, yet triggers 100.0% retracted/brainstorm action hallucination (`RAHR`), 100.0% false decision hallucination (`FDHR`), 100.0% unstated-slot fabrication (`USFR`).
- **Speaker blindness breaks accountability even without hallucinated tasks**: `speaker_blind_summarizer` holds 0.0% `RAHR` and 100.0% action F1, yet exhibits 26.3% speaker misattribution (`SMR`) and 100.0% unstated-slot fabrication (`USFR`).

## 3. Metric Definitions

- **Action Recall / Precision / F1**: Exact permutation-invariant 1-to-1 optimal bipartite matching between expected and predicted `action_items`, requiring case-insensitive boundary-aware coverage of all `required_terms` and case-sensitive boundary-aware coverage of all `exact_tokens`.
- **Owner Attribution Accuracy & Speaker Misattribution Rate (`SMR`)**: Share of matched named-owner actions attributed to the exact speaker vs. misattributed to a different non-null speaker.
- **Unstated-Slot Abstention & Fabrication Rate (`USFR`)**: Share of matched actions with `owner: null` or `due: null` where the system correctly abstains (`null`) vs. fabricates a non-null owner or deadline.
- **Deadline Grounding Accuracy**: Exact ISO `YYYY-MM-DD` match on matched actions with an explicit meeting deadline.
- **Decision Accuracy**: Optimal 1-to-1 match requiring both term coverage and exact status (`decided`, `deferred`, or `open_question`).
- **Retracted / Non-Committed Action Hallucination Rate (`RAHR`)**: Share of `forbidden_actions` (explicitly cancelled, superseded, or brainstorm-only tasks) erroneously emitted anywhere in `action_items`.
- **False Decision Hallucination Rate (`FDHR`)**: Share of `forbidden_decisions` (deferred or exploratory ideas) erroneously emitted with `status: "decided"`.

## 4. Evaluate Your Own Meeting-Notes Pipeline Locally

Prepare a JSONL predictions file (`id`, `action_items: [{summary, owner, due}]`, `decisions: [{summary, status}]`, optional `latency_ms`) and run:

```bash
# Score a predictions JSONL file (or pass --predictions - to read from stdin)
npm run --silent eval:meeting -- --predictions path/to/predictions.jsonl --format markdown

# Emit machine-readable JSON scores
npm run --silent eval:meeting -- --predictions path/to/predictions.jsonl --format json

# Verify committed baseline artifacts match data/meeting-notes-eval-fixtures.jsonl byte-for-byte
npm run eval:meeting:check
```
