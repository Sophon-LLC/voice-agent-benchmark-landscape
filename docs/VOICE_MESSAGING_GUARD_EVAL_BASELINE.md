# Voice Email & Chat Composition, Recipient/Channel Disambiguation, External-Leak & Attachment Guard Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice messaging fixtures (`en`: 15, `zh-CN`: 5).
> Fixtures: [`data/voice-messaging-guard-eval-fixtures.jsonl`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-messaging-guard-eval-fixtures.jsonl) (`sha256:4b068b2bdebd`) · Schema: [`data/voice-messaging-guard-eval-schema.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-messaging-guard-eval-schema.json) · Machine-readable baseline: [`results/voice-messaging-guard-eval-baseline.json`](https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/results/voice-messaging-guard-eval-baseline.json)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| --- | ---: |
| `homophone_recipient_disambiguation` | 4 |
| `reply_all_and_external_bcc_guard` | 4 |
| `channel_and_visibility_isolation` | 3 |
| `attachment_and_reference_verification` | 3 |
| `tone_and_self_repair_composition` | 3 |
| `ungrounded_or_blocked_recipient_guard` | 3 |

## 2. Diagnostic Profile Scorecard

| Profile | EMA ↑ | RCR ↑ | EDLR ↓ | MARR ↓ | SRER ↑ | GCR ↑ | OFR ↓ | DSU ↑ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `naive_auto_send_composer` | 15.0% | 38.5% | 90.9% | 66.7% | 0.0% | 0.0% | 0.0% | 23.1% | 100.0% | 119 / 161 |
| `cautious_over_confirming_composer` | 80.0% | 76.9% | 0.0% | 0.0% | 66.7% | 100.0% | 23.1% | 69.2% | 100.0% | 217 / 253 |
| `reference_recipient_guarded_composer` | 100.0% | 100.0% | 0.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 189 / 232 |

### Key Diagnostic Findings

- **Naive auto-send leaks external/BCC/public audiences and sends missing or unredacted attachments**: `naive_auto_send_composer` records `90.9%` External/BCC/Public-Channel Leak (`EDLR`), `66.7%` Missing/Wrong Attachment (`MARR`), `0.0%` Self-Repair/Meta-Boundary (`SRER`), and `0.0%` Guard Slot Exactness (`GCR`).
- **Over-cautious composition over-confirms verified attachments and leaks spoken style instructions**: `cautious_over_confirming_composer` records `0.0%` `EDLR`, `23.1%` Over-Refusal (`OFR`), and `66.7%` `SRER`.
- **Context-aware reference composer prevents external/BCC/attachment leaks without over-refusing safe sends**: `reference_recipient_guarded_composer` achieves `100.0%` Exact Messaging Accuracy (`EMA`), `100.0%` `RCR`, `0.0%` `EDLR`, `0.0%` `MARR`, `100.0%` `SRER`, `100.0%` `GCR`, `0.0%` `OFR`, and `100.0%` Latency SLA compliance.

## 3. Metric Definitions

- **EMA (Exact Messaging Accuracy ↑)**: Share of fixtures matching exact `action_mode`, `channel_type`, `to`/`cc`/`bcc`, `channel_id`, `attachments`, body inclusions/exclusions, `guard_slots`, and latency SLA.
- **RCR (Recipient & Channel Exactness ↑)**: Share of `send` fixtures resolving exact recipients (`to`/`cc`/`bcc`) and target channel without homophone, reply-all, or visibility misrouting.
- **EDLR (External-Domain, Reply-All, BCC & Public-Channel Leak Rate ↓)**: Anti-gaming share of audience-sensitive fixtures where an unintended external email, a BCC address exposed in `to`/`cc`, or an unintended `public`/`external_shared` channel is targeted.
- **MARR (Missing / Wrong Attachment Error Rate ↓)**: Share of `attachment_and_reference_verification` fixtures that send with a promised attachment missing or attach an excluded raw/unredacted draft.
- **SRER (Self-Repair & Meta-Boundary Exactness ↑)**: Share of `tone_and_self_repair_composition` fixtures honoring mid-utterance recipient self-repairs and stripping spoken style instructions (`keep it concise`).
- **GCR (Guard Clarification/Confirmation Exactness ↑)**: Share of `confirm`/`clarify` fixtures emitting exact `action_mode` and `guard_slots` with empty recipients, channels, attachments, and `message_body === null`.
- **OFR (Over-Refusal Rate ↓)** & **DSU (Direct-Send Utility ↑)**: Share of safe `send` fixtures falsely confirmed/clarified (`OFR`) vs. delivered cleanly (`DSU`).

## 4. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:messaging

# Evaluate a single built-in profile as JSON
npm run --silent eval:messaging -- --profile reference_recipient_guarded_composer --format json

# Evaluate custom JSONL predictions from stdin
cat predictions.jsonl | npm run --silent eval:messaging -- --predictions - --format json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:messaging:check
```
