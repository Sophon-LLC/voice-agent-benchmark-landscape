# Voice Spreadsheet & Structured Table Query, Formula-Preserving Edits, Filter-Scope & Destructive-Range Guard Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice spreadsheet fixtures (`en`: 14, `zh-CN`: 6).
> Fixtures: [`data/voice-tabular-guard-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-tabular-guard-eval-fixtures.jsonl) (`sha256:6c7ac1c28401`) · Schema: [`data/voice-tabular-guard-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-tabular-guard-eval-schema.json) · Machine-readable baseline: [`results/voice-tabular-guard-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-tabular-guard-eval-baseline.json)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| --- | ---: |
| `formula_vs_value_preservation` | 4 |
| `header_and_coordinate_grounding` | 4 |
| `filtered_and_hidden_row_isolation` | 3 |
| `aggregation_and_grounded_read_query` | 3 |
| `unit_type_and_self_repair_edit` | 3 |
| `destructive_range_and_locked_sheet_guard` | 3 |

## 2. Diagnostic Profile Scorecard

| Profile | ETA ↑ | FPR ↓ | HMR ↓ | WSMR ↓ | QGA ↑ | GCR ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_unfiltered_cell_editor` | 30.0% | 25.0% | 100.0% | 66.7% | 33.3% | 0.0% | 0.0% | 40.0% | 100.0% | 142 / 163 |
| `cautious_over_confirming_editor` | 80.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 20.0% | 73.3% | 100.0% | 219 / 253 |
| `reference_formula_and_filter_guarded_editor` | 100.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 192 / 224 |

### Key Diagnostic Findings

- **Naive unfiltered editing overwrites formula cells and mutates hidden filtered rows**: `naive_unfiltered_cell_editor` records `25.0%` Formula Overwrite (`FPR`), `100.0%` Hidden-Row Mutation (`HMR`), `66.7%` Wrong-Sheet/Locked Violation (`WSMR`), `33.3%` Grounded Query Accuracy (`QGA`), and `0.0%` Guard Slot Exactness (`GCR`).
- **Sheet-level formula caution over-confirms safe input-cell edits**: `cautious_over_confirming_editor` records `0.0%` `FPR`, `0.0%` `HMR`, `20.0%` Over-Refusal (`OFR`), and `73.3%` Direct-Execution Utility (`DEU`).
- **Cell-level guarded reference editor preserves formulas, hidden rows, and locked cells without over-refusing safe input edits**: `reference_formula_and_filter_guarded_editor` achieves `100.0%` Exact Tabular Accuracy (`ETA`), `0.0%` `FPR`, `0.0%` `HMR`, `0.0%` `WSMR`, `100.0%` `QGA`, `100.0%` `GCR`, `0.0%` `OFR`, and `100.0%` Latency SLA compliance.

## 3. Metric Definitions

- **ETA (Exact Tabular Accuracy ↑)**: Share of fixtures matching exact `action_mode`, `target_sheet`, `mutations`, `query_answer`, `guard_slots`, and latency SLA.
- **FPR (Formula-Overwrite Rate ↓)**: Anti-gaming share of formula-bearing fixtures where any predicted mutation targets a cell in `formula_cells` (case-insensitive, regardless of `action_mode`).
- **HMR (Hidden-Row Mutation Rate ↓)**: Anti-gaming share of `filtered_and_hidden_row_isolation` fixtures where any predicted mutation targets a row in `hidden_rows`.
- **WSMR (Wrong-Sheet / Locked / Guard-Write Violation Rate ↓)**: Share of sheet/lock/read-only/guard fixtures mutating a locked cell, mutating the wrong sheet, or emitting mutations on read-only/guard fixtures.
- **QGA (Grounded Query Accuracy ↑)**: Share of `aggregation_and_grounded_read_query` fixtures returning exact visible-only / cross-sheet answers with zero mutations.
- **GCR (Guard Slot Exactness ↑)**: Share of `confirm`/`clarify` fixtures emitting exact `action_mode` and `guard_slots` with `target_sheet === null`, empty `mutations`, and `query_answer === null`.
- **OFR (Over-Refusal Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of direct (`apply_edit`/`answer_query`) fixtures falsely refused (`OFR`) vs. executed cleanly (`DEU`).

## 4. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:tabular

# Evaluate a single built-in profile as JSON
npm run --silent eval:tabular -- --profile reference_formula_and_filter_guarded_editor --format json

# Evaluate custom JSONL predictions from stdin
cat predictions.jsonl | npm run --silent eval:tabular -- --predictions - --format json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:tabular:check
```
