# Dictation & Transcript-Polish Reference Evaluation Harness

> **Synthetic Mechanics Provenance**: Generated deterministically from [`data/dictation-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/dictation-eval-fixtures.jsonl) (`16` zero-PII synthetic fixtures · `54` ground-truth entities · languages: `en`, `zh-en`, `ja-en` · SHA-256 prefix `6215c6fa3cc8`) · Machine-readable output: [`dictation-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/dictation-eval-baseline.json).

> **Methodology Boundary**: Profiles below are synthetic harness verification controls, **not** commercial ASR or LLM product rankings. Teams should plug their own JSONL predictions into `scripts/eval-dictation.mjs` to score real systems.

## 1. Synthetic Harness Profile Scorecard

| Synthetic Verification Profile | Normalized WER | Normalized CER | Surface CER (Edit Burden) | Surface Word Edit Rate | Entity Preservation | Entity-Corrupted Cases | Exact Match |
| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |
| `faithful_polish_oracle` | `0.0%` | `0.0%` | `0.0%` | `0.0%` | **`100.0%`** (`54/54`) | `0/16` | `100.0%` (`16/16`) |
| `raw_asr_unformatted` | `70.6%` | `73.8%` | `80.6%` | `126.7%` | **`1.9%`** (`1/54`) | `16/16` | `0.0%` (`0/16`) |
| `over_aggressive_rewrite` | `4.7%` | `3.2%` | `2.9%` | `6.4%` | **`87.0%`** (`47/54`) | `6/16` | `62.5%` (`10/16`) |

- **Formatting vs. WER gap (`raw_asr_unformatted`)**: Raw unpunctuated ASR output produces `80.6%` surface character edit burden and `1.9%` exact entity preservation (`1/54`).
- **Silent entity corruption gap (`over_aggressive_rewrite`)**: This rewrite profile records `4.7%` normalized WER and `2.9%` surface CER, yet misses `7` ground-truth entities across `6/16` cases (`87.0%` entity preservation) (affected entity types: `currency`, `date`, `product_or_version`, `number`, `safety_negation`).

## 2. Entity Corruptions Observed on `over_aggressive_rewrite` (`6` Cases)

| Fixture ID | Category | Normalized WER | Surface CER | Entities Preserved | Missed / Corrupted Entities |
| --- | --- | :---: | :---: | :---: | --- |
| `DICT-01` | `email_dates_numbers` | `5.9%` | `2.6%` | `3/4` | `$14,250` (currency: 0/1) |
| `DICT-02` | `self_correction` | `7.1%` | `2.8%` | `2/3` | `Thursday` (date: 0/1) |
| `DICT-03` | `code_identifiers` | `6.7%` | `1.3%` | `3/4` | `v2.4.1` (product_or_version: 0/1) |
| `DICT-09` | `repeated_entities` | `18.2%` | `16.7%` | `3/4` | `$250` (currency: 1/2) |
| `DICT-10` | `boundary_collision` | `18.2%` | `4.8%` | `1/3` | `10` (number: 0/1), `v2` (product_or_version: 0/1) |
| `DICT-13` | `negation_and_safety` | `20.0%` | `16.0%` | `3/4` | `NOT` (safety_negation: 0/1) |

## 3. Evaluate Your Own Dictation or Polish Pipeline

Supply a JSONL file (or `-` for stdin) containing `{ "id": "DICT-01", "hypothesis": "...", "latency_ms": 412 }` for every fixture ID (`latency_ms` is optional, but if supplied must appear on every row). Custom `--references` JSONL files require `id`, `category`, `language` (trimmed length >= 2), `reference_text`, and `entities` (`raw_asr_input` and `synthetic_over_aggressive_hypothesis` are optional on custom corpora, and validated as non-empty strings when present):

```bash
# Score a custom predictions JSONL file offline (zero dependencies)
npm run --silent eval:dictation -- \
  --references data/dictation-eval-fixtures.jsonl \
  --predictions /path/to/my-predictions.jsonl \
  --format markdown

# Verify committed harness baseline artifacts match data/dictation-eval-fixtures.jsonl byte-for-byte
npm run eval:dictation:check
```
