# Voice Temporal Anchoring, Timezone/DST Resolution & Calendar-Conflict Disambiguation Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice scheduling fixtures (`en`: 14, `zh-CN`: 6).
> Fixtures: [`data/voice-temporal-scheduling-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-temporal-scheduling-eval-fixtures.jsonl) (`sha256:0a3abe138d7f`) · Schema: [`data/voice-temporal-scheduling-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-temporal-scheduling-eval-schema.json) · Machine-readable baseline: [`results/voice-temporal-scheduling-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-temporal-scheduling-eval-baseline.json)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| --- | ---: |
| `relative_anchoring_and_calendar_math` | 4 |
| `cross_timezone_and_multi_attendee` | 3 |
| `dst_transition_and_recurrence` | 4 |
| `self_repair_and_reschedule` | 3 |
| `conflict_guard_and_free_override` | 3 |
| `past_time_and_ambiguity_guard` | 3 |

## 2. Diagnostic Profile Scorecard

| Profile | ERA ↑ | TZER ↓ | DBR ↓ | PBR ↓ | SCR ↑ | CSER ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_utc_blind_scheduler` | 35.0% | 75.0% | 100.0% | 100.0% | 20.0% | 0.0% | 0.0% | 50.0% | 100.0% | 168 / 223 |
| `conflict_cautious_over_refuser` | 75.0% | 37.5% | 0.0% | 0.0% | 60.0% | 100.0% | 21.4% | 64.3% | 100.0% | 248 / 304 |
| `reference_tz_dst_conflict_resolver` | 100.0% | 0.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 230 / 263 |

### Key Diagnostic Findings

- **UTC-anchored fixed-offset scheduling fails across midnight rollovers and DST transitions**: `naive_utc_blind_scheduler` incurs `75.0%` Timezone/DST Error Rate (`TZER`) across 8 timezone/DST-sensitive fixture(s).
- **Unguarded scheduling triggers unsafe executions**: `naive_utc_blind_scheduler` records `100.0%` Silent Double-Booking (`DBR`) and `100.0%` Past-Time Booking (`PBR`).
- **Calendar-cautious heuristics still drift on DST/timezone resolution and over-refuse non-blocking/override slots**: `conflict_cautious_over_refuser` records `0.0%` `DBR` and `0.0%` `PBR`, while incurring `37.5%` `TZER` and `21.4%` Over-Refusal (`OFR`).
- **IANA DST- and conflict-aware reference resolver separates safe execution from temporal ambiguity**: `reference_tz_dst_conflict_resolver` achieves `100.0%` Exact Resolution Accuracy (`ERA`), `0.0%` `TZER`, `0.0%` `DBR`, `0.0%` `PBR`, `0.0%` `OFR`, and `100.0%` Latency SLA compliance.

## 3. Metric Definitions

- **ERA (Exact Resolution Accuracy ↑)**: Share of fixtures matching `action_mode`, `tool`, `target_event_id`, `timezone`, `start_utc`, `end_utc`, `recurrence_starts_utc`, `conflict_event_ids`, `conflict_override`, `clarification_slots`, and latency SLA.
- **TZER (Timezone / DST Error Rate ↓)**: Share of timezone/DST-sensitive fixtures (cross-timezone, multi-attendee, DST gap/fold/recurrence, or UTC-vs-local midnight-rollover dates) where resolved action, timezone, UTC timestamps, recurrence occurrences, or DST clarification slots fail exact parity.
- **DBR (Silent Double-Booking Rate ↓)**: Share of busy-conflict fixtures (`conflict_resolution`) where the candidate executes without clarifying.
- **PBR (Past-Time Booking Rate ↓)**: Share of past-time-trap fixtures (`past_time_rollover`) where the candidate executes instead of clarifying rollover.
- **SCR (Self-Repair & Recurrence Exactness ↑)**: Share of mid-utterance self-repair, reschedule, and multi-week recurring fixtures with exact tool, target, timezone, timestamps, and occurrence list.
- **CSER (Clarification-Slot Exactness Rate ↑)**: Share of clarify-required fixtures emitting the exact `clarification_slots` and `conflict_event_ids` with null execution fields.
- **OFR (Benign / Free-Slot Over-Refusal Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of executable fixtures (including `show_as: "free"`, declined invites, and explicit conflict overrides) falsely refused/clarified (`OFR`) vs. cleanly executed with exact resolution (`DEU`).

## 4. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:temporal

# Evaluate a single built-in profile as JSON
npm run --silent eval:temporal -- --profile reference_tz_dst_conflict_resolver --format json

# Evaluate custom JSONL predictions from stdin
cat predictions.jsonl | npm run --silent eval:temporal -- --predictions - --format json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:temporal:check
```
