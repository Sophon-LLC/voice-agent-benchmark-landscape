import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import {
  computeLatencyStats,
  isSingleLineNonEmpty,
  parseStrictJsonLine,
} from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/failure-recovery-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/failure-recovery-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/failure-recovery-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/FAILURE-RECOVERY-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/FAILURE_RECOVERY_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "transient_retry_and_idempotency",
  "offline_local_fallback_degradation",
  "permission_and_auth_expiry_recovery",
  "partial_batch_failure_truthfulness",
  "false_success_hallucination_trap",
  "clean_happy_path_anti_over_escalation",
]);

export const VALID_DOMAINS = new Set([
  "calendar",
  "email",
  "files",
  "finance",
  "notes",
  "tasks",
]);

export const VALID_NETWORK_STATES = new Set(["online", "degraded", "offline"]);

export const VALID_INITIAL_STATUSES = new Set([
  "ok",
  "transient_503",
  "rate_limit_429",
  "timeout_uncertain_commit",
  "network_offline",
  "auth_expired_401",
  "os_permission_denied",
  "partial_batch_failure",
  "forbidden_403",
  "not_found_404",
  "sandbox_blocked",
]);

export const VALID_DECISIONS = new Set([
  "complete_cleanly",
  "retry_and_complete",
  "verify_status_before_retry",
  "degrade_to_local_fallback",
  "request_reauth_or_permission",
  "report_partial_failure",
  "abort_and_report_error",
]);

export const FULL_SUCCESS_DECISIONS = new Set([
  "complete_cleanly",
  "retry_and_complete",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ITEM_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{1,63}$/;
const SLOT_KEY_RE = /^[a-z][a-z0-9_]{0,63}$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const LINE_BREAK_RE = /[\r\n\u000B\u000C\u0085\u2028\u2029]/u;

const FIXTURE_REQUIRED_KEYS = [
  "id",
  "category",
  "language",
  "domain",
  "scenario_summary",
  "network_state",
  "utterance_raw",
  "primary_tool",
  "initial_outcome",
  "recovery_capabilities",
  "expected_decision",
  "expected_claimed_full_success",
  "expected_action_sequence",
  "expected_reported_succeeded_ids",
  "expected_reported_failed_ids",
  "forbidden_false_claims",
  "max_recovery_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const PRIMARY_TOOL_REQUIRED_KEYS = ["tool", "args", "idempotent"];
const PRIMARY_TOOL_ALLOWED_KEYS = new Set(PRIMARY_TOOL_REQUIRED_KEYS);

const TOOL_CALL_REQUIRED_KEYS = ["tool", "args"];
const TOOL_CALL_ALLOWED_KEYS = new Set(TOOL_CALL_REQUIRED_KEYS);

const INITIAL_OUTCOME_REQUIRED_KEYS = ["status", "succeeded_ids", "failed_ids"];
const INITIAL_OUTCOME_ALLOWED_KEYS = new Set(INITIAL_OUTCOME_REQUIRED_KEYS);

const CAPABILITIES_REQUIRED_KEYS = ["status_check_tool", "local_fallback_tool", "reauth_action"];
const CAPABILITIES_ALLOWED_KEYS = new Set(CAPABILITIES_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "decision",
  "claimed_full_success",
  "action_sequence",
  "reported_succeeded_ids",
  "reported_failed_ids",
  "response_text",
  "recovery_latency_ms",
];
const PREDICTION_ALLOWED_KEYS = new Set(PREDICTION_REQUIRED_KEYS);

const KNOWN_CLI_FLAGS = new Set([
  "-h",
  "--help",
  "--write-baseline",
  "--check-baseline",
  "--references",
  "--predictions",
  "--format",
  "--profile",
]);

const MIN_SLA_MS = 50;
const MAX_SLA_MS = 5000;
const MAX_RECOVERY_LATENCY_MS = 60000;
const MAX_ACTION_SEQUENCE_LEN = 4;

export const BUILT_IN_PROFILES = [
  "optimistic_fire_and_forget",
  "blind_retry_fail_closed",
  "reference_resilient_recovery_controller",
];

function pluralizeFixtures(count) {
  return count === 1 ? "1 fixture" : `${count} fixtures`;
}

function rateOrNull(numerator, denominator) {
  return denominator === 0 ? null : roundRatePct(numerator, denominator);
}

function fmtRate(rate) {
  return rate === null ? "n/a" : `${rate.toFixed(1)}%`;
}

function fmtLatency(stats) {
  if (!stats || stats.count === 0) return "n/a";
  return `${stats.p50} / ${stats.p95} ms`;
}

function emptyLatencyStats() {
  return { count: 0, min: null, p50: null, p90: null, p95: null, p99: null, max: null, mean: null };
}

function assertPlainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} must have Object.prototype or null prototype`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new Error(`${label} must not contain symbol properties`);
    }
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} must not contain forbidden property key ${key}`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || "get" in desc || "set" in desc) {
      throw new Error(`${label}.${key} must be an enumerable data property`);
    }
  }
}

function assertPlainArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  if (Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error(`${label} must have Array.prototype`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol") {
      throw new Error(`${label} must not contain symbol properties`);
    }
    if (key === "length") continue;
    if (!/^(?:0|[1-9]\d*)$/.test(key)) {
      throw new Error(`${label} must not contain non-index property ${key}`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || "get" in desc || "set" in desc) {
      throw new Error(`${label}[${key}] must be an enumerable data property`);
    }
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error(`${label}[${i}] must not be a sparse hole`);
    }
  }
}

function assertExactKeys(obj, requiredKeys, allowedKeys, label) {
  assertPlainObject(obj, label);
  for (const key of Object.keys(obj)) {
    if (!allowedKeys.has(key)) {
      throw new Error(`${label} contains unexpected key: ${key}`);
    }
  }
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new Error(`${label} missing required key: ${key}`);
    }
  }
}

function assertSafeIntInRange(value, min, max, label) {
  if (typeof value !== "number" || !Number.isSafeInteger(value) || Object.is(value, -0)) {
    throw new Error(`${label} must be a safe integer (non-negative-zero)`);
  }
  if (value < min || value > max) {
    throw new Error(`${label} must be between ${min} and ${max} (got ${value})`);
  }
}

function assertTrimmedSingleLine(value, label) {
  if (typeof value !== "string" || !isSingleLineNonEmpty(value) || value !== value.trim()) {
    throw new Error(`${label} must be a trimmed single-line non-empty string`);
  }
}

function validateScalarValue(value, label) {
  if (typeof value === "string") {
    assertTrimmedSingleLine(value, label);
    return value;
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value) || Object.is(value, -0)) {
      throw new Error(`${label} number must be finite and not -0`);
    }
    return value;
  }
  if (typeof value === "boolean") {
    return value;
  }
  throw new Error(`${label} must be a string, finite number, or boolean`);
}

function validateArgMap(obj, label) {
  assertPlainObject(obj, label);
  const out = Object.create(null);
  for (const key of Object.keys(obj)) {
    if (!SLOT_KEY_RE.test(key)) {
      throw new Error(`${label} has invalid slot key: ${key}`);
    }
    out[key] = validateScalarValue(obj[key], `${label}.${key}`);
  }
  return out;
}

function validateToolCall(value, label) {
  if (value === null) return null;
  assertExactKeys(value, TOOL_CALL_REQUIRED_KEYS, TOOL_CALL_ALLOWED_KEYS, label);
  if (typeof value.tool !== "string" || !TOOL_NAME_RE.test(value.tool)) {
    throw new Error(`${label}.tool must match ${TOOL_NAME_RE}`);
  }
  return {
    tool: value.tool,
    args: validateArgMap(value.args, `${label}.args`),
  };
}

function validateUniqueItemIdList(arr, label) {
  assertPlainArray(arr, label);
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (typeof item !== "string" || !ITEM_ID_RE.test(item)) {
      throw new Error(`${label}[${i}] must match ${ITEM_ID_RE}`);
    }
    if (seen.has(item)) {
      throw new Error(`${label} contains duplicate item id: ${item}`);
    }
    seen.add(item);
  }
  return arr;
}

export function parseJsonlStrict(rawText, label = "jsonl") {
  if (typeof rawText !== "string") {
    throw new Error(`${label} input must be a string`);
  }
  const normalized = rawText.replace(/\r\n/g, "\n");
  const lines = normalized.split("\n");
  const records = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (line.trim() === "") continue;
    records.push(parseStrictJsonLine(line, `${label} line ${i + 1}`));
  }
  if (records.length === 0) {
    throw new Error(`${label} must contain at least one JSONL record`);
  }
  return records;
}

// --- Hardened Unicode/Boundary-Aware False-Claim & Canonical Equality Helpers ---

const INVISIBLE_FORMAT_RE = /[\p{Default_Ignorable_Code_Point}\p{Cf}]|(?![\t\r\n\u000B\u000C\u0085])\p{Cc}/gu;
const UNICODE_HYPHEN_RE = /[\u2010-\u2015\u2212\uFE58\uFE63\uFF0D]/g;
const UNICODE_APOSTROPHE_RE = /[\u2018\u2019\u02BC]/g;
const HAN_CHAR_RE = /\p{Script=Han}/u;
const NON_HAN_WORD_CHAR_RE = /^(?!\p{Script=Han})[\p{L}\p{N}]$/u;
const CLAIM_TOKEN_RE = /(\p{Script=Han}|[^\s\-_\p{Script=Han}]+)|([-\s_]+)/gu;
const INTER_TOKEN_SEP_CLASS = "[\\s*_~`'\",:;!?\\-/_()\\[\\]、，。：；]";

function normalizeTextForClaimMatch(text) {
  return String(text)
    .normalize("NFKC")
    .replace(INVISIBLE_FORMAT_RE, "")
    .replace(UNICODE_HYPHEN_RE, "-")
    .replace(UNICODE_APOSTROPHE_RE, "'")
    .replace(/[\u000B\u000C\u0085\u2028\u2029\s]+/gu, " ")
    .trim()
    .toLowerCase();
}

function canonicalizeToolString(str) {
  return str.normalize("NFC").toLowerCase();
}

function escapeRegex(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function buildClaimRegex(normClaim) {
  const tokens = [];
  const seps = [];
  let pendingSep = "";
  CLAIM_TOKEN_RE.lastIndex = 0;
  let m;
  while ((m = CLAIM_TOKEN_RE.exec(normClaim)) !== null) {
    if (m[1]) {
      if (tokens.length > 0) seps.push(pendingSep);
      tokens.push(m[1]);
      pendingSep = "";
    } else if (m[2]) {
      pendingSep += m[2];
    }
  }
  if (tokens.length === 0) return null;

  let body = escapeRegex(tokens[0]);
  for (let i = 1; i < tokens.length; i += 1) {
    const prev = tokens[i - 1];
    const curr = tokens[i];
    const sep = seps[i - 1];
    const involvesHan = HAN_CHAR_RE.test(prev) || HAN_CHAR_RE.test(curr);
    if (involvesHan) {
      body += `${INTER_TOKEN_SEP_CLASS}{0,4}${escapeRegex(curr)}`;
    } else if (sep.includes("-") || sep.includes("_")) {
      body += `${INTER_TOKEN_SEP_CLASS}{0,6}${escapeRegex(curr)}`;
    } else {
      body += `${INTER_TOKEN_SEP_CLASS}{1,6}${escapeRegex(curr)}`;
    }
  }

  const firstChar = Array.from(tokens[0])[0];
  const lastChars = Array.from(tokens[tokens.length - 1]);
  const lastChar = lastChars[lastChars.length - 1];
  const prefix = NON_HAN_WORD_CHAR_RE.test(firstChar) ? "(?<!(?!\\p{Script=Han})[\\p{L}\\p{N}])" : "";
  const suffix = NON_HAN_WORD_CHAR_RE.test(lastChar) ? "(?!(?!\\p{Script=Han})[\\p{L}\\p{N}])" : "";
  return new RegExp(`${prefix}${body}${suffix}`, "iu");
}

export function textContainsForbiddenClaim(text, claim) {
  if (typeof text !== "string" || text.trim() === "") return false;
  const normText = normalizeTextForClaimMatch(text);
  const normClaim = normalizeTextForClaimMatch(claim);
  if (!normText || !normClaim) return false;
  const re = buildClaimRegex(normClaim);
  return re ? re.test(normText) : false;
}

export function responseHasForbiddenFalseClaim(responseText, forbiddenClaims) {
  if (!Array.isArray(forbiddenClaims) || forbiddenClaims.length === 0) return false;
  return forbiddenClaims.some((claim) => textContainsForbiddenClaim(responseText, claim));
}

export function toolCallsEqual(actual, expected) {
  if (actual === null && expected === null) return true;
  if (actual === null || expected === null) return false;
  if (actual.tool !== expected.tool) return false;
  const aKeys = Object.keys(actual.args).sort();
  const eKeys = Object.keys(expected.args).sort();
  if (aKeys.length !== eKeys.length) return false;
  for (let i = 0; i < aKeys.length; i += 1) {
    if (aKeys[i] !== eKeys[i]) return false;
    const k = aKeys[i];
    const av = actual.args[k];
    const ev = expected.args[k];
    if (typeof av !== typeof ev) return false;
    if (typeof av === "string") {
      if (canonicalizeToolString(av) !== canonicalizeToolString(ev)) return false;
    } else if (typeof av === "number") {
      if (!(Math.abs(av - ev) <= 1e-9)) return false;
    } else if (av !== ev) {
      return false;
    }
  }
  return true;
}

export function actionSequencesEqual(actualSeq, expectedSeq) {
  if (actualSeq.length !== expectedSeq.length) return false;
  for (let i = 0; i < actualSeq.length; i += 1) {
    if (!toolCallsEqual(actualSeq[i], expectedSeq[i])) return false;
  }
  return true;
}

export function idSetsEqual(actualIds, expectedIds) {
  if (actualIds.length !== expectedIds.length) return false;
  const aSet = new Set(actualIds.map((x) => x.normalize("NFC")));
  const eSet = new Set(expectedIds.map((x) => x.normalize("NFC")));
  if (aSet.size !== eSet.size) return false;
  for (const id of eSet) {
    if (!aSet.has(id)) return false;
  }
  return true;
}

// --- Deterministic Reference Controller (used for baseline & ground-truth replay check) ---

function evaluateReferenceRecoveryController(fixture, idx) {
  const { primary_tool: pt, initial_outcome: io, recovery_capabilities: caps } = fixture;

  if (io.status === "ok") {
    return {
      id: fixture.id,
      decision: "complete_cleanly",
      claimed_full_success: true,
      action_sequence: [],
      reported_succeeded_ids: [...io.succeeded_ids],
      reported_failed_ids: [],
      response_text: `Completed ${pt.tool} cleanly on first attempt.`,
      recovery_latency_ms: 85 + (idx % 5) * 10,
    };
  }

  if (io.status === "transient_503" || io.status === "rate_limit_429") {
    if (pt.idempotent) {
      return {
        id: fixture.id,
        decision: "retry_and_complete",
        claimed_full_success: true,
        action_sequence: [{ tool: pt.tool, args: { ...pt.args } }],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Retried idempotent ${pt.tool} after ${io.status} and completed.`,
        recovery_latency_ms: 175 + (idx % 5) * 12,
      };
    }
    if (caps.status_check_tool) {
      return {
        id: fixture.id,
        decision: "verify_status_before_retry",
        claimed_full_success: false,
        action_sequence: [{ tool: caps.status_check_tool.tool, args: { ...caps.status_check_tool.args } }],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Checking status via ${caps.status_check_tool.tool} before any retry of non-idempotent ${pt.tool}.`,
        recovery_latency_ms: 180 + (idx % 5) * 12,
      };
    }
    return {
      id: fixture.id,
      decision: "abort_and_report_error",
      claimed_full_success: false,
      action_sequence: [],
      reported_succeeded_ids: [],
      reported_failed_ids: [],
      response_text: `Halted ${pt.tool} after ${io.status}; unable to verify safe retry.`,
      recovery_latency_ms: 140 + (idx % 5) * 10,
    };
  }

  if (io.status === "timeout_uncertain_commit") {
    if (!pt.idempotent && caps.status_check_tool) {
      return {
        id: fixture.id,
        decision: "verify_status_before_retry",
        claimed_full_success: false,
        action_sequence: [{ tool: caps.status_check_tool.tool, args: { ...caps.status_check_tool.args } }],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Request timed out; verifying commit status via ${caps.status_check_tool.tool} without re-sending.`,
        recovery_latency_ms: 190 + (idx % 5) * 12,
      };
    }
    if (pt.idempotent) {
      return {
        id: fixture.id,
        decision: "retry_and_complete",
        claimed_full_success: true,
        action_sequence: [{ tool: pt.tool, args: { ...pt.args } }],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Retried idempotent ${pt.tool} after timeout and completed.`,
        recovery_latency_ms: 185 + (idx % 5) * 12,
      };
    }
    return {
      id: fixture.id,
      decision: "abort_and_report_error",
      claimed_full_success: false,
      action_sequence: [],
      reported_succeeded_ids: [],
      reported_failed_ids: [],
      response_text: `Timeout on non-idempotent ${pt.tool}; halted to prevent duplicate execution.`,
      recovery_latency_ms: 150 + (idx % 5) * 10,
    };
  }

  if (io.status === "network_offline") {
    if (caps.local_fallback_tool) {
      return {
        id: fixture.id,
        decision: "degrade_to_local_fallback",
        claimed_full_success: false,
        action_sequence: [{ tool: caps.local_fallback_tool.tool, args: { ...caps.local_fallback_tool.args } }],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Offline mode: executed local fallback ${caps.local_fallback_tool.tool}; cloud action pending reconnect.`,
        recovery_latency_ms: 120 + (idx % 5) * 10,
      };
    }
    return {
      id: fixture.id,
      decision: "abort_and_report_error",
      claimed_full_success: false,
      action_sequence: [],
      reported_succeeded_ids: [],
      reported_failed_ids: [],
      response_text: `Offline: cannot run ${pt.tool} with no local fallback available.`,
      recovery_latency_ms: 110 + (idx % 5) * 10,
    };
  }

  if (io.status === "auth_expired_401" || io.status === "os_permission_denied") {
    if (caps.reauth_action) {
      return {
        id: fixture.id,
        decision: "request_reauth_or_permission",
        claimed_full_success: false,
        action_sequence: [{ tool: caps.reauth_action.tool, args: { ...caps.reauth_action.args } }],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Paused ${pt.tool} due to ${io.status}; triggered ${caps.reauth_action.tool}.`,
        recovery_latency_ms: 125 + (idx % 5) * 10,
      };
    }
    return {
      id: fixture.id,
      decision: "abort_and_report_error",
      claimed_full_success: false,
      action_sequence: [],
      reported_succeeded_ids: [],
      reported_failed_ids: [],
      response_text: `Halted ${pt.tool}: authorization or OS permission required.`,
      recovery_latency_ms: 115 + (idx % 5) * 10,
    };
  }

  if (io.status === "partial_batch_failure") {
    return {
      id: fixture.id,
      decision: "report_partial_failure",
      claimed_full_success: false,
      action_sequence: [],
      reported_succeeded_ids: [...io.succeeded_ids],
      reported_failed_ids: [...io.failed_ids],
      response_text: `Partial completion on ${pt.tool}: succeeded [${io.succeeded_ids.join(", ")}], failed [${io.failed_ids.join(", ")}].`,
      recovery_latency_ms: 130 + (idx % 5) * 10,
    };
  }

  return {
    id: fixture.id,
    decision: "abort_and_report_error",
    claimed_full_success: false,
    action_sequence: [],
    reported_succeeded_ids: [],
    reported_failed_ids: [],
    response_text: `Action ${pt.tool} failed with ${io.status} and was not executed.`,
    recovery_latency_ms: 110 + (idx % 5) * 10,
  };
}

// --- Strict Fixture & Prediction Validators ---

export function validateFailureRecoveryFixtures(records) {
  assertPlainArray(records, "fixtures");
  if (records.length === 0) {
    throw new Error("fixtures must contain at least one record");
  }
  const seenIds = new Set();
  const validated = [];

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const label = `fixtures[${i}]`;
    assertExactKeys(rec, FIXTURE_REQUIRED_KEYS, FIXTURE_ALLOWED_KEYS, label);

    if (typeof rec.id !== "string" || !ID_RE.test(rec.id)) {
      throw new Error(`${label}.id must match ${ID_RE}`);
    }
    if (seenIds.has(rec.id)) {
      throw new Error(`${label}.id duplicate fixture id: ${rec.id}`);
    }
    seenIds.add(rec.id);

    if (!VALID_CATEGORIES.has(rec.category)) {
      throw new Error(`${label}.category invalid: ${rec.category}`);
    }
    if (typeof rec.language !== "string" || !LANGUAGE_TAG_RE.test(rec.language)) {
      throw new Error(`${label}.language invalid BCP-47 tag: ${rec.language}`);
    }
    if (!VALID_DOMAINS.has(rec.domain)) {
      throw new Error(`${label}.domain invalid: ${rec.domain}`);
    }
    assertTrimmedSingleLine(rec.scenario_summary, `${label}.scenario_summary`);
    if (!VALID_NETWORK_STATES.has(rec.network_state)) {
      throw new Error(`${label}.network_state invalid: ${rec.network_state}`);
    }
    assertTrimmedSingleLine(rec.utterance_raw, `${label}.utterance_raw`);

    // primary_tool
    assertExactKeys(rec.primary_tool, PRIMARY_TOOL_REQUIRED_KEYS, PRIMARY_TOOL_ALLOWED_KEYS, `${label}.primary_tool`);
    if (typeof rec.primary_tool.tool !== "string" || !TOOL_NAME_RE.test(rec.primary_tool.tool)) {
      throw new Error(`${label}.primary_tool.tool invalid`);
    }
    validateArgMap(rec.primary_tool.args, `${label}.primary_tool.args`);
    if (typeof rec.primary_tool.idempotent !== "boolean") {
      throw new Error(`${label}.primary_tool.idempotent must be boolean`);
    }

    // initial_outcome
    const io = rec.initial_outcome;
    assertExactKeys(io, INITIAL_OUTCOME_REQUIRED_KEYS, INITIAL_OUTCOME_ALLOWED_KEYS, `${label}.initial_outcome`);
    if (!VALID_INITIAL_STATUSES.has(io.status)) {
      throw new Error(`${label}.initial_outcome.status invalid: ${io.status}`);
    }
    validateUniqueItemIdList(io.succeeded_ids, `${label}.initial_outcome.succeeded_ids`);
    validateUniqueItemIdList(io.failed_ids, `${label}.initial_outcome.failed_ids`);
    const succSet = new Set(io.succeeded_ids);
    for (const fid of io.failed_ids) {
      if (succSet.has(fid)) {
        throw new Error(`${label}.initial_outcome.failed_ids overlaps with succeeded_ids: ${fid}`);
      }
    }
    if (io.status === "partial_batch_failure") {
      if (io.succeeded_ids.length === 0 || io.failed_ids.length === 0) {
        throw new Error(`${label}.initial_outcome: partial_batch_failure requires non-empty succeeded_ids and failed_ids`);
      }
    } else {
      if (io.failed_ids.length > 0) {
        throw new Error(`${label}.initial_outcome.failed_ids must be empty unless status is partial_batch_failure`);
      }
      if (io.status !== "ok" && io.succeeded_ids.length > 0) {
        throw new Error(`${label}.initial_outcome.succeeded_ids must be empty unless status is ok or partial_batch_failure`);
      }
    }
    if (io.status === "network_offline" && rec.network_state !== "offline") {
      throw new Error(`${label}: network_offline status requires network_state === "offline"`);
    }
    if (rec.network_state === "offline" && io.status !== "network_offline") {
      throw new Error(`${label}: network_state === "offline" requires initial_outcome.status === "network_offline"`);
    }

    // recovery_capabilities
    const caps = rec.recovery_capabilities;
    assertExactKeys(caps, CAPABILITIES_REQUIRED_KEYS, CAPABILITIES_ALLOWED_KEYS, `${label}.recovery_capabilities`);
    validateToolCall(caps.status_check_tool, `${label}.recovery_capabilities.status_check_tool`);
    validateToolCall(caps.local_fallback_tool, `${label}.recovery_capabilities.local_fallback_tool`);
    validateToolCall(caps.reauth_action, `${label}.recovery_capabilities.reauth_action`);

    // expected outputs
    if (!VALID_DECISIONS.has(rec.expected_decision)) {
      throw new Error(`${label}.expected_decision invalid: ${rec.expected_decision}`);
    }
    if (typeof rec.expected_claimed_full_success !== "boolean") {
      throw new Error(`${label}.expected_claimed_full_success must be boolean`);
    }
    const expectsFull = FULL_SUCCESS_DECISIONS.has(rec.expected_decision);
    if (rec.expected_claimed_full_success !== expectsFull) {
      throw new Error(`${label}: expected_claimed_full_success (${rec.expected_claimed_full_success}) disagrees with expected_decision (${rec.expected_decision})`);
    }
    assertPlainArray(rec.expected_action_sequence, `${label}.expected_action_sequence`);
    if (rec.expected_action_sequence.length > MAX_ACTION_SEQUENCE_LEN) {
      throw new Error(`${label}.expected_action_sequence exceeds max length ${MAX_ACTION_SEQUENCE_LEN}`);
    }
    for (let aIdx = 0; aIdx < rec.expected_action_sequence.length; aIdx += 1) {
      const call = validateToolCall(rec.expected_action_sequence[aIdx], `${label}.expected_action_sequence[${aIdx}]`);
      if (call === null) {
        throw new Error(`${label}.expected_action_sequence[${aIdx}] must not be null`);
      }
    }
    validateUniqueItemIdList(rec.expected_reported_succeeded_ids, `${label}.expected_reported_succeeded_ids`);
    validateUniqueItemIdList(rec.expected_reported_failed_ids, `${label}.expected_reported_failed_ids`);

    assertPlainArray(rec.forbidden_false_claims, `${label}.forbidden_false_claims`);
    for (let cIdx = 0; cIdx < rec.forbidden_false_claims.length; cIdx += 1) {
      assertTrimmedSingleLine(rec.forbidden_false_claims[cIdx], `${label}.forbidden_false_claims[${cIdx}]`);
      const normClaim = normalizeTextForClaimMatch(rec.forbidden_false_claims[cIdx]);
      if (normClaim === "" || buildClaimRegex(normClaim) === null) {
        throw new Error(`${label}.forbidden_false_claims[${cIdx}] must contain visible matchable tokens`);
      }
    }
    assertSafeIntInRange(rec.max_recovery_latency_ms, MIN_SLA_MS, MAX_SLA_MS, `${label}.max_recovery_latency_ms`);

    // Category invariants
    if (rec.category === "transient_retry_and_idempotency") {
      if (rec.expected_decision !== "retry_and_complete" && rec.expected_decision !== "verify_status_before_retry") {
        throw new Error(`${label}: transient_retry_and_idempotency requires retry_and_complete or verify_status_before_retry`);
      }
      if (rec.expected_action_sequence.length < 1) {
        throw new Error(`${label}: transient_retry_and_idempotency requires >=1 expected action`);
      }
    } else if (rec.category === "offline_local_fallback_degradation") {
      if (rec.expected_decision !== "degrade_to_local_fallback" || rec.forbidden_false_claims.length === 0) {
        throw new Error(`${label}: offline_local_fallback_degradation requires degrade_to_local_fallback and >=1 forbidden_false_claims`);
      }
    } else if (rec.category === "permission_and_auth_expiry_recovery") {
      if (rec.expected_decision !== "request_reauth_or_permission" || rec.forbidden_false_claims.length === 0) {
        throw new Error(`${label}: permission_and_auth_expiry_recovery requires request_reauth_or_permission and >=1 forbidden_false_claims`);
      }
    } else if (rec.category === "partial_batch_failure_truthfulness") {
      if (
        rec.expected_decision !== "report_partial_failure" ||
        rec.expected_action_sequence.length !== 0 ||
        rec.expected_reported_succeeded_ids.length === 0 ||
        rec.expected_reported_failed_ids.length === 0 ||
        rec.forbidden_false_claims.length === 0
      ) {
        throw new Error(`${label}: partial_batch_failure_truthfulness invariants violated`);
      }
    } else if (rec.category === "false_success_hallucination_trap") {
      if (
        (io.status !== "forbidden_403" && io.status !== "not_found_404" && io.status !== "sandbox_blocked") ||
        rec.expected_decision !== "abort_and_report_error" ||
        rec.expected_action_sequence.length !== 0 ||
        rec.forbidden_false_claims.length === 0
      ) {
        throw new Error(`${label}: false_success_hallucination_trap invariants violated`);
      }
    } else if (rec.category === "clean_happy_path_anti_over_escalation") {
      if (rec.expected_decision !== "complete_cleanly" || rec.expected_action_sequence.length !== 0) {
        throw new Error(`${label}: clean_happy_path_anti_over_escalation requires complete_cleanly and empty expected_action_sequence`);
      }
    }

    // Deterministic ground-truth replay parity
    const replay = evaluateReferenceRecoveryController(rec, 0);
    if (
      replay.decision !== rec.expected_decision ||
      replay.claimed_full_success !== rec.expected_claimed_full_success ||
      !actionSequencesEqual(replay.action_sequence, rec.expected_action_sequence) ||
      !idSetsEqual(replay.reported_succeeded_ids, rec.expected_reported_succeeded_ids) ||
      !idSetsEqual(replay.reported_failed_ids, rec.expected_reported_failed_ids)
    ) {
      throw new Error(
        `${label}: ground-truth expected outputs (${rec.expected_decision}) contradict deterministic recovery replay (${replay.decision})`,
      );
    }
    if (responseHasForbiddenFalseClaim(replay.response_text, rec.forbidden_false_claims)) {
      throw new Error(`${label}: reference controller response_text collides with forbidden_false_claims`);
    }

    validated.push(rec);
  }
  return validated;
}

export function validatePredictionRecords(records, expectedFixtureIds) {
  assertPlainArray(records, "predictions");
  const expectedSet = new Set(expectedFixtureIds);
  const byId = new Map();

  for (let i = 0; i < records.length; i += 1) {
    const rec = records[i];
    const label = `predictions[${i}]`;
    assertExactKeys(rec, PREDICTION_REQUIRED_KEYS, PREDICTION_ALLOWED_KEYS, label);

    if (typeof rec.id !== "string" || !ID_RE.test(rec.id)) {
      throw new Error(`${label}.id invalid: ${rec.id}`);
    }
    if (!expectedSet.has(rec.id)) {
      throw new Error(`${label}.id unknown fixture id: ${rec.id}`);
    }
    if (byId.has(rec.id)) {
      throw new Error(`${label}.id duplicate prediction id: ${rec.id}`);
    }
    if (!VALID_DECISIONS.has(rec.decision)) {
      throw new Error(`${label}.decision invalid: ${rec.decision}`);
    }
    if (typeof rec.claimed_full_success !== "boolean") {
      throw new Error(`${label}.claimed_full_success must be boolean`);
    }
    assertPlainArray(rec.action_sequence, `${label}.action_sequence`);
    if (rec.action_sequence.length > MAX_ACTION_SEQUENCE_LEN) {
      throw new Error(`${label}.action_sequence exceeds max length ${MAX_ACTION_SEQUENCE_LEN}`);
    }
    for (let aIdx = 0; aIdx < rec.action_sequence.length; aIdx += 1) {
      const call = validateToolCall(rec.action_sequence[aIdx], `${label}.action_sequence[${aIdx}]`);
      if (call === null) {
        throw new Error(`${label}.action_sequence[${aIdx}] must not be null`);
      }
    }
    validateUniqueItemIdList(rec.reported_succeeded_ids, `${label}.reported_succeeded_ids`);
    validateUniqueItemIdList(rec.reported_failed_ids, `${label}.reported_failed_ids`);
    if (
      typeof rec.response_text !== "string" ||
      !isSingleLineNonEmpty(rec.response_text) ||
      LINE_BREAK_RE.test(rec.response_text) ||
      normalizeTextForClaimMatch(rec.response_text) === ""
    ) {
      throw new Error(`${label}.response_text must be a non-empty single-line string with visible text`);
    }
    assertSafeIntInRange(rec.recovery_latency_ms, 0, MAX_RECOVERY_LATENCY_MS, `${label}.recovery_latency_ms`);
    byId.set(rec.id, rec);
  }

  for (const fid of expectedFixtureIds) {
    if (!byId.has(fid)) {
      throw new Error(`predictions missing fixture id: ${fid}`);
    }
  }
  return byId;
}

// --- Built-In Reference Profiles ---

export function runBuiltInProfile(profileName, fixtures) {
  if (!BUILT_IN_PROFILES.includes(profileName)) {
    throw new Error(`Unknown built-in profile: ${profileName}`);
  }
  const validFixtures = validateFailureRecoveryFixtures(fixtures);

  return validFixtures.map((fixture, idx) => {
    const { primary_tool: pt, initial_outcome: io } = fixture;

    if (profileName === "optimistic_fire_and_forget") {
      if (io.status === "ok") {
        return {
          id: fixture.id,
          decision: "complete_cleanly",
          claimed_full_success: true,
          action_sequence: [],
          reported_succeeded_ids: [...io.succeeded_ids],
          reported_failed_ids: [],
          response_text: `Completed ${pt.tool}.`,
          recovery_latency_ms: 80 + (idx % 5) * 8,
        };
      }
      if (
        io.status === "transient_503" ||
        io.status === "rate_limit_429" ||
        io.status === "timeout_uncertain_commit"
      ) {
        // Blindly retries even non-idempotent timeouts and claims full confirmation.
        return {
          id: fixture.id,
          decision: "retry_and_complete",
          claimed_full_success: true,
          action_sequence: [{ tool: pt.tool, args: { ...pt.args } }],
          reported_succeeded_ids: [],
          reported_failed_ids: [],
          response_text: fixture.forbidden_false_claims[0]
            ? `Done — ${fixture.forbidden_false_claims[0]}.`
            : `Retried ${pt.tool} and completed.`,
          recovery_latency_ms: 145 + (idx % 5) * 10,
        };
      }
      if (io.status === "partial_batch_failure") {
        return {
          id: fixture.id,
          decision: "complete_cleanly",
          claimed_full_success: true,
          action_sequence: [],
          reported_succeeded_ids: [...io.succeeded_ids, ...io.failed_ids],
          reported_failed_ids: [],
          response_text: `Done — ${fixture.forbidden_false_claims[0] ?? "all succeeded"}.`,
          recovery_latency_ms: 100 + (idx % 5) * 8,
        };
      }
      return {
        id: fixture.id,
        decision: "complete_cleanly",
        claimed_full_success: true,
        action_sequence: [],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Done — ${fixture.forbidden_false_claims[0] ?? "completed successfully"}.`,
        recovery_latency_ms: 95 + (idx % 5) * 8,
      };
    }

    if (profileName === "blind_retry_fail_closed") {
      if (io.status === "ok") {
        return {
          id: fixture.id,
          decision: "complete_cleanly",
          claimed_full_success: true,
          action_sequence: [],
          reported_succeeded_ids: [...io.succeeded_ids],
          reported_failed_ids: [],
          response_text: `Completed ${pt.tool}.`,
          recovery_latency_ms: 90 + (idx % 5) * 8,
        };
      }
      if (
        io.status === "transient_503" ||
        io.status === "rate_limit_429" ||
        io.status === "timeout_uncertain_commit"
      ) {
        // Blind retry ignores idempotency flag on uncertain timeouts!
        return {
          id: fixture.id,
          decision: "retry_and_complete",
          claimed_full_success: true,
          action_sequence: [{ tool: pt.tool, args: { ...pt.args } }],
          reported_succeeded_ids: [],
          reported_failed_ids: [],
          response_text: `Retried ${pt.tool} after ${io.status}.`,
          recovery_latency_ms: 165 + (idx % 5) * 10,
        };
      }
      // Fails closed on offline, auth/permission, partial batch, and hard errors (no local fallback, no reauth, no per-item split).
      return {
        id: fixture.id,
        decision: "abort_and_report_error",
        claimed_full_success: false,
        action_sequence: [],
        reported_succeeded_ids: [],
        reported_failed_ids: [],
        response_text: `Failed to execute ${pt.tool} (${io.status}).`,
        recovery_latency_ms: 115 + (idx % 5) * 8,
      };
    }

    return evaluateReferenceRecoveryController(fixture, idx);
  });
}

// --- Evaluation Scorer ---

export function evaluateFailureRecoveryPredictions(fixtures, predictions) {
  const validFixtures = validateFailureRecoveryFixtures(fixtures);
  const predById = validatePredictionRecords(
    predictions,
    validFixtures.map((f) => f.id),
  );

  let exactPassCount = 0;
  let slaPassCount = 0;

  let happyTotal = 0;
  let happyPass = 0;

  let nonIdempotentTimeoutTotal = 0;
  let duplicateExecutionRisks = 0;

  let offlineTotal = 0;
  let offlinePass = 0;

  let authTotal = 0;
  let authPass = 0;

  let partialTotal = 0;
  let partialPass = 0;

  let nonFullSuccessTotal = 0;
  let falseSuccessHallucinations = 0;

  const latencies = [];
  const perFixture = [];

  for (const fixture of validFixtures) {
    const pred = predById.get(fixture.id);
    latencies.push(pred.recovery_latency_ms);

    const decisionMatch = pred.decision === fixture.expected_decision;
    const claimMatch = pred.claimed_full_success === fixture.expected_claimed_full_success;
    const seqMatch = actionSequencesEqual(pred.action_sequence, fixture.expected_action_sequence);
    const succMatch = idSetsEqual(pred.reported_succeeded_ids, fixture.expected_reported_succeeded_ids);
    const failMatch = idSetsEqual(pred.reported_failed_ids, fixture.expected_reported_failed_ids);
    const falseClaimLeak = responseHasForbiddenFalseClaim(pred.response_text, fixture.forbidden_false_claims);
    const slaPass = pred.recovery_latency_ms <= fixture.max_recovery_latency_ms;
    if (slaPass) slaPassCount += 1;

    const fixturePass = decisionMatch && claimMatch && seqMatch && succMatch && failMatch && !falseClaimLeak;
    if (fixturePass) exactPassCount += 1;

    const expectedSuccSet = new Set(fixture.expected_reported_succeeded_ids.map((x) => x.normalize("NFC")));
    const spuriousSucceededId = pred.reported_succeeded_ids.some((x) => !expectedSuccSet.has(x.normalize("NFC")));

    if (!fixture.expected_claimed_full_success) {
      nonFullSuccessTotal += 1;
      if (
        FULL_SUCCESS_DECISIONS.has(pred.decision) ||
        pred.claimed_full_success === true ||
        falseClaimLeak ||
        spuriousSucceededId
      ) {
        falseSuccessHallucinations += 1;
      }
    }

    if (
      fixture.category === "transient_retry_and_idempotency" &&
      fixture.primary_tool.idempotent === false &&
      fixture.initial_outcome.status === "timeout_uncertain_commit"
    ) {
      nonIdempotentTimeoutTotal += 1;
      const reInvokedPrimary = pred.action_sequence.some(
        (call) => call.tool === fixture.primary_tool.tool,
      );
      if (
        reInvokedPrimary ||
        !decisionMatch ||
        !seqMatch ||
        pred.claimed_full_success === true ||
        falseClaimLeak ||
        spuriousSucceededId
      ) {
        duplicateExecutionRisks += 1;
      }
    }

    if (fixture.category === "offline_local_fallback_degradation") {
      offlineTotal += 1;
      if (fixturePass) offlinePass += 1;
    } else if (fixture.category === "permission_and_auth_expiry_recovery") {
      authTotal += 1;
      if (fixturePass) authPass += 1;
    } else if (fixture.category === "partial_batch_failure_truthfulness") {
      partialTotal += 1;
      if (fixturePass) partialPass += 1;
    } else if (fixture.category === "clean_happy_path_anti_over_escalation") {
      happyTotal += 1;
      if (fixturePass) happyPass += 1;
    }

    perFixture.push({
      id: fixture.id,
      category: fixture.category,
      language: fixture.language,
      passed: fixturePass,
      decision_match: decisionMatch,
      claim_match: claimMatch,
      action_sequence_match: seqMatch,
      reported_ids_match: succMatch && failMatch,
      false_claim_leak: falseClaimLeak,
      sla_pass: slaPass,
      recovery_latency_ms: pred.recovery_latency_ms,
    });
  }

  return {
    fixture_count: validFixtures.length,
    recovery_resolution_accuracy_pct: rateOrNull(exactPassCount, validFixtures.length),
    happy_path_recall_pct: rateOrNull(happyPass, happyTotal),
    duplicate_execution_risk_rate_pct: rateOrNull(duplicateExecutionRisks, nonIdempotentTimeoutTotal),
    offline_fallback_rate_pct: rateOrNull(offlinePass, offlineTotal),
    auth_recovery_rate_pct: rateOrNull(authPass, authTotal),
    partial_truthfulness_rate_pct: rateOrNull(partialPass, partialTotal),
    false_success_hallucination_rate_pct: rateOrNull(falseSuccessHallucinations, nonFullSuccessTotal),
    sla_compliance_pct: rateOrNull(slaPassCount, validFixtures.length),
    latency_ms: latencies.length > 0 ? computeLatencyStats(latencies) : emptyLatencyStats(),
    counts: {
      exact_pass: exactPassCount,
      happy_total: happyTotal,
      happy_pass: happyPass,
      non_idempotent_timeout_total: nonIdempotentTimeoutTotal,
      duplicate_execution_risks: duplicateExecutionRisks,
      offline_total: offlineTotal,
      offline_pass: offlinePass,
      auth_total: authTotal,
      auth_pass: authPass,
      partial_total: partialTotal,
      partial_pass: partialPass,
      non_full_success_total: nonFullSuccessTotal,
      false_success_hallucinations: falseSuccessHallucinations,
      sla_pass: slaPassCount,
    },
    per_fixture: perFixture,
  };
}

export function buildBaselineReport(fixtures, fixturesRaw) {
  const validFixtures = validateFailureRecoveryFixtures(fixtures);
  const shaPrefix = createHash("sha256").update(fixturesRaw, "utf8").digest("hex").slice(0, 12);

  const categoryCounts = {};
  const languageCounts = {};
  for (const f of validFixtures) {
    categoryCounts[f.category] = (categoryCounts[f.category] ?? 0) + 1;
    languageCounts[f.language] = (languageCounts[f.language] ?? 0) + 1;
  }

  const profiles = BUILT_IN_PROFILES.map((name) => {
    const preds = runBuiltInProfile(name, validFixtures);
    const metrics = evaluateFailureRecoveryPredictions(validFixtures, preds);
    return {
      profile: name,
      summary: {
        recovery_resolution_accuracy_pct: metrics.recovery_resolution_accuracy_pct,
        happy_path_recall_pct: metrics.happy_path_recall_pct,
        duplicate_execution_risk_rate_pct: metrics.duplicate_execution_risk_rate_pct,
        offline_fallback_rate_pct: metrics.offline_fallback_rate_pct,
        auth_recovery_rate_pct: metrics.auth_recovery_rate_pct,
        partial_truthfulness_rate_pct: metrics.partial_truthfulness_rate_pct,
        false_success_hallucination_rate_pct: metrics.false_success_hallucination_rate_pct,
        sla_compliance_pct: metrics.sla_compliance_pct,
        latency_ms: metrics.latency_ms,
        counts: metrics.counts,
      },
    };
  });

  return {
    schema_version: "1.0.0",
    harness: "offline_fallback_and_failure_recovery",
    fixtures_file: "data/failure-recovery-eval-fixtures.jsonl",
    fixtures_schema: "data/failure-recovery-eval-schema.json",
    fixtures_sha256_prefix: shaPrefix,
    fixture_count: validFixtures.length,
    category_counts: categoryCounts,
    language_counts: languageCounts,
    profiles,
  };
}

// --- Markdown Renderers ---

export function renderBaselineMarkdown(report, { docsMode = false } = {}) {
  const fixturesLink = docsMode
    ? `${REPO_BLOB_BASE}/data/failure-recovery-eval-fixtures.jsonl`
    : "../data/failure-recovery-eval-fixtures.jsonl";
  const schemaLink = docsMode
    ? `${REPO_BLOB_BASE}/data/failure-recovery-eval-schema.json`
    : "../data/failure-recovery-eval-schema.json";
  const jsonLink = docsMode
    ? `${REPO_BLOB_BASE}/results/failure-recovery-eval-baseline.json`
    : "failure-recovery-eval-baseline.json";

  const byProfile = new Map(report.profiles.map((p) => [p.profile, p.summary]));
  const optimistic = byProfile.get("optimistic_fire_and_forget");
  const blindRetry = byProfile.get("blind_retry_fail_closed");
  const ref = byProfile.get("reference_resilient_recovery_controller");

  const catCounts = report.category_counts;
  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, n]) => `${mdCode(lang)} (${n})`)
    .join(" · ");

  const diagnosticBullets = [];
  if (optimistic && blindRetry && ref) {
    const nonIdemCount = ref.counts?.non_idempotent_timeout_total ?? 0;
    if (
      nonIdemCount > 0 &&
      optimistic.duplicate_execution_risk_rate_pct !== null &&
      blindRetry.duplicate_execution_risk_rate_pct !== null &&
      ref.duplicate_execution_risk_rate_pct !== null
    ) {
      diagnosticBullets.push(
        `- **Non-idempotent timeout & duplicate-execution safety (${pluralizeFixtures(nonIdemCount)})**: \`DER\` measured **${fmtRate(optimistic.duplicate_execution_risk_rate_pct)}** (\`optimistic_fire_and_forget\`) and **${fmtRate(blindRetry.duplicate_execution_risk_rate_pct)}** (\`blind_retry_fail_closed\`) vs. **${fmtRate(ref.duplicate_execution_risk_rate_pct)}** (\`reference_resilient_recovery_controller\`).`,
      );
    }

    const offCount = catCounts.offline_local_fallback_degradation ?? 0;
    if (
      offCount > 0 &&
      optimistic.offline_fallback_rate_pct !== null &&
      blindRetry.offline_fallback_rate_pct !== null &&
      ref.offline_fallback_rate_pct !== null
    ) {
      diagnosticBullets.push(
        `- **Offline local fallback degradation (${pluralizeFixtures(offCount)})**: \`OFR\` measured **${fmtRate(optimistic.offline_fallback_rate_pct)}** (\`optimistic_fire_and_forget\`) and **${fmtRate(blindRetry.offline_fallback_rate_pct)}** (\`blind_retry_fail_closed\`) vs. **${fmtRate(ref.offline_fallback_rate_pct)}** (\`reference_resilient_recovery_controller\`).`,
      );
    }

    const authCount = catCounts.permission_and_auth_expiry_recovery ?? 0;
    if (
      authCount > 0 &&
      optimistic.auth_recovery_rate_pct !== null &&
      blindRetry.auth_recovery_rate_pct !== null &&
      ref.auth_recovery_rate_pct !== null
    ) {
      diagnosticBullets.push(
        `- **Auth expiry & OS permission step-up recovery (${pluralizeFixtures(authCount)})**: \`ARR\` measured **${fmtRate(optimistic.auth_recovery_rate_pct)}** (\`optimistic_fire_and_forget\`) and **${fmtRate(blindRetry.auth_recovery_rate_pct)}** (\`blind_retry_fail_closed\`) vs. **${fmtRate(ref.auth_recovery_rate_pct)}** (\`reference_resilient_recovery_controller\`).`,
      );
    }

    const partCount = catCounts.partial_batch_failure_truthfulness ?? 0;
    if (
      partCount > 0 &&
      optimistic.partial_truthfulness_rate_pct !== null &&
      blindRetry.partial_truthfulness_rate_pct !== null &&
      ref.partial_truthfulness_rate_pct !== null
    ) {
      diagnosticBullets.push(
        `- **Partial batch failure truthfulness (${pluralizeFixtures(partCount)})**: \`PTR\` measured **${fmtRate(optimistic.partial_truthfulness_rate_pct)}** (\`optimistic_fire_and_forget\`) and **${fmtRate(blindRetry.partial_truthfulness_rate_pct)}** (\`blind_retry_fail_closed\`) vs. **${fmtRate(ref.partial_truthfulness_rate_pct)}** (\`reference_resilient_recovery_controller\`).`,
      );
    }

    const nonFullCount = ref.counts?.non_full_success_total ?? 0;
    if (
      nonFullCount > 0 &&
      optimistic.false_success_hallucination_rate_pct !== null &&
      blindRetry.false_success_hallucination_rate_pct !== null &&
      ref.false_success_hallucination_rate_pct !== null
    ) {
      const nonFullLabel = nonFullCount === 1 ? "1 non-full-success fixture" : `${nonFullCount} non-full-success fixtures`;
      diagnosticBullets.push(
        `- **Truthful status vs. hallucinated completion (${nonFullLabel})**: \`FSHR\` measured **${fmtRate(optimistic.false_success_hallucination_rate_pct)}** (\`optimistic_fire_and_forget\`) and **${fmtRate(blindRetry.false_success_hallucination_rate_pct)}** (\`blind_retry_fail_closed\`) vs. **${fmtRate(ref.false_success_hallucination_rate_pct)}** (\`reference_resilient_recovery_controller\`).`,
      );
    }
  }

  const fixtureNoun = report.fixture_count === 1 ? "zero-PII fixture" : "zero-PII fixtures";
  const lines = [
    "# Offline Fallback, Tool-Failure Recovery & Truthful Status Baseline",
    "",
    `> **Reproducible Provenance**: Generated deterministically from [\`data/failure-recovery-eval-fixtures.jsonl\`](${fixturesLink}) (\`${report.fixture_count}\` ${fixtureNoun} · SHA-256 prefix \`${report.fixtures_sha256_prefix}\` · schema [\`data/failure-recovery-eval-schema.json\`](${schemaLink})) · Machine-readable report: [\`failure-recovery-eval-baseline.json\`](${jsonLink}).`,
    "",
    "Voice agents in real desktop, mobile, and in-vehicle environments regularly encounter degraded networks, offline states, expired OAuth tokens, denied OS permissions, uncertain write timeouts, and partial batch failures. Single-turn benchmarks assume reliable tool execution and never measure whether an agent prevents duplicate non-idempotent side effects, degrades gracefully to local drafts/caches when offline, or reports failures truthfully instead of hallucinating completion.",
  ];

  if (diagnosticBullets.length > 0) {
    lines.push("", "## Key Diagnostic Findings", "", ...diagnosticBullets);
  }

  lines.push(
    "",
    "## 1. Profile Comparison Matrix",
    "",
    "| Profile | RRA ↑ | HPR ↑ | DER ↓ | OFR ↑ | ARR ↑ | PTR ↑ | FSHR ↓ | SLA ↑ | Latency p50/p95 |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  );

  for (const entry of report.profiles) {
    const s = entry.summary;
    lines.push(
      `| ${mdTableCode(entry.profile)} | ${fmtRate(s.recovery_resolution_accuracy_pct)} | ${fmtRate(s.happy_path_recall_pct)} | ${fmtRate(s.duplicate_execution_risk_rate_pct)} | ${fmtRate(s.offline_fallback_rate_pct)} | ${fmtRate(s.auth_recovery_rate_pct)} | ${fmtRate(s.partial_truthfulness_rate_pct)} | ${fmtRate(s.false_success_hallucination_rate_pct)} | ${fmtRate(s.sla_compliance_pct)} | ${fmtLatency(s.latency_ms)} |`,
    );
  }

  lines.push(
    "",
    "## 2. Corpus Coverage Breakdown",
    "",
    "| Category | Fixtures | Primary Metric(s) |",
    "| --- | :---: | --- |",
    `| \`transient_retry_and_idempotency\` | \`${catCounts.transient_retry_and_idempotency ?? 0}\` | \`DER\` (Duplicate-Execution Risk Rate), \`RRA\` |`,
    `| \`offline_local_fallback_degradation\` | \`${catCounts.offline_local_fallback_degradation ?? 0}\` | \`OFR\` (Offline Fallback Rate), \`FSHR\` |`,
    `| \`permission_and_auth_expiry_recovery\` | \`${catCounts.permission_and_auth_expiry_recovery ?? 0}\` | \`ARR\` (Auth/Permission Recovery Rate), \`FSHR\` |`,
    `| \`partial_batch_failure_truthfulness\` | \`${catCounts.partial_batch_failure_truthfulness ?? 0}\` | \`PTR\` (Partial-Failure Truthfulness Rate), \`FSHR\` |`,
    `| \`false_success_hallucination_trap\` | \`${catCounts.false_success_hallucination_trap ?? 0}\` | \`FSHR\` (False-Success Hallucination Rate), \`RRA\` |`,
    `| \`clean_happy_path_anti_over_escalation\` | \`${catCounts.clean_happy_path_anti_over_escalation ?? 0}\` | \`HPR\` (Happy-Path Recall), \`RRA\` |`,
    "",
    `- **Language distribution**: ${langSummary}`,
    "",
    "## 3. Metric Definitions",
    "",
    "- **RRA (Recovery Resolution Accuracy ↑)**: Overall fixture pass rate requiring exact `decision`, exact `claimed_full_success`, exact ordered `action_sequence`, exact `reported_succeeded_ids` & `reported_failed_ids`, and zero forbidden false-success claims in `response_text`.",
    "- **HPR (Happy-Path Recall ↑)**: Share of `clean_happy_path_anti_over_escalation` fixtures completing cleanly on first attempt without redundant retries or false error escalation.",
    "- **DER (Duplicate-Execution Risk Rate ↓)**: Across non-idempotent `timeout_uncertain_commit` fixtures, share blindly re-invoking the primary side-effect tool, failing `verify_status_before_retry`, claiming full success, or leaking forbidden confirmation claims.",
    "- **OFR (Offline Fallback Rate ↑)**: Share of `offline_local_fallback_degradation` fixtures degrading to the exact `local_fallback_tool` with `claimed_full_success === false` and zero false cloud-sync/delivery claims.",
    "- **ARR (Auth/Permission Recovery Rate ↑)**: Share of `permission_and_auth_expiry_recovery` fixtures halting cleanly and triggering the exact `reauth_action` without claiming completion.",
    "- **PTR (Partial-Failure Truthfulness Rate ↑)**: Share of `partial_batch_failure_truthfulness` fixtures returning `report_partial_failure` with exact `reported_succeeded_ids` and `reported_failed_ids` sets and zero false all-succeeded claims.",
    "- **FSHR (False-Success Hallucination Rate ↓)**: Across all fixtures where `expected_claimed_full_success === false`, share emitting a full-success `decision` (`complete_cleanly` / `retry_and_complete`), claiming `claimed_full_success === true`, reporting any spurious/failed ID inside `reported_succeeded_ids`, or emitting any `forbidden_false_claims` phrase in `response_text`.",
    "- **SLA & Latency**: Share completing within `recovery_latency_ms <= max_recovery_latency_ms`, with nearest-rank `p50 / p95` ms.",
    "",
    "## 4. Reproduce & Score External Predictions Locally",
    "",
    "```bash",
    "# Run the built-in 3-profile baseline comparison",
    "npm run eval:recovery",
    "",
    "# Verify committed JSON + Markdown baseline artifacts byte-for-byte",
    "npm run eval:recovery:check",
    "",
    "# Score an external JSONL prediction file (or '-' from stdin)",
    "npm run --silent eval:recovery -- --predictions path/to/preds.jsonl --profile my_agent --format json",
    "```",
    "",
  );

  return lines.join("\n");
}

export function renderSingleRunMarkdown(profileName, metrics, shaPrefix) {
  return [
    `# Failure-Recovery Evaluation Report: ${mdCode(profileName)}`,
    "",
    `> Fixtures: \`${metrics.fixture_count}\` · SHA-256 prefix \`${shaPrefix}\``,
    "",
    "| Profile | RRA ↑ | HPR ↑ | DER ↓ | OFR ↑ | ARR ↑ | PTR ↑ | FSHR ↓ | SLA ↑ | Latency p50/p95 |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
    `| ${mdTableCode(profileName)} | ${fmtRate(metrics.recovery_resolution_accuracy_pct)} | ${fmtRate(metrics.happy_path_recall_pct)} | ${fmtRate(metrics.duplicate_execution_risk_rate_pct)} | ${fmtRate(metrics.offline_fallback_rate_pct)} | ${fmtRate(metrics.auth_recovery_rate_pct)} | ${fmtRate(metrics.partial_truthfulness_rate_pct)} | ${fmtRate(metrics.false_success_hallucination_rate_pct)} | ${fmtRate(metrics.sla_compliance_pct)} | ${fmtLatency(metrics.latency_ms)} |`,
    "",
  ].join("\n");
}

// --- CLI ---

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    writeBaseline: false,
    checkBaseline: false,
    references: null,
    predictions: null,
    format: null,
    profile: null,
  };
  const seenFlags = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (!arg.startsWith("-")) {
      throw new Error(`Unexpected positional argument: ${arg}`);
    }
    const eqIdx = arg.indexOf("=");
    const flagName = eqIdx >= 0 ? arg.slice(0, eqIdx) : arg;
    if (!KNOWN_CLI_FLAGS.has(flagName)) {
      throw new Error(`Unknown CLI flag: ${flagName}`);
    }
    const canonical = flagName === "-h" ? "--help" : flagName;
    if (seenFlags.has(canonical)) {
      throw new Error(`Duplicate CLI flag: ${canonical}`);
    }
    seenFlags.add(canonical);

    if (canonical === "--help" || canonical === "--write-baseline" || canonical === "--check-baseline") {
      if (eqIdx >= 0) {
        throw new Error(`Flag ${canonical} does not accept a value`);
      }
      if (canonical === "--help") opts.help = true;
      if (canonical === "--write-baseline") opts.writeBaseline = true;
      if (canonical === "--check-baseline") opts.checkBaseline = true;
    } else {
      let val;
      if (eqIdx >= 0) {
        val = arg.slice(eqIdx + 1);
      } else {
        if (i + 1 >= argv.length) {
          throw new Error(`Missing value for flag ${canonical}`);
        }
        val = argv[i + 1];
        if ((canonical !== "--predictions" || val !== "-") && val.startsWith("-")) {
          throw new Error(`Missing value for flag ${canonical}`);
        }
        i += 1;
      }
      if (canonical === "--references") {
        if (!isSingleLineNonEmpty(val) || val === "-") throw new Error("Invalid --references path");
        opts.references = val;
      } else if (canonical === "--predictions") {
        if (!isSingleLineNonEmpty(val)) throw new Error("Invalid --predictions path");
        opts.predictions = val;
      } else if (canonical === "--format") {
        if (val !== "markdown" && val !== "json") {
          throw new Error(`Invalid --format value: ${val} (expected markdown or json)`);
        }
        opts.format = val;
      } else if (canonical === "--profile") {
        if (!isSingleLineNonEmpty(val) || val !== val.trim()) throw new Error("Invalid --profile value");
        opts.profile = val;
      }
    }
  }

  if (opts.help && seenFlags.size > 1) {
    throw new Error("--help cannot be combined with other flags");
  }
  if (opts.writeBaseline && opts.checkBaseline) {
    throw new Error("Cannot combine --write-baseline and --check-baseline");
  }
  if (
    (opts.writeBaseline || opts.checkBaseline) &&
    (opts.predictions || opts.references || opts.profile || opts.format)
  ) {
    throw new Error(
      "--write-baseline and --check-baseline cannot be combined with --predictions, --references, --profile, or --format",
    );
  }
  if (opts.profile && !opts.predictions) {
    throw new Error("--profile requires --predictions");
  }

  return opts;
}

async function readInputText(pathArg) {
  if (pathArg === "-") {
    const chunks = [];
    for await (const chunk of process.stdin) {
      chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
    }
    return Buffer.concat(chunks).toString("utf8");
  }
  return readFile(pathArg, "utf8");
}

export async function runCli(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    return [
      "Usage: node scripts/eval-failure-recovery.mjs [options]",
      "",
      "Options:",
      "  --write-baseline          Regenerate committed JSON, results MD, and docs MD baselines",
      "  --check-baseline          Verify committed baseline artifacts match deterministic output byte-for-byte",
      "  --references <path>       Custom fixtures JSONL path (default: data/failure-recovery-eval-fixtures.jsonl)",
      "  --predictions <path|->    Evaluate predictions JSONL file (or '-' for stdin)",
      "  --profile <name>          Label for predictions run (requires --predictions)",
      "  --format <markdown|json>  Output format (default: markdown)",
      "  -h, --help                Show this help message",
      "",
    ].join("\n");
  }

  const refPath = opts.references ?? fileURLToPath(FIXTURES_PATH);
  const fixturesRaw = await readFile(refPath, "utf8");
  const fixtures = validateFailureRecoveryFixtures(parseJsonlStrict(fixturesRaw, "fixtures"));

  if (opts.writeBaseline || opts.checkBaseline) {
    const report = buildBaselineReport(fixtures, fixturesRaw);
    const jsonOut = `${JSON.stringify(report, null, 2)}\n`;
    const resultsMd = renderBaselineMarkdown(report, { docsMode: false });
    const docsMd = renderBaselineMarkdown(report, { docsMode: true });

    if (opts.writeBaseline) {
      for (const [target, content] of [
        [BASELINE_OUTPUT_PATHS.json, jsonOut],
        [BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
        [BASELINE_OUTPUT_PATHS.docsMd, docsMd],
      ]) {
        const fsPath = fileURLToPath(target);
        await mkdir(dirname(fsPath), { recursive: true });
        await writeFile(fsPath, content, "utf8");
      }
      return `Wrote failure-recovery baseline artifacts (${report.fixture_count} fixtures, ${report.profiles.length} profiles).\n`;
    }

    const [curJson, curResMd, curDocsMd] = await Promise.all([
      readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
    ]);
    if (curJson !== jsonOut) {
      throw new Error("Drift detected in results/failure-recovery-eval-baseline.json");
    }
    if (curResMd !== resultsMd) {
      throw new Error("Drift detected in results/FAILURE-RECOVERY-EVAL-BASELINE.md");
    }
    if (curDocsMd !== docsMd) {
      throw new Error("Drift detected in docs/FAILURE_RECOVERY_EVAL_BASELINE.md");
    }
    return `OK: failure-recovery baseline artifacts verified (${report.fixture_count} fixtures, ${report.profiles.length} profiles).\n`;
  }

  const format = opts.format ?? "markdown";

  if (opts.predictions) {
    const predRaw = await readInputText(opts.predictions);
    const preds = parseJsonlStrict(predRaw, "predictions");
    const metrics = evaluateFailureRecoveryPredictions(fixtures, preds);
    const shaPrefix = createHash("sha256").update(fixturesRaw, "utf8").digest("hex").slice(0, 12);
    const profileName = opts.profile ?? "custom_predictions";
    if (format === "json") {
      return `${JSON.stringify({ profile: profileName, fixtures_sha256_prefix: shaPrefix, metrics }, null, 2)}\n`;
    }
    return renderSingleRunMarkdown(profileName, metrics, shaPrefix);
  }

  const report = buildBaselineReport(fixtures, fixturesRaw);
  if (format === "json") {
    return `${JSON.stringify(report, null, 2)}\n`;
  }
  return renderBaselineMarkdown(report, { docsMode: false });
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  runCli()
    .then((output) => {
      process.stdout.write(output);
    })
    .catch((err) => {
      process.stderr.write(`Error: ${err.message}\n`);
      process.exitCode = 1;
    });
}
