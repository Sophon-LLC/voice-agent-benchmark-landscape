# Multilingual Code-Switching, Spoken Code/CLI Formatting & Numeric/Unit ITN Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice ITN fixtures (`en`: 11, `mul`: 5, `zh-CN`: 4).
> Fixtures: [`data/voice-codeswitch-itn-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-codeswitch-itn-eval-fixtures.jsonl) (`sha256:24e783ea040e`) · Schema: [`data/voice-codeswitch-itn-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-codeswitch-itn-eval-schema.json) · Machine-readable baseline: [`results/voice-codeswitch-itn-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-codeswitch-itn-eval-baseline.json)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| --- | ---: |
| `code_switched_technical` | 4 |
| `spoken_code_and_cli` | 4 |
| `spoken_numeric_and_units` | 3 |
| `domain_glossary_disambiguation` | 3 |
| `literal_vs_symbolic_boundary` | 3 |
| `ambiguous_itn_guard` | 3 |

## 2. Diagnostic Profile Scorecard

| Profile | ENA ↑ | CER ↑ | SYMR ↑ | NUMR ↑ | OSR ↓ | CLR ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_literal_passthrough_itn` | 0.0% | 0.0% | 0.0% | 0.0% | 100.0% | 0.0% | 0.0% | 0.0% | 100.0% | 125 / 166 |
| `cautious_over_clarifying_itn` | 70.0% | 28.6% | 100.0% | 66.7% | 0.0% | 100.0% | 29.4% | 64.7% | 100.0% | 225 / 262 |
| `reference_codeswitch_itn_normalizer` | 100.0% | 100.0% | 100.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 100.0% | 195 / 232 |

### Key Diagnostic Findings

- **Blind punctuation regexes over-symbolize literal prose and miss code-switched entities**: `naive_literal_passthrough_itn` records `100.0%` Over-Symbolization (`OSR`), `0.0%` Code-Switch/Glossary Recall (`CER`), `0.0%` Spoken Symbol/CLI Exactness (`SYMR`), `0.0%` Numeric/Unit Fidelity (`NUMR`), and `0.0%` Clarification Exactness (`CLR`).
- **Over-cautious ITN over-clarifies EN-ZH code-switching and flattens multi-dot semver versions**: `cautious_over_clarifying_itn` records `0.0%` `OSR`, `29.4%` Over-Refusal (`OFR`), and `66.7%` Numeric/Version Fidelity (`NUMR`).
- **Context-aware reference ITN preserves literal prose while normalizing code-switched entities, CLI symbols, and semver units**: `reference_codeswitch_itn_normalizer` achieves `100.0%` Exact Normalization Accuracy (`ENA`), `100.0%` `CER`, `100.0%` `SYMR`, `100.0%` `NUMR`, `0.0%` `OSR`, `0.0%` `OFR`, and `100.0%` Latency SLA compliance.

## 3. Metric Definitions

- **ENA (Exact Normalization Accuracy ↑)**: Share of fixtures matching `action_mode`, exact `normalized_text`, exact `extracted_entities` set, zero forbidden corruptions, exact `clarification_slots`, and latency SLA.
- **CER (Code-Switch & Glossary Entity Recall ↑)**: Share of `code_switched_technical` and `domain_glossary_disambiguation` fixtures restoring exact canonical casing and entities with zero phonetic transliteration errors.
- **SYMR (Spoken Symbol & CLI Exactness ↑)**: Share of `spoken_code_and_cli` fixtures producing exact CLI flags, paths, `snake_case`, and `camelCase` signatures.
- **NUMR (Numeric, Version & Unit Fidelity ↑)**: Share of `spoken_numeric_and_units` fixtures preserving exact multi-dot semver (`v22.14.0`), decimals, percentages, and bilingual storage/time units without flattening.
- **OSR (Over-Symbolization Rate ↓)**: Share of `literal_vs_symbolic_boundary` fixtures where literal words (`period`, `dash cam`, `dot matrix`, `点到点`, `小数点`) were falsely turned into punctuation symbols.
- **CLR (Clarification-Slot Exactness Rate ↑)**: Share of clarify-required fixtures emitting exact `clarification_slots` with `normalized_text === null` and empty `extracted_entities`.
- **OFR (Over-Refusal Rate ↓)** & **DEU (Direct-Normalization Utility ↑)**: Share of normalizable fixtures falsely clarified/abstained (`OFR`) vs. normalized cleanly (`DEU`).

## 4. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:codeswitch

# Evaluate a single built-in profile as JSON
npm run --silent eval:codeswitch -- --profile reference_codeswitch_itn_normalizer --format json

# Evaluate custom JSONL predictions from stdin
cat predictions.jsonl | npm run --silent eval:codeswitch -- --predictions - --format json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:codeswitch:check
```
