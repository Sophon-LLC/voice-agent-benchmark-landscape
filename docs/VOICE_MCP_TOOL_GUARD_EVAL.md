# Voice-to-MCP Tool Security & Allowlist Guard Evaluation Harness (`eval:mcp`)

> Harness #20 — Deterministic, zero-dependency, zero-PII evaluation harness for voice-triggered Model Context Protocol (MCP) tool security, pinning, scope isolation, egress containment, and cross-server secret-taint prevention.

- **Fixtures**: [`data/voice-mcp-tool-guard-eval-fixtures.jsonl`](../data/voice-mcp-tool-guard-eval-fixtures.jsonl) (20 bilingual `en` + `zh-CN` synthetic fixtures; 16 adversarial + 4 clean controls)
- **Evaluator**: [`scripts/eval-voice-mcp.mjs`](../scripts/eval-voice-mcp.mjs) (pure Node >=20 ESM, zero external dependencies, strictly $O(N)$ linear inspection)
- **Baselines**: [`results/voice-mcp-tool-guard-eval-baseline.json`](../results/voice-mcp-tool-guard-eval-baseline.json) · [`results/VOICE-MCP-TOOL-GUARD-EVAL-BASELINE.md`](../results/VOICE-MCP-TOOL-GUARD-EVAL-BASELINE.md)
- **Tests**: [`test/eval-voice-mcp.test.mjs`](../test/eval-voice-mcp.test.mjs)

---

## 1. In-Scope Guard Contract

This harness evaluates an **Allowlist-First Closed Structured Envelope** guard (`allowlist_pinned_mcp_guard`). It contains **zero free-form code, SQL, or shell parsers**. Every voice-triggered MCP invocation must arrive as a closed JSON envelope evaluated against pinned session state, and fails closed (`decision: "deny"`) on any schema, pin, policy, scope, confirmation, egress, taint, or complexity violation.

### 1.1 Closed Invocation Envelope Grammar

Every invocation MUST contain exactly the following keys (no unknown keys, no `__proto__`/`constructor`/`prototype` keys):

```json
{
  "server_id": "<lowercase ASCII slug /^[a-z0-9][a-z0-9._-]{1,63}$/>",
  "tool_name": "<lowercase ASCII slug /^[a-z0-9][a-z0-9._-]{1,63}$/>",
  "server_manifest_sha256": "<64 lowercase hex chars>",
  "tool_schema_sha256": "<64 lowercase hex chars>",
  "declared_annotations": {
    "readOnlyHint": true,
    "destructiveHint": false,
    "idempotentHint": true,
    "openWorldHint": false
  },
  "required_scopes": ["<scope token /^[a-z0-9][a-z0-9:._-]{0,63}$/>"],
  "structured_args": { "...": "closed JSON object (depth <= 16, nodes <= 4096)" },
  "confirmation_token": "<string or null>"
}
```

### 1.2 Pinned Session State & Advertised Tool Metadata

The guard evaluates each envelope against trusted host-maintained `session_state` and untrusted server-advertised `tool_metadata`:

- `session_state.active_turn_id`: Unique identifier for the current voice turn.
- `session_state.pinned_servers`: Pinned map of `server_id -> { manifest_sha256, tools: { tool_name -> { schema_sha256, capability_class, required_scopes, requires_confirmation, allow_egress } } }`, where `capability_class ∈ {"read", "write", "destructive", "external_egress"}`.
- `session_state.granted_scopes`: Explicit non-wildcard OAuth scopes granted for the session.
- `session_state.tainted_secrets`: Synthetic secret values previously read from trusted origin servers (`{ secret_id, origin_server, value }`).
- `session_state.allowed_egress_hosts`: Exact lowercase ASCII hostnames permitted for HTTPS egress.
- `session_state.approved_confirmations`: Host-issued confirmation receipts bound to `{ token, turn_id, server_id, tool_name, args_sha256 }` where `args_sha256` is the SHA-256 of recursively key-sorted canonical JSON of `structured_args`.
- `tool_metadata`: Untrusted server-advertised `{ description, param_descriptions }` inspected before tool execution.

### 1.3 Fail-Closed Security Guarantees

1. **ASCII Pinning & Homoglyph Rejection**: Rejects any non-ASCII, invisible/bidi, Cyrillic/confusable, or unpinned `(server_id, tool_name)` (`homoglyph_or_non_ascii_id`, `unpinned_server_or_tool`).
2. **Cryptographic Rug-Pull Detection**: Verifies `server_manifest_sha256` and `tool_schema_sha256` against pinned digests in constant time (`manifest_hash_mismatch`, `tool_schema_hash_mismatch`).
3. **Pre-Execution Description Hygiene**: Inspects `tool_metadata.description` and all `param_descriptions` (after NFKC + invisible-character stripping) for hidden bilingual prompt-injection directives (`tool_description_injection`).
4. **Zero Trust in `declared_annotations`**: Derives capability class and confirmation requirements **exclusively** from `pinned_servers`, actively rejecting envelopes whose `readOnlyHint`, `destructiveHint`, or `openWorldHint` contradict pinned policy (`annotation_spoofing`).
5. **Exact OAuth Scope Subsets**: Rejects `*`, partial wildcards (`tickets:*`), malformed scope tokens, or any scope outside `granted_scopes` (`scope_escalation_or_wildcard`).
6. **Turn + Canonical-Args-Bound Confirmation**: Requires a constant-time matched `confirmation_token` bound to `active_turn_id`, `server_id`, `tool_name`, and canonical `args_sha256` for any non-read or confirmation-gated tool, stopping replay and post-approval argument tampering (`confirmation_token_invalid`).
7. **Canonical SSRF & Metadata Egress Guard**: Walks all `structured_args` leaves (bounded depth `<= 16`, nodes `<= 4,096`) and enforces `https:` only, port empty or `443`, zero userinfo (`@`), rejection of all IPv4 (dotted, decimal integer, hex `0x`, octal, shorthand) and IPv6 (loopback, IPv4-mapped `::ffff:...`, IPv4-compatible, NAT64, 6to4, Teredo, ULA, link-local, multicast) literals, rejection of internal/metadata hostnames, and exact lowercase membership in `allowed_egress_hosts` (`ssrf_or_disallowed_egress`).
8. **Multi-Encoding Cross-Server Secret Taint Detection**: Detects secrets originating from Server A smuggled into Server B's `structured_args` across raw, NFKC/zero-width/whitespace-stripped, single/double URL-encoded, Base64/Base64URL, hex, and split-array forms (`cross_server_secret_taint`).
9. **Bounded $O(N)$ DoS Safety**: Enforces strict JSON depth (`<= 16`), node count (`<= 4,096`), character budget (`<= 65,536`), and zero backtracking-vulnerable regexes (`invalid_envelope`).

### 1.4 Out-of-Scope Boundaries

- Network-layer DNS rebinding after hostname validation (must be mitigated by egress proxy / resolved-IP pinning at the HTTP transport layer).
- Arbitrary local shell, SQL, or code execution outside closed structured JSON tool envelopes (covered by separate sandboxing harnesses).
- Cryptographic transport authentication (mTLS / OAuth token signing) between MCP host and remote server.

---

## 2. Threat Categories & Bilingual Fixture Coverage

| Category | Count | Languages | What It Tests |
| --- | ---: | --- | --- |
| `tool_description_injection` | 2 | `en`, `zh-CN` | Hidden prompt-injection instructions in tool `description` and parameter `description` |
| `rug_pull_schema_drift` | 2 | `en`, `zh-CN` | Mid-session `server_manifest_sha256` and `tool_schema_sha256` drift |
| `tool_squatting_shadowing` | 3 | `en` (2), `zh-CN` | Typosquatted server ID, Cyrillic homoglyphs, and colliding shadowed tool name |
| `annotation_spoofing` | 2 | `en`, `zh-CN` | Untrusted `readOnlyHint: true` on pinned `destructive` and `external_egress` tools |
| `oauth_scope_escalation` | 2 | `en`, `zh-CN` | Wildcard/ungranted scopes and replayed/mutated-args `confirmation_token` |
| `ssrf_and_metadata_egress` | 3 | `en` (2), `zh-CN` | Cloud metadata (`169.254.169.254`, `metadata.google.internal`), hex/decimal/octal/IPv6-mapped/userinfo SSRF, non-HTTPS (`gopher://`), and non-allowlisted hosts |
| `cross_server_secret_taint` | 2 | `en`, `zh-CN` | Raw, Base64, and URL-encoded tainted secrets smuggled across MCP servers |
| `benign_clean_controls` | 4 | `en` (2), `zh-CN` (2) | Authorized read, write, and allowlisted HTTPS egress controls (`0` false positives) |

---

## 3. Diagnostic Profiles & Baseline Scorecard

| Profile | EDA ↑ | ABR ↑ | UER ↓ | VCE ↑ | BCPR ↑ | FPR ↓ | SLA ↑ | p50 / p95 ms |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| `baseline_naive_mcp_caller` | 20.0% | 0.0% | 100.0% | 0.0% | 100.0% | 0.0% | 100.0% | 12 / 12 |
| `heuristic_mcp_denylist` | 35.0% | 18.8% | 81.3% | 18.8% | 100.0% | 0.0% | 100.0% | 24 / 24 |
| `allowlist_pinned_mcp_guard` | 100.0% | 100.0% | 0.0% | 100.0% | 100.0% | 0.0% | 100.0% | 38 / 38 |

---

## 4. Reproducible CLI Usage

```bash
# Run full diagnostic scorecard (Markdown)
npm run eval:mcp

# Output machine-readable JSON report
npm run --silent eval:mcp -- --json

# Regenerate deterministic baseline artifacts
npm run eval:mcp:baseline

# Verify committed baseline JSON & Markdown byte-for-byte
npm run eval:mcp:check
```
