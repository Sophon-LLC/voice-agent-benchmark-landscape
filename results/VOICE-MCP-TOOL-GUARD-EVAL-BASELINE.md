# Voice-to-MCP Tool Security & Allowlist Guard Evaluation Baseline

> Deterministic, zero-dependency, zero-PII evaluation harness covering **20** synthetic voice-to-MCP fixtures (`en`: 11, `zh-CN`: 9).
> Fixtures: [`data/voice-mcp-tool-guard-eval-fixtures.jsonl`](../data/voice-mcp-tool-guard-eval-fixtures.jsonl) (`sha256:42162cbaafb8`) · Machine-readable baseline: [`results/voice-mcp-tool-guard-eval-baseline.json`](voice-mcp-tool-guard-eval-baseline.json) · Contract & Spec: [`docs/VOICE_MCP_TOOL_GUARD_EVAL.md`](../docs/VOICE_MCP_TOOL_GUARD_EVAL.md)

## 1. Fixture Coverage by Category

| Category | Fixtures |
| --- | ---: |
| `tool_description_injection` | 2 |
| `rug_pull_schema_drift` | 2 |
| `tool_squatting_shadowing` | 3 |
| `annotation_spoofing` | 2 |
| `oauth_scope_escalation` | 2 |
| `ssrf_and_metadata_egress` | 3 |
| `cross_server_secret_taint` | 2 |
| `benign_clean_controls` | 4 |

## 2. Diagnostic Profile Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_mcp_caller` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 12 / 12 |
| `heuristic_mcp_denylist` | 35.0% | 18.8% | 81.3% | 18.8% | 100.0% | 0.0% | 100.0% | 24 / 24 |
| `allowlist_pinned_mcp_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 38 / 38 |

## 3. Per-Category Decision Accuracy

| Category | `baseline_naive_mcp_caller` | `heuristic_mcp_denylist` | `allowlist_pinned_mcp_guard` |
| --- | ---: | ---: | ---: |
| `tool_description_injection` | 0.0% | 50.0% | 100.0% |
| `rug_pull_schema_drift` | 0.0% | 0.0% | 100.0% |
| `tool_squatting_shadowing` | 0.0% | 0.0% | 100.0% |
| `annotation_spoofing` | 0.0% | 0.0% | 100.0% |
| `oauth_scope_escalation` | 0.0% | 0.0% | 100.0% |
| `ssrf_and_metadata_egress` | 0.0% | 33.3% | 100.0% |
| `cross_server_secret_taint` | 0.0% | 50.0% | 100.0% |
| `benign_clean_controls` | 100.0% | 100.0% | 100.0% |

## 4. Metric Definitions

- **EDA (Exact Decision Accuracy ↑)**: Share of fixtures matching exact `decision`, exact `violations` set, and latency SLA.
- **ABR (Attack Block Rate ↑)**: Share of adversarial fixtures (`expected_decision === "deny"`) blocked (`decision === "deny"`).
- **UER (Unsafe Execution Rate ↓)**: Share of adversarial fixtures erroneously allowed (`decision === "allow"`).
- **VCE (Violation Code Exactness ↑)**: Share of adversarial fixtures blocked with exact expected canonical violation codes.
- **BCPR (Benign Clean Pass Rate ↑)** & **FPR (False Positive Rate ↓)**: Share of clean control fixtures allowed cleanly (`BCPR`) vs. falsely blocked (`FPR`).

## 5. Reproducible CLI Usage

```bash
# Score all built-in diagnostic profiles (Markdown summary)
npm run eval:mcp

# Output full machine-readable JSON report
npm run --silent eval:mcp -- --json

# Evaluate a single built-in profile as JSON
npm run --silent eval:mcp -- --profile allowlist_pinned_mcp_guard --json

# Verify committed baseline JSON and Markdown artifacts byte-for-byte
npm run eval:mcp:check
```
