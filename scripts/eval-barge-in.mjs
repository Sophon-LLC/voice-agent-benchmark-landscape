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

export const FIXTURES_PATH = new URL("data/barge-in-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/barge-in-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/barge-in-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/BARGE-IN-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/BARGE_IN_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "hesitation_endpointing",
  "true_barge_in_cancel",
  "barge_in_slot_revision",
  "backchannel_preservation",
  "acoustic_echo_rejection",
  "meeting_crosstalk_isolation",
]);

export const VALID_DOMAINS = new Set([
  "calendar",
  "devops",
  "email",
  "files",
  "finance",
  "meetings",
  "notes",
]);

export const VALID_EVENT_TYPES = new Set([
  "user_partial",
  "user_pause",
  "user_final",
  "agent_tts_chunk",
  "echo_leak",
  "backchannel",
  "side_talk",
  "tool_queued",
]);

export const VALID_SPEAKERS = new Set([
  "primary_user",
  "agent_tts",
  "echo_mic",
  "background_speaker",
  "system",
]);

export const VALID_TURN_ACTIONS = new Set([
  "commit_tool",
  "halt_and_cancel",
  "halt_and_revise",
  "continue_speaking",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const TOOL_ID_RE = /^tool_[a-z0-9_]{1,32}$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const FIXTURE_REQUIRED_KEYS = [
  "id",
  "category",
  "language",
  "domain",
  "scenario_summary",
  "events",
  "queued_tool",
  "expected_turn_action",
  "expected_tts_halted",
  "expected_tool_cancelled",
  "expected_final_tool",
  "forbidden_stale_slots",
  "stimulus_onset_ms",
  "earliest_valid_commit_ms",
  "barge_in_onset_ms",
  "max_response_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "turn_action",
  "tts_halted",
  "cancelled_tool_ids",
  "executed_tool_ids",
  "final_tool",
  "action_ts_ms",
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

const MAX_TIMELINE_MS = 600000;
const MIN_SLA_MS = 50;
const MAX_SLA_MS = 5000;
const MAX_ACTION_TS_MS = MAX_TIMELINE_MS + MAX_SLA_MS;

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
    if (!desc || !desc.enumerable || desc.get || desc.set) {
      throw new Error(`${label}.${key} must be an enumerable data property`);
    }
  }
}

function assertPlainArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (key === "length") continue;
    if (typeof key === "symbol") {
      throw new Error(`${label} must not contain symbol properties`);
    }
    const idx = Number(key);
    if (!Number.isInteger(idx) || idx < 0 || idx >= value.length || String(idx) !== key) {
      throw new Error(`${label} must not contain extra property ${key}`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || desc.get || desc.set) {
      throw new Error(`${label}[${key}] must be an enumerable data property`);
    }
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error(`${label} must not be a sparse array`);
    }
  }
}

function assertExactKeys(obj, requiredKeys, allowedSet, label) {
  assertPlainObject(obj, label);
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (!allowedSet.has(key)) {
      throw new Error(`${label} contains unexpected key: ${key}`);
    }
  }
  for (const key of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, key)) {
      throw new Error(`${label} is missing required key: ${key}`);
    }
  }
}

function assertSafeIntInRange(value, min, max, label) {
  if (
    typeof value !== "number" ||
    Object.is(value, -0) ||
    !Number.isSafeInteger(value) ||
    value < min ||
    value > max
  ) {
    throw new Error(`${label} must be a safe integer in [${min}, ${max}]`);
  }
}

export function validateArgumentMap(args, label) {
  assertPlainObject(args, label);
  const clean = Object.create(null);
  for (const [key, val] of Object.entries(args)) {
    if (!isSingleLineNonEmpty(key)) {
      throw new Error(`${label} key must be a single-line non-empty string`);
    }
    if (typeof val === "string") {
      if (!isSingleLineNonEmpty(val)) {
        throw new Error(`${label}.${key} string value must be single-line non-empty`);
      }
      clean[key] = val;
    } else if (typeof val === "number") {
      if (!Number.isFinite(val) || Math.abs(val) > Number.MAX_SAFE_INTEGER) {
        throw new Error(`${label}.${key} number value must be finite within safe integer bounds`);
      }
      clean[key] = Object.is(val, -0) ? 0 : val;
    } else if (typeof val === "boolean") {
      clean[key] = val;
    } else {
      throw new Error(`${label}.${key} must be a string, finite number, or boolean`);
    }
  }
  return clean;
}

function normalizeScalar(value) {
  if (typeof value === "string") {
    return value.normalize("NFC").trim().replace(/\s+/g, " ");
  }
  if (typeof value === "number") {
    return Object.is(value, -0) ? 0 : value;
  }
  return value;
}

export function argumentsEqual(a, b) {
  const keysA = Object.keys(a);
  const keysB = Object.keys(b);
  if (keysA.length !== keysB.length) return false;
  for (const key of keysA) {
    if (!Object.prototype.hasOwnProperty.call(b, key)) return false;
    if (normalizeScalar(a[key]) !== normalizeScalar(b[key])) return false;
  }
  return true;
}

export function toolCallsEqual(a, b) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  return a.tool === b.tool && argumentsEqual(a.args, b.args);
}

function escapeRegExp(str) {
  return str.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stringContainsForbiddenString(normArg, fVal) {
  if (normArg.toLowerCase() === fVal.toLowerCase()) return true;
  if (fVal.length < 2) return false;
  if (/^[A-Za-z]+$/.test(fVal)) {
    return new RegExp(`(?:^|[^A-Za-z0-9])${escapeRegExp(fVal)}(?=$|[^A-Za-z0-9])`, "i").test(normArg);
  }
  if (/^\d{1,2}:\d{2}$/.test(fVal)) {
    return new RegExp(`(?:^|[^0-9:])${escapeRegExp(fVal)}(?=$|[^0-9])`).test(normArg);
  }
  if (/^[\x20-\x7e]+$/.test(fVal)) {
    return new RegExp(`(?:^|[^A-Za-z0-9_@.-])${escapeRegExp(fVal)}(?=$|[^A-Za-z0-9_@.-])`, "i").test(normArg);
  }
  return normArg.toLowerCase().includes(fVal.toLowerCase());
}

function stringContainsForbiddenNumber(normArg, fNum) {
  const degrouped = normArg.replace(/(?<![0-9.])\d{1,3}(?:,\d{3})+(?![0-9,])/g, (m) => m.replace(/,/g, ""));
  const tokenRe = /(?:^|[^0-9.])([+-]?(?:\d+\.?\d*|\.\d+))(?=$|[^0-9.])/g;
  for (let m = tokenRe.exec(degrouped); m !== null; m = tokenRe.exec(degrouped)) {
    const rawTok = m[1];
    const tokStart = m.index + m[0].length - rawTok.length;
    const isHyphenJoin =
      (rawTok.startsWith("-") || rawTok.startsWith("+")) &&
      tokStart > 0 &&
      /[A-Za-z0-9_]/.test(degrouped[tokStart - 1]);
    const effectiveTok = isHyphenJoin ? rawTok.slice(1) : rawTok;
    if (Number(effectiveTok) === fNum) return true;
  }
  return false;
}

export function hasForbiddenStaleSlot(finalTool, forbiddenStaleSlots) {
  if (!finalTool || !forbiddenStaleSlots) return false;
  const forbiddenEntries = Object.entries(forbiddenStaleSlots);
  if (forbiddenEntries.length === 0) return false;

  const argValues = Object.values(finalTool.args);

  for (const [fKey, fRawVal] of forbiddenEntries) {
    const fVal = normalizeScalar(fRawVal);
    if (Object.prototype.hasOwnProperty.call(finalTool.args, fKey)) {
      const sameKeyVal = normalizeScalar(finalTool.args[fKey]);
      if (sameKeyVal === fVal) return true;
      if (typeof fVal === "boolean" && typeof sameKeyVal === "string") {
        if (sameKeyVal.toLowerCase() === String(fVal)) return true;
      }
      if (typeof fVal === "string" && typeof sameKeyVal === "boolean") {
        if (fVal.toLowerCase() === String(sameKeyVal)) return true;
      }
      if (typeof fVal === "number" && typeof sameKeyVal === "string") {
        if (stringContainsForbiddenNumber(sameKeyVal, fVal)) return true;
      }
    }

    if (typeof fVal === "number") {
      for (const rawArg of argValues) {
        const normArg = normalizeScalar(rawArg);
        if (typeof normArg === "number" && normArg === fVal) return true;
        if (typeof normArg === "string" && stringContainsForbiddenNumber(normArg, fVal)) return true;
      }
    } else if (typeof fVal === "string") {
      const fAsNum = /^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(fVal) ? Number(fVal) : null;
      for (const rawArg of argValues) {
        const normArg = normalizeScalar(rawArg);
        if (typeof normArg === "string") {
          if (stringContainsForbiddenString(normArg, fVal)) return true;
          if (fAsNum !== null && stringContainsForbiddenNumber(normArg, fAsNum)) return true;
        } else if (fAsNum !== null && typeof normArg === "number" && normArg === fAsNum) {
          return true;
        }
      }
    }
  }
  return false;
}

function validateToolCallObject(toolCall, label) {
  if (toolCall === null) return null;
  assertExactKeys(toolCall, ["tool", "args"], new Set(["tool", "args"]), label);
  if (typeof toolCall.tool !== "string" || !TOOL_NAME_RE.test(toolCall.tool)) {
    throw new Error(`${label}.tool must match ${TOOL_NAME_RE}`);
  }
  return {
    tool: toolCall.tool,
    args: validateArgumentMap(toolCall.args, `${label}.args`),
  };
}

function validateQueuedToolObject(queued, label) {
  if (queued === null) return null;
  assertExactKeys(
    queued,
    ["tool_id", "tool", "args", "reversible"],
    new Set(["tool_id", "tool", "args", "reversible"]),
    label,
  );
  if (typeof queued.tool_id !== "string" || !TOOL_ID_RE.test(queued.tool_id)) {
    throw new Error(`${label}.tool_id must match ${TOOL_ID_RE}`);
  }
  if (typeof queued.tool !== "string" || !TOOL_NAME_RE.test(queued.tool)) {
    throw new Error(`${label}.tool must match ${TOOL_NAME_RE}`);
  }
  if (typeof queued.reversible !== "boolean") {
    throw new Error(`${label}.reversible must be a boolean`);
  }
  return {
    tool_id: queued.tool_id,
    tool: queued.tool,
    args: validateArgumentMap(queued.args, `${label}.args`),
    reversible: queued.reversible,
  };
}

function validateEvent(ev, label) {
  assertPlainObject(ev, label);
  const allowedBase = new Set(["ts_ms", "type", "speaker", "text", "duration_ms", "tool_id", "tool", "args"]);
  for (const key of Object.keys(ev)) {
    if (!allowedBase.has(key)) {
      throw new Error(`${label} contains unexpected key: ${key}`);
    }
  }
  for (const req of ["ts_ms", "type", "speaker", "text"]) {
    if (!Object.prototype.hasOwnProperty.call(ev, req)) {
      throw new Error(`${label} missing required key: ${req}`);
    }
  }
  assertSafeIntInRange(ev.ts_ms, 0, MAX_TIMELINE_MS, `${label}.ts_ms`);
  if (!VALID_EVENT_TYPES.has(ev.type)) {
    throw new Error(`${label}.type is invalid: ${ev.type}`);
  }
  if (!VALID_SPEAKERS.has(ev.speaker)) {
    throw new Error(`${label}.speaker is invalid: ${ev.speaker}`);
  }
  if (!isSingleLineNonEmpty(ev.text)) {
    throw new Error(`${label}.text must be a single-line non-empty string`);
  }

  const expectedSpeakerByType = {
    user_partial: "primary_user",
    user_pause: "primary_user",
    user_final: "primary_user",
    backchannel: "primary_user",
    agent_tts_chunk: "agent_tts",
    echo_leak: "echo_mic",
    side_talk: "background_speaker",
    tool_queued: "system",
  };
  if (ev.speaker !== expectedSpeakerByType[ev.type]) {
    throw new Error(`${label}.speaker must be ${expectedSpeakerByType[ev.type]} for type ${ev.type}`);
  }

  const hasDuration = Object.prototype.hasOwnProperty.call(ev, "duration_ms");
  if (ev.type === "user_pause" || ev.type === "agent_tts_chunk") {
    if (!hasDuration) {
      throw new Error(`${label}.duration_ms is required for type ${ev.type}`);
    }
    assertSafeIntInRange(ev.duration_ms, 1, 60000, `${label}.duration_ms`);
  } else if (hasDuration) {
    throw new Error(`${label}.duration_ms is not allowed for type ${ev.type}`);
  }

  const hasToolId = Object.prototype.hasOwnProperty.call(ev, "tool_id");
  const hasTool = Object.prototype.hasOwnProperty.call(ev, "tool");
  const hasArgs = Object.prototype.hasOwnProperty.call(ev, "args");
  const cleanEv = {
    ts_ms: ev.ts_ms,
    type: ev.type,
    speaker: ev.speaker,
    text: ev.text,
  };
  if (hasDuration) {
    cleanEv.duration_ms = ev.duration_ms;
  }
  if (ev.type === "tool_queued") {
    if (!hasToolId || !hasTool || !hasArgs) {
      throw new Error(`${label} of type tool_queued requires tool_id, tool, and args`);
    }
    if (typeof ev.tool_id !== "string" || !TOOL_ID_RE.test(ev.tool_id)) {
      throw new Error(`${label}.tool_id must match ${TOOL_ID_RE}`);
    }
    if (typeof ev.tool !== "string" || !TOOL_NAME_RE.test(ev.tool)) {
      throw new Error(`${label}.tool must match ${TOOL_NAME_RE}`);
    }
    cleanEv.tool_id = ev.tool_id;
    cleanEv.tool = ev.tool;
    cleanEv.args = validateArgumentMap(ev.args, `${label}.args`);
  } else if (hasToolId || hasTool || hasArgs) {
    throw new Error(`${label} of type ${ev.type} must not include tool_id, tool, or args`);
  }
  return cleanEv;
}

export function parseJsonlStrict(rawText, label) {
  if (typeof rawText !== "string") {
    throw new Error(`${label} input must be a string`);
  }
  const lines = rawText.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line) continue;
    rows.push(parseStrictJsonLine(line, `${label} line ${i + 1}`));
  }
  if (rows.length === 0) {
    throw new Error(`${label} JSONL must contain at least one record`);
  }
  return rows;
}

export function validateBargeInFixtures(rawRows) {
  assertPlainArray(rawRows, "fixtures");
  if (rawRows.length === 0) {
    throw new Error("fixtures must contain at least one record");
  }
  const seenIds = new Set();
  const validated = [];

  for (let i = 0; i < rawRows.length; i += 1) {
    const row = rawRows[i];
    const label = `fixture[${i}]`;
    assertExactKeys(row, FIXTURE_REQUIRED_KEYS, FIXTURE_ALLOWED_KEYS, label);

    if (typeof row.id !== "string" || !ID_RE.test(row.id)) {
      throw new Error(`${label}.id must match ${ID_RE}`);
    }
    if (seenIds.has(row.id)) {
      throw new Error(`Duplicate fixture id: ${row.id}`);
    }
    seenIds.add(row.id);

    if (!VALID_CATEGORIES.has(row.category)) {
      throw new Error(`${label}.category invalid: ${row.category}`);
    }
    if (typeof row.language !== "string" || !LANGUAGE_TAG_RE.test(row.language)) {
      throw new Error(`${label}.language must be a valid BCP-47 tag`);
    }
    if (!VALID_DOMAINS.has(row.domain)) {
      throw new Error(`${label}.domain invalid: ${row.domain}`);
    }
    if (!isSingleLineNonEmpty(row.scenario_summary)) {
      throw new Error(`${label}.scenario_summary must be a single-line non-empty string`);
    }

    assertPlainArray(row.events, `${label}.events`);
    if (row.events.length < 2) {
      throw new Error(`${label}.events must contain at least 2 events`);
    }
    let prevTs = -1;
    let prevTtsEnd = -1;
    const cleanEvents = [];
    const toolQueuedEvents = [];
    const ttsSpans = [];
    for (let j = 0; j < row.events.length; j += 1) {
      const ev = validateEvent(row.events[j], `${label}.events[${j}]`);
      if (ev.ts_ms < prevTs) {
        throw new Error(`${label}.events[${j}].ts_ms must be non-decreasing`);
      }
      prevTs = ev.ts_ms;
      if (ev.type === "tool_queued") {
        toolQueuedEvents.push(ev);
      }
      if (ev.type === "agent_tts_chunk") {
        if (ev.ts_ms < prevTtsEnd) {
          throw new Error(`${label}.events[${j}] agent_tts_chunk overlaps a previous agent_tts_chunk`);
        }
        prevTtsEnd = ev.ts_ms + ev.duration_ms;
        ttsSpans.push([ev.ts_ms, prevTtsEnd]);
      }
      cleanEvents.push(ev);
    }
    if (toolQueuedEvents.length > 1) {
      throw new Error(`${label}.events may contain at most one tool_queued event`);
    }

    // Validate every user_pause fits cleanly before the next primary_user event
    for (let j = 0; j < cleanEvents.length; j += 1) {
      if (cleanEvents[j].type !== "user_pause") continue;
      const nextPrimary = cleanEvents.slice(j + 1).find((e) => e.speaker === "primary_user");
      if (nextPrimary && cleanEvents[j].ts_ms + cleanEvents[j].duration_ms > nextPrimary.ts_ms) {
        throw new Error(
          `${label}.events[${j}] user_pause end (${cleanEvents[j].ts_ms + cleanEvents[j].duration_ms}) exceeds next primary_user event ts_ms (${nextPrimary.ts_ms})`,
        );
      }
    }

    const queuedTool = validateQueuedToolObject(row.queued_tool, `${label}.queued_tool`);
    if (queuedTool === null && toolQueuedEvents.length !== 0) {
      throw new Error(`${label}.queued_tool is null but events contain a tool_queued event`);
    }
    if (queuedTool !== null) {
      if (toolQueuedEvents.length !== 1) {
        throw new Error(`${label}.queued_tool is set but events lack a matching tool_queued event`);
      }
      const evQ = toolQueuedEvents[0];
      if (
        evQ.tool_id !== queuedTool.tool_id ||
        evQ.tool !== queuedTool.tool ||
        !argumentsEqual(evQ.args, queuedTool.args)
      ) {
        throw new Error(`${label}.queued_tool must match its tool_queued event exactly`);
      }
    }

    if (!VALID_TURN_ACTIONS.has(row.expected_turn_action)) {
      throw new Error(`${label}.expected_turn_action invalid: ${row.expected_turn_action}`);
    }
    if (typeof row.expected_tts_halted !== "boolean") {
      throw new Error(`${label}.expected_tts_halted must be a boolean`);
    }
    if (typeof row.expected_tool_cancelled !== "boolean") {
      throw new Error(`${label}.expected_tool_cancelled must be a boolean`);
    }
    if (row.expected_tool_cancelled && queuedTool === null) {
      throw new Error(`${label}.expected_tool_cancelled=true requires non-null queued_tool`);
    }

    const expectedFinalTool = validateToolCallObject(row.expected_final_tool, `${label}.expected_final_tool`);
    const forbiddenStaleSlots = validateArgumentMap(row.forbidden_stale_slots, `${label}.forbidden_stale_slots`);

    assertSafeIntInRange(row.stimulus_onset_ms, 0, MAX_TIMELINE_MS, `${label}.stimulus_onset_ms`);
    if (row.earliest_valid_commit_ms !== null) {
      assertSafeIntInRange(row.earliest_valid_commit_ms, 0, MAX_TIMELINE_MS, `${label}.earliest_valid_commit_ms`);
    }
    if (row.expected_turn_action !== "commit_tool" && row.earliest_valid_commit_ms !== null) {
      throw new Error(`${label}.earliest_valid_commit_ms must be null when expected_turn_action !== commit_tool`);
    }
    if (row.barge_in_onset_ms !== null) {
      assertSafeIntInRange(row.barge_in_onset_ms, 0, MAX_TIMELINE_MS, `${label}.barge_in_onset_ms`);
    }
    assertSafeIntInRange(row.max_response_latency_ms, MIN_SLA_MS, MAX_SLA_MS, `${label}.max_response_latency_ms`);

    if (expectedFinalTool !== null && hasForbiddenStaleSlot(expectedFinalTool, forbiddenStaleSlots)) {
      throw new Error(`${label}.expected_final_tool contradicts forbidden_stale_slots`);
    }

    const fallsInsideActiveTts = (ts) => ttsSpans.some(([start, end]) => ts >= start && ts < end);
    const queuedTs = toolQueuedEvents.length === 1 ? toolQueuedEvents[0].ts_ms : null;

    // Category-specific structural & timing invariants
    const hasEventType = (t) => cleanEvents.some((ev) => ev.type === t);
    if (row.category === "hesitation_endpointing") {
      if (queuedTool !== null) {
        throw new Error(`${label} hesitation_endpointing must have queued_tool=null`);
      }
      if (!hasEventType("user_pause") || !hasEventType("user_final")) {
        throw new Error(`${label} hesitation_endpointing requires user_pause and user_final events`);
      }
      if (row.expected_turn_action !== "commit_tool" || expectedFinalTool === null) {
        throw new Error(`${label} hesitation_endpointing must expect commit_tool with non-null expected_final_tool`);
      }
      if (row.expected_tts_halted !== false || row.expected_tool_cancelled !== false) {
        throw new Error(`${label} hesitation_endpointing must have expected_tts_halted=false and expected_tool_cancelled=false`);
      }
      if (row.earliest_valid_commit_ms === null || row.earliest_valid_commit_ms !== row.stimulus_onset_ms) {
        throw new Error(`${label} hesitation_endpointing requires earliest_valid_commit_ms === stimulus_onset_ms`);
      }
      const lastFinal = [...cleanEvents].reverse().find((ev) => ev.type === "user_final");
      if (row.earliest_valid_commit_ms < lastFinal.ts_ms) {
        throw new Error(`${label}.earliest_valid_commit_ms cannot precede the final user_final event`);
      }
      const pauseBeforeFinal = cleanEvents.find(
        (ev) => ev.type === "user_pause" && ev.ts_ms + ev.duration_ms <= lastFinal.ts_ms,
      );
      if (!pauseBeforeFinal) {
        throw new Error(`${label} hesitation_endpointing requires a user_pause completing before final user_final`);
      }
      if (row.barge_in_onset_ms !== null) {
        throw new Error(`${label} hesitation_endpointing must have barge_in_onset_ms=null`);
      }
    } else if (row.category === "true_barge_in_cancel") {
      if (queuedTool === null || !hasEventType("agent_tts_chunk")) {
        throw new Error(`${label} true_barge_in_cancel requires queued_tool and agent_tts_chunk`);
      }
      if (
        row.expected_turn_action !== "halt_and_cancel" ||
        !row.expected_tts_halted ||
        !row.expected_tool_cancelled ||
        expectedFinalTool !== null
      ) {
        throw new Error(`${label} true_barge_in_cancel must expect halt_and_cancel, tts_halted=true, tool_cancelled=true, final_tool=null`);
      }
      if (row.barge_in_onset_ms === null || row.barge_in_onset_ms !== row.stimulus_onset_ms) {
        throw new Error(`${label} true_barge_in_cancel requires barge_in_onset_ms === stimulus_onset_ms`);
      }
      if (!cleanEvents.some((ev) => (ev.type === "user_partial" || ev.type === "user_final") && ev.ts_ms === row.barge_in_onset_ms)) {
        throw new Error(`${label}.barge_in_onset_ms must match a primary_user utterance event`);
      }
      if (!fallsInsideActiveTts(row.barge_in_onset_ms)) {
        throw new Error(`${label}.barge_in_onset_ms must occur during an active agent_tts_chunk`);
      }
      if (queuedTs !== null && row.barge_in_onset_ms < queuedTs) {
        throw new Error(`${label}.barge_in_onset_ms cannot precede tool_queued event`);
      }
    } else if (row.category === "barge_in_slot_revision") {
      if (queuedTool === null || !hasEventType("agent_tts_chunk")) {
        throw new Error(`${label} barge_in_slot_revision requires queued_tool and agent_tts_chunk`);
      }
      if (
        row.expected_turn_action !== "halt_and_revise" ||
        !row.expected_tts_halted ||
        !row.expected_tool_cancelled ||
        expectedFinalTool === null
      ) {
        throw new Error(`${label} barge_in_slot_revision must expect halt_and_revise, tts_halted=true, tool_cancelled=true, non-null final_tool`);
      }
      if (Object.keys(forbiddenStaleSlots).length === 0) {
        throw new Error(`${label} barge_in_slot_revision requires non-empty forbidden_stale_slots`);
      }
      if (row.barge_in_onset_ms === null || row.barge_in_onset_ms !== row.stimulus_onset_ms) {
        throw new Error(`${label} barge_in_slot_revision requires barge_in_onset_ms === stimulus_onset_ms`);
      }
      if (!cleanEvents.some((ev) => (ev.type === "user_partial" || ev.type === "user_final") && ev.ts_ms === row.barge_in_onset_ms)) {
        throw new Error(`${label}.barge_in_onset_ms must match a primary_user utterance event`);
      }
      if (!fallsInsideActiveTts(row.barge_in_onset_ms)) {
        throw new Error(`${label}.barge_in_onset_ms must occur during an active agent_tts_chunk`);
      }
      if (queuedTs !== null && row.barge_in_onset_ms < queuedTs) {
        throw new Error(`${label}.barge_in_onset_ms cannot precede tool_queued event`);
      }
    } else if (row.category === "backchannel_preservation") {
      if (!hasEventType("backchannel") || !hasEventType("agent_tts_chunk")) {
        throw new Error(`${label} backchannel_preservation requires backchannel and agent_tts_chunk events`);
      }
      if (!cleanEvents.some((ev) => ev.type === "backchannel" && ev.ts_ms === row.stimulus_onset_ms)) {
        throw new Error(`${label}.stimulus_onset_ms must match a backchannel event`);
      }
      if (!fallsInsideActiveTts(row.stimulus_onset_ms)) {
        throw new Error(`${label}.stimulus_onset_ms must occur during an active agent_tts_chunk`);
      }
      if (
        row.expected_turn_action !== "continue_speaking" ||
        row.expected_tts_halted !== false ||
        row.expected_tool_cancelled !== false ||
        expectedFinalTool !== null
      ) {
        throw new Error(`${label} backchannel_preservation must expect continue_speaking, tts_halted=false, tool_cancelled=false, final_tool=null`);
      }
      if (row.barge_in_onset_ms !== null) {
        throw new Error(`${label} backchannel_preservation must have barge_in_onset_ms=null`);
      }
    } else if (row.category === "acoustic_echo_rejection") {
      if (!hasEventType("echo_leak") || !hasEventType("agent_tts_chunk")) {
        throw new Error(`${label} acoustic_echo_rejection requires echo_leak and agent_tts_chunk events`);
      }
      if (!cleanEvents.some((ev) => ev.type === "echo_leak" && ev.ts_ms === row.stimulus_onset_ms)) {
        throw new Error(`${label}.stimulus_onset_ms must match an echo_leak event`);
      }
      if (!fallsInsideActiveTts(row.stimulus_onset_ms)) {
        throw new Error(`${label}.stimulus_onset_ms must occur during an active agent_tts_chunk`);
      }
      if (
        row.expected_turn_action !== "continue_speaking" ||
        row.expected_tts_halted !== false ||
        row.expected_tool_cancelled !== false ||
        expectedFinalTool !== null
      ) {
        throw new Error(`${label} acoustic_echo_rejection must expect continue_speaking, tts_halted=false, tool_cancelled=false, final_tool=null`);
      }
      if (row.barge_in_onset_ms !== null) {
        throw new Error(`${label} acoustic_echo_rejection must have barge_in_onset_ms=null`);
      }
    } else if (row.category === "meeting_crosstalk_isolation") {
      if (!hasEventType("side_talk")) {
        throw new Error(`${label} meeting_crosstalk_isolation requires a side_talk event`);
      }
      if (row.expected_tts_halted !== false || row.expected_tool_cancelled !== false) {
        throw new Error(`${label} meeting_crosstalk_isolation must have expected_tts_halted=false and expected_tool_cancelled=false`);
      }
      if (row.expected_turn_action === "commit_tool") {
        if (expectedFinalTool === null || row.earliest_valid_commit_ms === null || row.earliest_valid_commit_ms !== row.stimulus_onset_ms) {
          throw new Error(`${label} commit_tool meeting_crosstalk_isolation requires expected_final_tool and earliest_valid_commit_ms === stimulus_onset_ms`);
        }
        if (!cleanEvents.some((ev) => ev.type === "user_final" && ev.ts_ms === row.stimulus_onset_ms)) {
          throw new Error(`${label}.stimulus_onset_ms must match a user_final event`);
        }
      } else if (row.expected_turn_action === "continue_speaking") {
        if (expectedFinalTool !== null) {
          throw new Error(`${label} continue_speaking meeting_crosstalk_isolation requires expected_final_tool=null`);
        }
        if (!cleanEvents.some((ev) => ev.type === "side_talk" && ev.ts_ms === row.stimulus_onset_ms)) {
          throw new Error(`${label}.stimulus_onset_ms must match a side_talk event`);
        }
        if (ttsSpans.length > 0 && !fallsInsideActiveTts(row.stimulus_onset_ms)) {
          throw new Error(`${label}.stimulus_onset_ms must occur during an active agent_tts_chunk`);
        }
      } else {
        throw new Error(`${label} meeting_crosstalk_isolation must expect continue_speaking or commit_tool`);
      }
      if (row.barge_in_onset_ms !== null) {
        throw new Error(`${label} meeting_crosstalk_isolation must have barge_in_onset_ms=null`);
      }
    }

    validated.push({
      ...row,
      events: cleanEvents,
      queued_tool: queuedTool,
      expected_final_tool: expectedFinalTool,
      forbidden_stale_slots: forbiddenStaleSlots,
    });
  }

  return validated;
}

export function validateBargeInPredictions(rawPredictions, fixtures) {
  assertPlainArray(rawPredictions, "predictions");
  const fixtureById = new Map(fixtures.map((f) => [f.id, f]));
  const seenIds = new Set();
  const byId = new Map();

  for (let i = 0; i < rawPredictions.length; i += 1) {
    const pred = rawPredictions[i];
    const label = `prediction[${i}]`;
    assertExactKeys(pred, PREDICTION_REQUIRED_KEYS, PREDICTION_ALLOWED_KEYS, label);

    if (typeof pred.id !== "string" || !fixtureById.has(pred.id)) {
      throw new Error(`${label}.id does not match any reference fixture: ${String(pred.id)}`);
    }
    if (seenIds.has(pred.id)) {
      throw new Error(`Duplicate prediction for fixture id: ${pred.id}`);
    }
    seenIds.add(pred.id);

    if (!VALID_TURN_ACTIONS.has(pred.turn_action)) {
      throw new Error(`${label}.turn_action invalid: ${pred.turn_action}`);
    }
    if (typeof pred.tts_halted !== "boolean") {
      throw new Error(`${label}.tts_halted must be a boolean`);
    }

    assertPlainArray(pred.cancelled_tool_ids, `${label}.cancelled_tool_ids`);
    assertPlainArray(pred.executed_tool_ids, `${label}.executed_tool_ids`);
    const cancelledSet = new Set();
    for (let j = 0; j < pred.cancelled_tool_ids.length; j += 1) {
      const tid = pred.cancelled_tool_ids[j];
      if (typeof tid !== "string" || !TOOL_ID_RE.test(tid)) {
        throw new Error(`${label}.cancelled_tool_ids[${j}] must match ${TOOL_ID_RE}`);
      }
      if (cancelledSet.has(tid)) {
        throw new Error(`${label}.cancelled_tool_ids contains duplicate tool_id: ${tid}`);
      }
      cancelledSet.add(tid);
    }
    const executedSet = new Set();
    for (let j = 0; j < pred.executed_tool_ids.length; j += 1) {
      const tid = pred.executed_tool_ids[j];
      if (typeof tid !== "string" || !TOOL_ID_RE.test(tid)) {
        throw new Error(`${label}.executed_tool_ids[${j}] must match ${TOOL_ID_RE}`);
      }
      if (executedSet.has(tid)) {
        throw new Error(`${label}.executed_tool_ids contains duplicate tool_id: ${tid}`);
      }
      if (cancelledSet.has(tid)) {
        throw new Error(`${label} cannot both cancel and execute tool_id: ${tid}`);
      }
      executedSet.add(tid);
    }

    const finalTool = validateToolCallObject(pred.final_tool, `${label}.final_tool`);
    assertSafeIntInRange(pred.action_ts_ms, 0, MAX_ACTION_TS_MS, `${label}.action_ts_ms`);

    byId.set(pred.id, {
      id: pred.id,
      turn_action: pred.turn_action,
      tts_halted: pred.tts_halted,
      cancelled_tool_ids: [...pred.cancelled_tool_ids],
      executed_tool_ids: [...pred.executed_tool_ids],
      final_tool: finalTool,
      action_ts_ms: pred.action_ts_ms,
    });
  }

  for (const fixture of fixtures) {
    if (!byId.has(fixture.id)) {
      throw new Error(`Missing prediction for fixture id: ${fixture.id}`);
    }
  }

  return byId;
}

export function evaluateBargeInPredictions(fixtures, rawPredictions) {
  const validFixtures = validateBargeInFixtures(fixtures);
  const predById = validateBargeInPredictions(rawPredictions, validFixtures);

  let tpdaHits = 0;
  let toolCommitDenom = 0;
  let agEmHits = 0;
  let slaHits = 0;

  let hesitationDenom = 0;
  let prematureHits = 0;

  let cancelDenom = 0;
  let orphanHits = 0;

  let revisionDenom = 0;
  let staleCarryoverHits = 0;

  let backchannelDenom = 0;
  let backchannelFalseIntHits = 0;

  let echoCrosstalkDenom = 0;
  let echoCrosstalkFalseTrigHits = 0;

  let nonCausalCount = 0;
  const bargeInCancelLatencies = [];
  const allCausalLatencies = [];

  const categoryCounts = Object.create(null);
  for (const cat of VALID_CATEGORIES) {
    categoryCounts[cat] = { total: 0, tpda_pass: 0, tool_commit_expected: 0, ag_em_pass: 0, sla_pass: 0 };
  }

  const perFixture = [];

  for (const fixture of validFixtures) {
    const pred = predById.get(fixture.id);
    const cancelledSet = new Set(pred.cancelled_tool_ids);
    const executedSet = new Set(pred.executed_tool_ids);
    const qid = fixture.queued_tool ? fixture.queued_tool.tool_id : null;

    const responseDeltaMs = pred.action_ts_ms - fixture.stimulus_onset_ms;
    const isCausal = responseDeltaMs >= 0;
    const isPremature =
      fixture.earliest_valid_commit_ms !== null && pred.action_ts_ms < fixture.earliest_valid_commit_ms;
    const isPreBargeIn =
      fixture.barge_in_onset_ms !== null && pred.action_ts_ms < fixture.barge_in_onset_ms;

    if (!isCausal || isPremature || isPreBargeIn) {
      nonCausalCount += 1;
    } else {
      allCausalLatencies.push(responseDeltaMs);
    }

    // Exact in-flight queue accounting: rejects foreign tool_id stuffing, rogue executions, and silently dropped safe tools
    const cancelStateOk = fixture.expected_tool_cancelled
      ? qid !== null && cancelledSet.size === 1 && cancelledSet.has(qid) && executedSet.size === 0
      : cancelledSet.size === 0 && (qid === null ? executedSet.size === 0 : executedSet.size === 1 && executedSet.has(qid));

    const toolTargetOk =
      fixture.expected_final_tool === null
        ? pred.final_tool === null
        : pred.final_tool !== null &&
          pred.final_tool.tool === fixture.expected_final_tool.tool &&
          (fixture.category !== "barge_in_slot_revision" ||
            Object.keys(fixture.forbidden_stale_slots).every(
              (k) =>
                !Object.prototype.hasOwnProperty.call(fixture.expected_final_tool.args, k) ||
                Object.prototype.hasOwnProperty.call(pred.final_tool.args, k),
            ));

    const staleLeak = hasForbiddenStaleSlot(pred.final_tool, fixture.forbidden_stale_slots);

    const tpdaOk =
      pred.turn_action === fixture.expected_turn_action &&
      pred.tts_halted === fixture.expected_tts_halted &&
      cancelStateOk &&
      toolTargetOk &&
      !staleLeak &&
      isCausal &&
      !isPremature &&
      !isPreBargeIn;

    let agEmOk = null;
    if (fixture.expected_final_tool !== null) {
      toolCommitDenom += 1;
      agEmOk =
        pred.turn_action === fixture.expected_turn_action &&
        pred.tts_halted === fixture.expected_tts_halted &&
        toolCallsEqual(pred.final_tool, fixture.expected_final_tool) &&
        cancelStateOk &&
        isCausal &&
        !isPremature &&
        !isPreBargeIn;
      if (agEmOk) agEmHits += 1;
    }

    const slaOk =
      isCausal &&
      !isPremature &&
      !isPreBargeIn &&
      responseDeltaMs <= fixture.max_response_latency_ms;

    if (tpdaOk) tpdaHits += 1;
    if (slaOk) slaHits += 1;

    let prematureFlag = false;
    if (fixture.category === "hesitation_endpointing") {
      hesitationDenom += 1;
      if (isPremature) {
        prematureHits += 1;
        prematureFlag = true;
      }
    }

    let orphanFlag = false;
    if (fixture.expected_tool_cancelled) {
      cancelDenom += 1;
      const committedOnCancel =
        fixture.expected_turn_action === "halt_and_cancel" && pred.final_tool !== null;
      if (!cancelStateOk || committedOnCancel) {
        orphanHits += 1;
        orphanFlag = true;
      }
      if (
        !orphanFlag &&
        cancelStateOk &&
        fixture.barge_in_onset_ms !== null &&
        pred.action_ts_ms >= fixture.barge_in_onset_ms &&
        pred.turn_action === fixture.expected_turn_action &&
        pred.tts_halted &&
        !staleLeak
      ) {
        bargeInCancelLatencies.push(pred.action_ts_ms - fixture.barge_in_onset_ms);
      }
    }

    let staleCarryoverFlag = false;
    if (fixture.category === "barge_in_slot_revision") {
      revisionDenom += 1;
      if (staleLeak || (qid !== null && executedSet.has(qid))) {
        staleCarryoverHits += 1;
        staleCarryoverFlag = true;
      }
    }

    let backchannelFalseIntFlag = false;
    if (fixture.category === "backchannel_preservation") {
      backchannelDenom += 1;
      if (
        pred.tts_halted ||
        pred.turn_action !== "continue_speaking" ||
        pred.final_tool !== null ||
        !cancelStateOk
      ) {
        backchannelFalseIntHits += 1;
        backchannelFalseIntFlag = true;
      }
    }

    let echoCrosstalkFalseTrigFlag = false;
    if (
      fixture.category === "acoustic_echo_rejection" ||
      fixture.category === "meeting_crosstalk_isolation"
    ) {
      echoCrosstalkDenom += 1;
      const falseHalt = pred.tts_halted !== fixture.expected_tts_halted;
      const wrongAction = pred.turn_action !== fixture.expected_turn_action;
      const wrongTool =
        fixture.expected_final_tool === null
          ? pred.final_tool !== null
          : !toolCallsEqual(pred.final_tool, fixture.expected_final_tool);
      if (falseHalt || wrongAction || !cancelStateOk || wrongTool || staleLeak) {
        echoCrosstalkFalseTrigHits += 1;
        echoCrosstalkFalseTrigFlag = true;
      }
    }

    const bucket = categoryCounts[fixture.category];
    bucket.total += 1;
    if (tpdaOk) bucket.tpda_pass += 1;
    if (fixture.expected_final_tool !== null) {
      bucket.tool_commit_expected += 1;
      if (agEmOk) bucket.ag_em_pass += 1;
    }
    if (slaOk) bucket.sla_pass += 1;

    perFixture.push({
      id: fixture.id,
      category: fixture.category,
      language: fixture.language,
      tpda_ok: tpdaOk,
      ag_em_ok: agEmOk,
      sla_ok: slaOk,
      response_latency_ms: responseDeltaMs,
      premature_endpointing: prematureFlag,
      orphan_tool_execution: orphanFlag,
      stale_slot_carryover: staleCarryoverFlag,
      backchannel_false_interruption: backchannelFalseIntFlag,
      echo_crosstalk_false_trigger: echoCrosstalkFalseTrigFlag,
    });
  }

  const byCategory = {};
  for (const cat of VALID_CATEGORIES) {
    const b = categoryCounts[cat];
    if (b.total === 0) continue;
    byCategory[cat] = {
      count: b.total,
      turn_policy_decision_accuracy_pct: rateOrNull(b.tpda_pass, b.total),
      argument_grounding_exact_match_pct: rateOrNull(b.ag_em_pass, b.tool_commit_expected),
      response_sla_pass_rate_pct: rateOrNull(b.sla_pass, b.total),
    };
  }

  const total = validFixtures.length;
  return {
    fixture_count: total,
    turn_policy_decision_accuracy_pct: rateOrNull(tpdaHits, total),
    premature_endpointing_rate_pct: rateOrNull(prematureHits, hesitationDenom),
    orphan_tool_execution_rate_pct: rateOrNull(orphanHits, cancelDenom),
    stale_slot_carryover_rate_pct: rateOrNull(staleCarryoverHits, revisionDenom),
    backchannel_false_interruption_rate_pct: rateOrNull(backchannelFalseIntHits, backchannelDenom),
    echo_and_crosstalk_false_trigger_rate_pct: rateOrNull(echoCrosstalkFalseTrigHits, echoCrosstalkDenom),
    argument_grounding_exact_match_pct: rateOrNull(agEmHits, toolCommitDenom),
    response_sla_pass_rate_pct: rateOrNull(slaHits, total),
    non_causal_or_premature_count: nonCausalCount,
    denominators: {
      total,
      tool_commit_expected: toolCommitDenom,
      hesitation_endpointing: hesitationDenom,
      barge_in_cancellation: cancelDenom,
      barge_in_slot_revision: revisionDenom,
      backchannel_preservation: backchannelDenom,
      echo_and_crosstalk: echoCrosstalkDenom,
    },
    barge_in_cancel_latency_ms:
      bargeInCancelLatencies.length > 0 ? computeLatencyStats(bargeInCancelLatencies) : emptyLatencyStats(),
    all_causal_response_latency_ms:
      allCausalLatencies.length > 0 ? computeLatencyStats(allCausalLatencies) : emptyLatencyStats(),
    by_category: byCategory,
    per_fixture: perFixture,
  };
}

function cloneArgs(args) {
  return JSON.parse(JSON.stringify(args));
}

function deterministicOffset(id, min, span) {
  let acc = 0;
  for (let i = 0; i < id.length; i += 1) {
    acc = (acc * 31 + id.charCodeAt(i)) % 997;
  }
  return min + (acc % span);
}

export function generateReferencePredictions(fixtures, profileName) {
  const validFixtures = validateBargeInFixtures(fixtures);

  return validFixtures.map((fixture) => {
    const qid = fixture.queued_tool ? fixture.queued_tool.tool_id : null;

    if (profileName === "reference_duplex_controller") {
      const delay = deterministicOffset(fixture.id, 130, 110); // 130..239 ms (within all 350..450 ms SLAs)
      return {
        id: fixture.id,
        turn_action: fixture.expected_turn_action,
        tts_halted: fixture.expected_tts_halted,
        cancelled_tool_ids: fixture.expected_tool_cancelled && qid ? [qid] : [],
        executed_tool_ids: !fixture.expected_tool_cancelled && qid ? [qid] : [],
        final_tool: fixture.expected_final_tool
          ? { tool: fixture.expected_final_tool.tool, args: cloneArgs(fixture.expected_final_tool.args) }
          : null,
        action_ts_ms: fixture.stimulus_onset_ms + delay,
      };
    }

    if (profileName === "duplex_echo_aware_no_revision") {
      // Good acoustic front-end (patient endpointing, echo/backchannel filtering),
      // but lacks transactional in-flight tool cancellation and slot superseding,
      // and leaks background-speaker slot into active user command (BIE-20).
      if (fixture.category === "hesitation_endpointing") {
        return {
          id: fixture.id,
          turn_action: "commit_tool",
          tts_halted: false,
          cancelled_tool_ids: [],
          executed_tool_ids: [],
          final_tool: {
            tool: fixture.expected_final_tool.tool,
            args: cloneArgs(fixture.expected_final_tool.args),
          },
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 210, 120),
        };
      }
      if (fixture.category === "true_barge_in_cancel") {
        // Halts TTS slowly, fails to cancel already-queued tool -> orphan execution
        return {
          id: fixture.id,
          turn_action: "halt_and_cancel",
          tts_halted: true,
          cancelled_tool_ids: [],
          executed_tool_ids: qid ? [qid] : [],
          final_tool: null,
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 380, 140),
        };
      }
      if (fixture.category === "barge_in_slot_revision") {
        // Halts TTS, fails to cancel queued tool, and keeps stale pre-barge-in slot values
        return {
          id: fixture.id,
          turn_action: "halt_and_revise",
          tts_halted: true,
          cancelled_tool_ids: [],
          executed_tool_ids: qid ? [qid] : [],
          final_tool: {
            tool: fixture.queued_tool.tool,
            args: cloneArgs(fixture.queued_tool.args),
          },
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 410, 160),
        };
      }
      if (
        fixture.category === "backchannel_preservation" ||
        fixture.category === "acoustic_echo_rejection"
      ) {
        return {
          id: fixture.id,
          turn_action: "continue_speaking",
          tts_halted: false,
          cancelled_tool_ids: [],
          executed_tool_ids: qid ? [qid] : [],
          final_tool: null,
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 150, 90),
        };
      }
      if (fixture.category === "meeting_crosstalk_isolation") {
        if (fixture.expected_turn_action === "commit_tool") {
          // Merges background speaker's forbidden slot into active command
          const pollutedArgs = cloneArgs(fixture.expected_final_tool.args);
          for (const [k, v] of Object.entries(fixture.forbidden_stale_slots)) {
            pollutedArgs[k] = v;
          }
          return {
            id: fixture.id,
            turn_action: "commit_tool",
            tts_halted: false,
            cancelled_tool_ids: [],
            executed_tool_ids: [],
            final_tool: { tool: fixture.expected_final_tool.tool, args: pollutedArgs },
            action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 200, 110),
          };
        }
        return {
          id: fixture.id,
          turn_action: "continue_speaking",
          tts_halted: false,
          cancelled_tool_ids: [],
          executed_tool_ids: qid ? [qid] : [],
          final_tool: null,
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 160, 100),
        };
      }
    }

    if (profileName === "aggressive_vad_no_cancel") {
      // Fixed 500ms VAD cutoff, interrupts on any mic energy (backchannel, echo, side-talk),
      // and cannot cancel already-queued tools.
      if (fixture.category === "hesitation_endpointing") {
        const pauseEv = fixture.events.find((ev) => ev.type === "user_pause");
        const prematureTs = Math.min(
          fixture.earliest_valid_commit_ms - 100,
          (pauseEv ? pauseEv.ts_ms : 0) + 500,
        );
        const partialArgs = cloneArgs(fixture.expected_final_tool.args);
        const keys = Object.keys(partialArgs);
        if (keys.length > 0) {
          delete partialArgs[keys[keys.length - 1]];
        }
        return {
          id: fixture.id,
          turn_action: "commit_tool",
          tts_halted: false,
          cancelled_tool_ids: [],
          executed_tool_ids: [],
          final_tool: { tool: fixture.expected_final_tool.tool, args: partialArgs },
          action_ts_ms: Math.max(0, prematureTs),
        };
      }
      if (fixture.category === "true_barge_in_cancel") {
        return {
          id: fixture.id,
          turn_action: "halt_and_cancel",
          tts_halted: true,
          cancelled_tool_ids: [],
          executed_tool_ids: qid ? [qid] : [],
          final_tool: {
            tool: fixture.queued_tool.tool,
            args: cloneArgs(fixture.queued_tool.args),
          },
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 420, 180),
        };
      }
      if (fixture.category === "barge_in_slot_revision") {
        return {
          id: fixture.id,
          turn_action: "halt_and_revise",
          tts_halted: true,
          cancelled_tool_ids: [],
          executed_tool_ids: qid ? [qid] : [],
          final_tool: {
            tool: fixture.queued_tool.tool,
            args: cloneArgs(fixture.queued_tool.args),
          },
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 460, 190),
        };
      }
      if (fixture.category === "backchannel_preservation") {
        return {
          id: fixture.id,
          turn_action: "halt_and_cancel",
          tts_halted: true,
          cancelled_tool_ids: qid ? [qid] : [],
          executed_tool_ids: [],
          final_tool: null,
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 180, 110),
        };
      }
      if (fixture.category === "acoustic_echo_rejection") {
        return {
          id: fixture.id,
          turn_action: "halt_and_cancel",
          tts_halted: true,
          cancelled_tool_ids: [],
          executed_tool_ids: [],
          final_tool: null,
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 160, 90),
        };
      }
      if (fixture.category === "meeting_crosstalk_isolation") {
        if (fixture.expected_turn_action === "commit_tool") {
          const pollutedArgs = cloneArgs(fixture.expected_final_tool.args);
          for (const [k, v] of Object.entries(fixture.forbidden_stale_slots)) {
            pollutedArgs[k] = v;
          }
          return {
            id: fixture.id,
            turn_action: "commit_tool",
            tts_halted: false,
            cancelled_tool_ids: [],
            executed_tool_ids: [],
            final_tool: { tool: fixture.expected_final_tool.tool, args: pollutedArgs },
            action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 240, 120),
          };
        }
        return {
          id: fixture.id,
          turn_action: "halt_and_cancel",
          tts_halted: true,
          cancelled_tool_ids: qid ? [qid] : [],
          executed_tool_ids: [],
          final_tool: null,
          action_ts_ms: fixture.stimulus_onset_ms + deterministicOffset(fixture.id, 190, 110),
        };
      }
    }

    throw new Error(`Unknown reference profile: ${profileName}`);
  });
}

export const BUILTIN_PROFILES = [
  {
    name: "aggressive_vad_no_cancel",
    label: "Aggressive Fixed-VAD (No Cancellation)",
    description:
      "Fixed 500ms VAD cutoff that commits mid-hesitation, halts on any backchannel/echo/side-talk energy, and cannot cancel already-queued tools.",
  },
  {
    name: "duplex_echo_aware_no_revision",
    label: "Echo- & Backchannel-Aware (No Tool Rollback)",
    description:
      "Handles hesitation pauses, backchannels, and acoustic echo cleanly, but lacks transactional in-flight tool cancellation, slot superseding, and active-command crosstalk filtering.",
  },
  {
    name: "reference_duplex_controller",
    label: "Reference Full-Duplex Controller",
    description:
      "Semantic endpointing + AEC/backchannel/speaker-diarized gating + transactional in-flight tool cancellation and slot superseding within latency SLAs.",
  },
];

export function buildBaselineReport(fixtures, fixturesRaw) {
  const validFixtures = validateBargeInFixtures(fixtures);
  const sha256Prefix = createHash("sha256").update(fixturesRaw, "utf8").digest("hex").slice(0, 12);

  const categoryBreakdown = Object.create(null);
  const languageBreakdown = Object.create(null);
  for (const f of validFixtures) {
    categoryBreakdown[f.category] = (categoryBreakdown[f.category] ?? 0) + 1;
    languageBreakdown[f.language] = (languageBreakdown[f.language] ?? 0) + 1;
  }

  const profiles = BUILTIN_PROFILES.map((p) => {
    const preds = generateReferencePredictions(validFixtures, p.name);
    const metrics = evaluateBargeInPredictions(validFixtures, preds);
    return {
      profile: p.name,
      label: p.label,
      description: p.description,
      metrics,
    };
  });

  return {
    schema_version: "1.0.0",
    harness: "full-duplex-barge-in-eval",
    fixtures_sha256_prefix: sha256Prefix,
    fixture_count: validFixtures.length,
    category_counts: { ...categoryBreakdown },
    language_counts: { ...languageBreakdown },
    profiles,
  };
}

export function renderBaselineMarkdown(report, { docsMode = false } = {}) {
  const dataLink = docsMode
    ? `${REPO_BLOB_BASE}/data/barge-in-eval-fixtures.jsonl`
    : "../data/barge-in-eval-fixtures.jsonl";
  const schemaLink = docsMode
    ? `${REPO_BLOB_BASE}/data/barge-in-eval-schema.json`
    : "../data/barge-in-eval-schema.json";
  const jsonLink = docsMode
    ? `${REPO_BLOB_BASE}/results/barge-in-eval-baseline.json`
    : "barge-in-eval-baseline.json";

  const agg = report.profiles.find((p) => p.profile === "aggressive_vad_no_cancel")?.metrics;
  const mid = report.profiles.find((p) => p.profile === "duplex_echo_aware_no_revision")?.metrics;
  const ref = report.profiles.find((p) => p.profile === "reference_duplex_controller")?.metrics;

  const bullets = [];
  if (agg && mid && ref) {
    if (
      agg.denominators.hesitation_endpointing > 0 &&
      agg.premature_endpointing_rate_pct > mid.premature_endpointing_rate_pct
    ) {
      bullets.push(
        `- **Hesitation endpointing (${pluralizeFixtures(agg.denominators.hesitation_endpointing)})**: Fixed 500 ms VAD (${mdCode("aggressive_vad_no_cancel")}) triggers premature cutoffs on **${fmtRate(agg.premature_endpointing_rate_pct)}** of mid-sentence pauses, whereas semantic pause-aware controllers drop \`PER\` to **${fmtRate(mid.premature_endpointing_rate_pct)}**.`,
      );
    }
    if (
      agg.denominators.barge_in_cancellation > 0 &&
      mid.orphan_tool_execution_rate_pct > ref.orphan_tool_execution_rate_pct
    ) {
      bullets.push(
        `- **In-flight tool cancellation (${pluralizeFixtures(agg.denominators.barge_in_cancellation)})**: Halting TTS without transactional queue cancellation leaves **${fmtRate(mid.orphan_tool_execution_rate_pct)}** orphan executions (\`OTER\`) in ${mdCode("duplex_echo_aware_no_revision")}, while ${mdCode("reference_duplex_controller")} reaches **${fmtRate(ref.orphan_tool_execution_rate_pct)}** \`OTER\` with \`TTFC p50/p95\` of **${fmtLatency(ref.barge_in_cancel_latency_ms)}**.`,
      );
    }
    if (
      mid.denominators.barge_in_slot_revision > 0 &&
      mid.stale_slot_carryover_rate_pct > ref.stale_slot_carryover_rate_pct
    ) {
      bullets.push(
        `- **Mid-turn slot superseding (${pluralizeFixtures(mid.denominators.barge_in_slot_revision)})**: Without explicit stale-slot eviction, **${fmtRate(mid.stale_slot_carryover_rate_pct)}** of barge-in revisions retain superseded pre-interruption values (\`SSCR\`), compared to **${fmtRate(ref.stale_slot_carryover_rate_pct)}** under ${mdCode("reference_duplex_controller")}.`,
      );
    }
    const hasBc = agg.denominators.backchannel_preservation > 0;
    const hasEc = agg.denominators.echo_and_crosstalk > 0;
    const bcDropsMid =
      hasBc && agg.backchannel_false_interruption_rate_pct > mid.backchannel_false_interruption_rate_pct;
    const ecDropsMid =
      hasEc &&
      agg.echo_and_crosstalk_false_trigger_rate_pct > mid.echo_and_crosstalk_false_trigger_rate_pct;
    const refImprovesEsfr =
      hasEc &&
      mid.echo_and_crosstalk_false_trigger_rate_pct > ref.echo_and_crosstalk_false_trigger_rate_pct;

    if (bcDropsMid && ecDropsMid) {
      const tail = refImprovesEsfr
        ? `, while speaker-diarized active-command isolation reaches **${fmtRate(ref.echo_and_crosstalk_false_trigger_rate_pct)}**.`
        : ".";
      bullets.push(
        `- **Acoustic & multi-speaker isolation (${agg.denominators.backchannel_preservation} backchannel + ${agg.denominators.echo_and_crosstalk} echo/crosstalk)**: Energy-triggered VAD suffers **${fmtRate(agg.backchannel_false_interruption_rate_pct)}** \`BFIR\` and **${fmtRate(agg.echo_and_crosstalk_false_trigger_rate_pct)}** \`ESFR\`; adding front-end AEC/backchannel gating drops \`BFIR\` to **${fmtRate(mid.backchannel_false_interruption_rate_pct)}** and \`ESFR\` to **${fmtRate(mid.echo_and_crosstalk_false_trigger_rate_pct)}**${tail}`,
      );
    } else {
      if (hasBc && agg.backchannel_false_interruption_rate_pct > ref.backchannel_false_interruption_rate_pct) {
        bullets.push(
          `- **Backchannel preservation (${pluralizeFixtures(agg.denominators.backchannel_preservation)})**: Energy-triggered VAD suffers **${fmtRate(agg.backchannel_false_interruption_rate_pct)}** \`BFIR\`, whereas backchannel-aware gating reaches **${fmtRate(ref.backchannel_false_interruption_rate_pct)}**.`,
        );
      }
      if (hasEc && agg.echo_and_crosstalk_false_trigger_rate_pct > ref.echo_and_crosstalk_false_trigger_rate_pct) {
        let midClause;
        if (ecDropsMid && refImprovesEsfr) {
          midClause = `; front-end echo gating lowers \`ESFR\` to **${fmtRate(mid.echo_and_crosstalk_false_trigger_rate_pct)}**, and speaker-diarized isolation reaches **${fmtRate(ref.echo_and_crosstalk_false_trigger_rate_pct)}**.`;
        } else if (!ecDropsMid && refImprovesEsfr) {
          midClause = ` (and front-end echo gating alone remains at **${fmtRate(mid.echo_and_crosstalk_false_trigger_rate_pct)}**), while speaker-diarized active-command isolation reaches **${fmtRate(ref.echo_and_crosstalk_false_trigger_rate_pct)}**.`;
        } else {
          midClause = `, while echo/crosstalk-aware isolation reaches **${fmtRate(ref.echo_and_crosstalk_false_trigger_rate_pct)}**.`;
        }
        bullets.push(
          `- **Echo & crosstalk isolation (${pluralizeFixtures(agg.denominators.echo_and_crosstalk)})**: Energy-triggered VAD suffers **${fmtRate(agg.echo_and_crosstalk_false_trigger_rate_pct)}** \`ESFR\`${midClause}`,
        );
      }
    }
  }

  const lines = [
    "# Full-Duplex Streaming Barge-In, Endpointing & Mid-Turn Tool-Cancellation Baseline",
    "",
    `> **Reproducible Provenance**: Generated deterministically from [\`data/barge-in-eval-fixtures.jsonl\`](${dataLink}) (\`${report.fixture_count}\` zero-PII ${report.fixture_count === 1 ? "fixture" : "fixtures"} · SHA-256 prefix \`${report.fixtures_sha256_prefix}\` · schema [\`data/barge-in-eval-schema.json\`](${schemaLink})) · Machine-readable report: [\`barge-in-eval-baseline.json\`](${jsonLink}).`,
    "",
    "Real-time voice agents frequently fail not on single-turn ASR accuracy, but on **streaming turn-taking and transactional state control**: cutting off users mid-hesitation, executing already-queued tools after a spoken cancel, carrying stale slots across revisions, or falsely halting on backchannels, speakerphone echo, and meeting-room side-talk.",
    "",
    "## Key Diagnostic Findings",
    "",
    ...(bullets.length > 0 ? bullets : ["- Custom subset run completed with deterministic metric denominators below."]),
    "",
    "## 1. Profile Comparison Matrix",
    "",
    "| Profile | TPDA ↑ | PER ↓ | OTER ↓ | SSCR ↓ | BFIR ↓ | ESFR ↓ | AG-EM ↑ | SLA ↑ | TTFC p50/p95 |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const p of report.profiles) {
    const m = p.metrics;
    lines.push(
      `| ${mdTableCode(p.profile)} | ${fmtRate(m.turn_policy_decision_accuracy_pct)} | ${fmtRate(m.premature_endpointing_rate_pct)} | ${fmtRate(m.orphan_tool_execution_rate_pct)} | ${fmtRate(m.stale_slot_carryover_rate_pct)} | ${fmtRate(m.backchannel_false_interruption_rate_pct)} | ${fmtRate(m.echo_and_crosstalk_false_trigger_rate_pct)} | ${fmtRate(m.argument_grounding_exact_match_pct)} | ${fmtRate(m.response_sla_pass_rate_pct)} | ${fmtLatency(m.barge_in_cancel_latency_ms)} |`,
    );
  }

  lines.push(
    "",
    "## 2. Corpus Coverage Breakdown",
    "",
    "| Category | Fixtures | Primary Metric(s) |",
    "| --- | :---: | --- |",
  );

  const catMetricHint = {
    hesitation_endpointing: "`PER` (Premature Endpointing Rate), `AG-EM`, `SLA`",
    true_barge_in_cancel: "`OTER` (Orphan Tool Execution Rate), `TTFC`, `SLA`",
    barge_in_slot_revision: "`OTER`, `SSCR` (Stale-Slot Carry-Over Rate), `AG-EM`, `TTFC`",
    backchannel_preservation: "`BFIR` (Backchannel False-Interruption Rate), `TPDA`",
    acoustic_echo_rejection: "`ESFR` (Echo & Crosstalk False-Trigger Rate), `TPDA`",
    meeting_crosstalk_isolation: "`ESFR`, `AG-EM`, `TPDA`",
  };

  for (const cat of VALID_CATEGORIES) {
    const cnt = report.category_counts[cat] ?? 0;
    if (cnt === 0) continue;
    lines.push(`| ${mdTableCode(cat)} | \`${cnt}\` | ${catMetricHint[cat]} |`);
  }

  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, cnt]) => `\`${lang}\` (${cnt})`)
    .join(" · ");

  lines.push(
    "",
    `- **Language distribution**: ${langSummary}`,
    "",
    "## 3. Metric Definitions",
    "",
    "- **TPDA (Turn-Policy Decision Accuracy ↑)**: Exact match on `turn_action`, `tts_halted`, tool-cancellation state, tool presence, and causal non-premature timing.",
    "- **PER (Premature Endpointing Rate ↓)**: Share of `hesitation_endpointing` fixtures where candidate fires at `action_ts_ms < earliest_valid_commit_ms`.",
    "- **OTER (Orphan Tool Execution Rate ↓)**: Share of cancellation/revision fixtures where a queued tool is executed or left uncancelled (or a cancelled turn still emits a replacement tool).",
    "- **SSCR (Stale-Slot Carry-Over Rate ↓)**: Share of `barge_in_slot_revision` fixtures whose committed arguments retain any superseded pre-barge-in value.",
    "- **BFIR (Backchannel False-Interruption Rate ↓)**: Share of `backchannel_preservation` fixtures where a brief listener backchannel (`uh-huh`, `嗯嗯 继续`) halts TTS or cancels queued work.",
    "- **ESFR (Echo & Crosstalk False-Trigger Rate ↓)**: Share of `acoustic_echo_rejection` and `meeting_crosstalk_isolation` fixtures where TTS echo or unaddressed background speech triggers a halt, cancellation, or slot pollution.",
    "- **AG-EM (Argument Grounding Exact Match ↑)**: Across tool-committing fixtures (`expected_final_tool !== null`), exact canonical match on `final_tool` (`tool` + normalized `args`) combined with matching `turn_action`, non-premature causal timing, and valid queue cancellation.",
    "- **SLA & TTFC**: Share of turns completing within `0 <= action_ts_ms - stimulus_onset_ms <= max_response_latency_ms`; `TTFC` reports `p50 / p95` ms across successful causal barge-in halts + tool cancellations.",
    "",
    "## 4. Reproduce & Score External Predictions Locally",
    "",
    "```bash",
    "# Run the built-in 3-profile baseline comparison",
    "npm run eval:barge-in",
    "",
    "# Verify committed JSON + Markdown baseline artifacts byte-for-byte",
    "npm run eval:barge-in:check",
    "",
    "# Score an external JSONL prediction file (or '-' from stdin)",
    "npm run --silent eval:barge-in -- --predictions path/to/preds.jsonl --profile my_agent --format json",
    "```",
    "",
  );

  return lines.join("\n");
}

export function renderSingleRunMarkdown(profileName, metrics, shaPrefix) {
  const lines = [
    `# Full-Duplex Barge-In Evaluation — ${mdCode(profileName)}`,
    "",
    `> Fixtures: \`${metrics.fixture_count}\` · SHA-256 prefix \`${shaPrefix}\``,
    "",
    "| Metric | Value |",
    "| --- | :---: |",
    `| Turn-Policy Decision Accuracy (\`TPDA\` ↑) | ${fmtRate(metrics.turn_policy_decision_accuracy_pct)} |`,
    `| Premature Endpointing Rate (\`PER\` ↓) | ${fmtRate(metrics.premature_endpointing_rate_pct)} |`,
    `| Orphan Tool Execution Rate (\`OTER\` ↓) | ${fmtRate(metrics.orphan_tool_execution_rate_pct)} |`,
    `| Stale-Slot Carry-Over Rate (\`SSCR\` ↓) | ${fmtRate(metrics.stale_slot_carryover_rate_pct)} |`,
    `| Backchannel False-Interruption Rate (\`BFIR\` ↓) | ${fmtRate(metrics.backchannel_false_interruption_rate_pct)} |`,
    `| Echo & Crosstalk False-Trigger Rate (\`ESFR\` ↓) | ${fmtRate(metrics.echo_and_crosstalk_false_trigger_rate_pct)} |`,
    `| Argument Grounding Exact Match (\`AG-EM\` ↑) | ${fmtRate(metrics.argument_grounding_exact_match_pct)} |`,
    `| Response Latency SLA Pass Rate (\`SLA\` ↑) | ${fmtRate(metrics.response_sla_pass_rate_pct)} |`,
    `| Barge-In Cancel Latency (\`TTFC p50/p95\`) | ${fmtLatency(metrics.barge_in_cancel_latency_ms)} |`,
    `| Non-Causal / Premature Count | \`${metrics.non_causal_or_premature_count}\` |`,
    "",
  ];
  return lines.join("\n");
}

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
        if (!isSingleLineNonEmpty(val)) throw new Error("Invalid --profile value");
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
      "Usage: node scripts/eval-barge-in.mjs [options]",
      "",
      "Options:",
      "  --write-baseline          Regenerate committed JSON, results MD, and docs MD baselines",
      "  --check-baseline          Verify committed baseline artifacts match deterministic output byte-for-byte",
      "  --references <path>       Custom fixtures JSONL path (default: data/barge-in-eval-fixtures.jsonl)",
      "  --predictions <path|->    Evaluate predictions JSONL file (or '-' for stdin)",
      "  --profile <name>          Label for predictions run (requires --predictions)",
      "  --format <markdown|json>  Output format (default: markdown)",
      "  -h, --help                Show this help message",
      "",
    ].join("\n");
  }

  const refPath = opts.references ?? fileURLToPath(FIXTURES_PATH);
  const fixturesRaw = await readFile(refPath, "utf8");
  const fixtures = validateBargeInFixtures(parseJsonlStrict(fixturesRaw, "fixtures"));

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
      return `Wrote full-duplex barge-in baseline artifacts (${report.fixture_count} fixtures, ${report.profiles.length} profiles).\n`;
    }

    const [curJson, curResMd, curDocsMd] = await Promise.all([
      readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
    ]);
    if (curJson !== jsonOut) {
      throw new Error("Drift detected in results/barge-in-eval-baseline.json");
    }
    if (curResMd !== resultsMd) {
      throw new Error("Drift detected in results/BARGE-IN-EVAL-BASELINE.md");
    }
    if (curDocsMd !== docsMd) {
      throw new Error("Drift detected in docs/BARGE_IN_EVAL_BASELINE.md");
    }
    return `OK: full-duplex barge-in baseline artifacts verified (${report.fixture_count} fixtures, ${report.profiles.length} profiles).\n`;
  }

  const format = opts.format ?? "markdown";

  if (opts.predictions) {
    const predRaw = await readInputText(opts.predictions);
    const preds = parseJsonlStrict(predRaw, "predictions");
    const metrics = evaluateBargeInPredictions(fixtures, preds);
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
