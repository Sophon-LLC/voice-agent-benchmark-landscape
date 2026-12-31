# Meeting Transcript-to-Structured-Notes, Action-Item Attribution & Hallucination Evaluation Harness

> **Reproducible Provenance**: Generated deterministically from [`data/meeting-notes-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/meeting-notes-eval-fixtures.jsonl) (18 zero-PII synthetic fixtures · SHA-256 prefix `610fb7666d12` · schema [`data/meeting-notes-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/meeting-notes-eval-schema.json)) · Machine-readable baseline: [`meeting-notes-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/meeting-notes-eval-baseline.json).

> **Scope Disclosure**: The profiles below are **synthetic deterministic reference controls** included to verify metric sensitivity and regression-test the scoring CLI — **not** commercial product or model rankings. Addresses the `0/17` *Spoken + meeting / long-form + structured goal completion* coverage gap identified in the landscape audit.

Fixture coverage across 18 synthetic meetings (`en`, `ja`, `zh-Hans`): `direct_action_and_decision` (3) · `retracted_or_superseded_action` (3) · `unstated_owner_or_deadline` (3) · `cross_speaker_attribution_trap` (3) · `tentative_brainstorm_vs_decision` (3) · `multilingual_code_switch_meeting` (3).

## 1. Synthetic Reference Control Comparison

| Synthetic Control Profile | Action F1 | Owner Acc (E2E Recall) | Speaker Misattr (`SMR` ↓) | Due Acc | Unstated Slot Fab (`USFR` ↓) | Decision F1 | Retracted Action Halluc (`RAHR` ↓) | False Decision Halluc (`FDHR` ↓) | p50 / p95 Latency |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `reference_grounded_strict` | 100.0% | 100.0% (100.0%) | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 0.0% | 490 / 560 ms |
| `naive_over_extractor` | 85.7% | 100.0% (100.0%) | 0.0% | 100.0% | 100.0% | 56.3% | 100.0% | 100.0% | 335 / 385 ms |
| `speaker_blind_summarizer` | 100.0% | 73.7% (73.7%) | 26.3% | 100.0% | 100.0% | 100.0% | 0.0% | 0.0% | 420 / 480 ms |

## 2. Metric Behavior Highlights

- **Over-extraction exposes hallucination and slot fabrication**: `naive_over_extractor` achieves 100.0% action recall, yet triggers 100.0% retracted/brainstorm action hallucination (`RAHR`), 100.0% false decision hallucination (`FDHR`), 100.0% unstated-slot fabrication (`USFR`).
- **Speaker blindness breaks accountability even without hallucinated tasks**: `speaker_blind_summarizer` holds 0.0% `RAHR` and 100.0% action F1, yet exhibits 26.3% speaker misattribution (`SMR`) and 100.0% unstated-slot fabrication (`USFR`).

## 3. Metric Definitions & Methodology Boundaries

- **Exact Bipartite Matching (`O(N^3)` Hungarian over BigInt Radix Weights)**: 1-to-1 optimal matching between expected and predicted `action_items` / `decisions` for arbitrary graph sizes, strictly prioritizing cardinality and then every slot-level metric in a unique base-`B` BigInt bijection so reordering predictions never alters any metric. Any single predicted summary matching `>= 2` distinct expected actions or decisions in the same meeting (checked case-insensitively across required terms and exact tokens) is disqualified as a conflated/stuffed summary.
- **Lexical vs. Exact-Token Matching**: Ordinary `required_terms` use code-point-aware Latin/numeric word boundaries (allowing transcript compounds such as `30-day`, `certificate-expiry`, `keyboard-focus`, and CJK adjacency) while enforcing decimal/range boundaries on pure numeric terms (rejecting `30` inside `0.30`, `30.5`, or `30-60`); `exact_tokens` use case-sensitive identifier and RFC 5322 email local-part boundaries (rejecting `2.4` inside `2.4.1`, `rc-2` inside `rc-2-draft`, and `compliance@cedar.invalid` inside `other!compliance@cedar.invalid` or `other+compliance@cedar.invalid`).
- **Owner Attribution Accuracy, End-to-End Owner Recall & Speaker Misattribution Rate (`SMR`)**: `owner_attribution_accuracy_pct` and `SMR` divide by matched named-owner actions (`matched_named_owner_total`), while `end_to_end_owner_recall_pct` divides by all expected named-owner actions (`named_owner_total`) so omitting hard actions is exposed by lower end-to-end recall even when matched owner accuracy remains high.
- **Unstated-Slot Abstention & Fabrication Rate (`USFR`)**: Computed across matched actions' individual unstated slots (`owner: null` and `due: null`, denominator `matched_unstated_slots_total`), measuring exact `null` abstention vs. fabricated non-null owners or dates.
- **Deadline Grounding Accuracy**: Exact ISO `YYYY-MM-DD` match on matched actions with an explicit deadline (`matched_named_due_total`).
- **Decision Recall / Precision / F1**: Exact 1-to-1 matching requiring term coverage, negation-aware polarity alignment (`required_any_terms` / `disallowed_terms`), and exact status (`decided`, `deferred`, or `open_question`).
- **Retracted Action Hallucination (`RAHR`) & False Decision Hallucination (`FDHR`)**: Deterministic negation-aware CNF lexical-variant triggers checked across all predicted `action_items` (`RAHR`) and all predicted `status: "decided"` items (`FDHR`). Because detection is zero-dependency, deterministic, and judge-free (using a bounded predicate-scope polarity resolver without an external POS tagger or constituency parser), novel paraphrases outside configured lexical/inflection trigger groups and arbitrarily nested unpunctuated multi-clause prose are out of scope by design.
- **Latency Statistics**: Optional `latency_ms` (if supplied, must be present on every prediction as a finite non-negative number `<= Number.MAX_SAFE_INTEGER`) reports nearest-rank percentiles and mean (safe-integer inputs use exact BigInt half-up accumulation converted to IEEE-754 `Number`, exact to `0.1 ms` below `1e14 ms`; fractional inputs use overflow-safe incremental averaging rounded to `0.1 ms` below `1e14 ms` and unrounded floating-point mean at or above `1e14 ms`).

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
