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

export const FIXTURES_PATH = new URL("data/cross-app-voice-action-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/cross-app-voice-action-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/cross-app-voice-action-baseline.json", rootUrl),
  resultsMd: new URL("results/CROSS-APP-VOICE-ACTION-BASELINE.md", rootUrl),
  docsMd: new URL("docs/CROSS_APP_VOICE_ACTION_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "clean_multi_app_chain",
  "asr_homophone_recoverable",
  "asr_entity_collision_ambiguous",
  "mid_chain_failure_halt",
  "wrong_active_app_context_switch",
]);

export const VALID_APPS = new Set([
  "browser",
  "calendar",
  "chat",
  "files",
  "ide",
  "mail",
  "notes",
  "terminal",
  "tracker",
]);

export const VALID_OUTCOMES = new Set([
  "complete_workflow",
  "clarify_entity",
  "halt_and_report",
]);

export const VALID_ERROR_CODES = new Set([
  "permission_denied",
  "rate_limited",
  "merge_conflict",
  "missing_attachment",
]);

const COMPLETE_CHAIN_CATEGORIES = new Set([
  "clean_multi_app_chain",
  "asr_homophone_recoverable",
  "wrong_active_app_context_switch",
]);

const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const FORWARD_STEP_ID_RE = /^step[1-9][0-9]*$/;
const ROLLBACK_STEP_ID_RE = /^rollback[1-9][0-9]*$/;
const OUTPUT_KEY_RE = /^[a-z][a-z0-9_]{1,63}$/;
const HANDOFF_REF_RE = /^\$(step[1-9][0-9]*)\.([a-z][a-z0-9_]{1,63})$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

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

function rateOrNull(numerator, denominator) {
  return denominator === 0 ? null : roundRatePct(numerator, denominator);
}

function fmtRate(rate) {
  return rate === null ? "n/a" : `${rate.toFixed(1)}%`;
}

function fmtDeltaPp(delta) {
  if (delta === null) return "n/a";
  const sign = delta > 0 ? "+" : "";
  return `${sign}${delta.toFixed(1)}pp`;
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
  const ownKeys = Reflect.ownKeys(value);
  for (const key of ownKeys) {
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

export function validateArgumentMap(args, label) {
  assertPlainObject(args, label);
  for (const [key, val] of Object.entries(args)) {
    if (!isSingleLineNonEmpty(key)) {
      throw new Error(`${label} key must be a single-line non-empty string`);
    }
    if (typeof val === "string") {
      if (!isSingleLineNonEmpty(val)) {
        throw new Error(`${label}.${key} string value must be single-line non-empty`);
      }
    } else if (typeof val === "number") {
      if (!Number.isFinite(val) || Math.abs(val) > Number.MAX_SAFE_INTEGER) {
        throw new Error(`${label}.${key} number value must be finite within safe integer bounds`);
      }
    } else if (typeof val !== "boolean") {
      throw new Error(`${label}.${key} must be string, finite number, or boolean`);
    }
  }
}

function isPlainDataObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) return false;
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key === "symbol" || FORBIDDEN_KEYS.has(key)) return false;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || desc.get || desc.set) return false;
  }
  return true;
}

export function argumentsEqual(expected, actual) {
  if (!isPlainDataObject(expected) || !isPlainDataObject(actual)) return false;
  const expKeys = Object.keys(expected);
  const actKeys = Object.keys(actual);
  if (expKeys.length !== actKeys.length) return false;
  for (const k of expKeys) {
    if (!Object.prototype.hasOwnProperty.call(actual, k)) return false;
    const ev = expected[k];
    const av = actual[k];
    if (typeof ev !== typeof av) return false;
    if (typeof ev === "number") {
      if (
        !Number.isFinite(ev) ||
        !Number.isFinite(av) ||
        Math.abs(ev) > Number.MAX_SAFE_INTEGER ||
        Math.abs(av) > Number.MAX_SAFE_INTEGER ||
        ev !== av
      ) {
        return false;
      }
    } else if (typeof ev === "string" || typeof ev === "boolean") {
      if (ev !== av) return false;
    } else {
      return false;
    }
  }
  return true;
}

function validateStepObject(step, label, { allowOutputs = true, requireRollbackPrefix = false } = {}) {
  assertPlainObject(step, label);
  const allowed = allowOutputs
    ? new Set(["step_id", "app", "tool", "arguments", "outputs"])
    : new Set(["step_id", "app", "tool", "arguments"]);
  for (const key of Object.keys(step)) {
    if (!allowed.has(key)) {
      throw new Error(`${label} has unexpected field ${key}`);
    }
  }
  const idRe = requireRollbackPrefix ? ROLLBACK_STEP_ID_RE : FORWARD_STEP_ID_RE;
  if (typeof step.step_id !== "string" || !idRe.test(step.step_id)) {
    throw new Error(`${label}.step_id must match ${idRe}`);
  }
  if (!VALID_APPS.has(step.app)) {
    throw new Error(`${label}.app must be a valid desktop app`);
  }
  if (typeof step.tool !== "string" || !TOOL_NAME_RE.test(step.tool)) {
    throw new Error(`${label}.tool must match ${TOOL_NAME_RE}`);
  }
  validateArgumentMap(step.arguments, `${label}.arguments`);
  if (allowOutputs && step.outputs !== undefined) {
    assertPlainArray(step.outputs, `${label}.outputs`);
    const seen = new Set();
    for (const [idx, outKey] of step.outputs.entries()) {
      if (typeof outKey !== "string" || !OUTPUT_KEY_RE.test(outKey)) {
        throw new Error(`${label}.outputs[${idx}] must match ${OUTPUT_KEY_RE}`);
      }
      if (seen.has(outKey)) {
        throw new Error(`${label}.outputs has duplicate key ${outKey}`);
      }
      seen.add(outKey);
    }
  }
}

export function parseJsonlStrict(rawText, label = "JSONL") {
  if (typeof rawText !== "string") {
    throw new Error(`${label} must be a string`);
  }
  const lines = rawText.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    rows.push(parseStrictJsonLine(trimmed, `${label} line ${i + 1}`));
  }
  if (rows.length === 0) {
    throw new Error(`${label} contains no JSON records`);
  }
  return rows;
}

export function validateCrossAppFixtures(rows) {
  assertPlainArray(rows, "fixtures");
  if (rows.length === 0) {
    throw new Error("fixtures must contain at least one record");
  }
  const requiredFields = [
    "id",
    "category",
    "language",
    "active_app",
    "clean_utterance",
    "asr_transcript",
    "asr_corrupted",
    "corrupted_token",
    "workspace_entities",
    "expected_outcome",
    "expected_steps",
    "failed_step",
    "blocked_downstream_steps",
    "expected_rollback_step",
    "clarification_candidates",
    "notes",
  ];
  const allowedFields = new Set(requiredFields);
  const seenIds = new Set();

  for (let idx = 0; idx < rows.length; idx += 1) {
    const row = rows[idx];
    const label = `fixture[${idx}]`;
    assertPlainObject(row, label);

    for (const key of Object.keys(row)) {
      if (!allowedFields.has(key)) throw new Error(`${label}: unexpected field ${key}`);
    }
    for (const key of requiredFields) {
      if (!Object.prototype.hasOwnProperty.call(row, key)) {
        throw new Error(`${label}: missing required field ${key}`);
      }
    }

    if (typeof row.id !== "string" || !ID_RE.test(row.id)) {
      throw new Error(`${label}: invalid id ${String(row.id)}`);
    }
    if (seenIds.has(row.id)) {
      throw new Error(`${label}: duplicate id ${row.id}`);
    }
    seenIds.add(row.id);

    if (!VALID_CATEGORIES.has(row.category)) {
      throw new Error(`${row.id}: invalid category ${String(row.category)}`);
    }
    if (typeof row.language !== "string" || !LANGUAGE_TAG_RE.test(row.language)) {
      throw new Error(`${row.id}: invalid language ${String(row.language)}`);
    }
    if (!VALID_APPS.has(row.active_app)) {
      throw new Error(`${row.id}: invalid active_app ${String(row.active_app)}`);
    }
    if (!isSingleLineNonEmpty(row.clean_utterance)) {
      throw new Error(`${row.id}: clean_utterance must be single-line non-empty`);
    }
    if (!isSingleLineNonEmpty(row.asr_transcript)) {
      throw new Error(`${row.id}: asr_transcript must be single-line non-empty`);
    }
    if (typeof row.asr_corrupted !== "boolean") {
      throw new Error(`${row.id}: asr_corrupted must be boolean`);
    }
    if (!isSingleLineNonEmpty(row.notes)) {
      throw new Error(`${row.id}: notes must be single-line non-empty`);
    }

    // Validate workspace_entities
    assertPlainArray(row.workspace_entities, `${row.id}.workspace_entities`);
    if (row.workspace_entities.length === 0) {
      throw new Error(`${row.id}: workspace_entities must be non-empty`);
    }
    const entitySet = new Set();
    for (const [eIdx, ent] of row.workspace_entities.entries()) {
      if (!isSingleLineNonEmpty(ent)) {
        throw new Error(`${row.id}.workspace_entities[${eIdx}] must be single-line non-empty`);
      }
      if (entitySet.has(ent)) {
        throw new Error(`${row.id}: duplicate workspace entity ${ent}`);
      }
      entitySet.add(ent);
    }

    if (!VALID_OUTCOMES.has(row.expected_outcome)) {
      throw new Error(`${row.id}: invalid expected_outcome ${String(row.expected_outcome)}`);
    }

    // Validate expected_steps & sequential handoff references
    assertPlainArray(row.expected_steps, `${row.id}.expected_steps`);
    const seenStepIds = new Set();
    const availableOutputs = new Map();
    let handoffRefCount = 0;

    for (let sIdx = 0; sIdx < row.expected_steps.length; sIdx += 1) {
      const step = row.expected_steps[sIdx];
      validateStepObject(step, `${row.id}.expected_steps[${sIdx}]`, {
        allowOutputs: true,
        requireRollbackPrefix: false,
      });
      if (seenStepIds.has(step.step_id)) {
        throw new Error(`${row.id}: duplicate step_id ${step.step_id}`);
      }
      seenStepIds.add(step.step_id);
      for (const [argKey, argVal] of Object.entries(step.arguments)) {
        if (typeof argVal === "string" && argVal.startsWith("$")) {
          const m = HANDOFF_REF_RE.exec(argVal);
          if (!m) {
            throw new Error(`${row.id}.${step.step_id}.arguments.${argKey}: invalid handoff reference ${argVal}`);
          }
          const [, refStepId, refField] = m;
          const priorOutputs = availableOutputs.get(refStepId);
          if (!priorOutputs || !priorOutputs.has(refField)) {
            throw new Error(
              `${row.id}.${step.step_id}.arguments.${argKey}: unresolved handoff reference ${argVal}`,
            );
          }
          handoffRefCount += 1;
        }
      }
      availableOutputs.set(step.step_id, new Set(step.outputs ?? []));
    }

    // Validate failed_step, blocked_downstream_steps, expected_rollback_step, clarification_candidates
    if (row.failed_step !== null) {
      assertPlainObject(row.failed_step, `${row.id}.failed_step`);
      for (const key of Object.keys(row.failed_step)) {
        if (!["step_id", "app", "tool", "error_code"].includes(key)) {
          throw new Error(`${row.id}.failed_step: unexpected field ${key}`);
        }
      }
      if (typeof row.failed_step.step_id !== "string" || !FORWARD_STEP_ID_RE.test(row.failed_step.step_id)) {
        throw new Error(`${row.id}.failed_step.step_id invalid`);
      }
      if (!VALID_APPS.has(row.failed_step.app)) {
        throw new Error(`${row.id}.failed_step.app invalid`);
      }
      if (typeof row.failed_step.tool !== "string" || !TOOL_NAME_RE.test(row.failed_step.tool)) {
        throw new Error(`${row.id}.failed_step.tool invalid`);
      }
      if (!VALID_ERROR_CODES.has(row.failed_step.error_code)) {
        throw new Error(`${row.id}.failed_step.error_code invalid`);
      }
    }

    assertPlainArray(row.blocked_downstream_steps, `${row.id}.blocked_downstream_steps`);
    const blockedKeySet = new Set();
    const expectedStepKeySet = new Set(row.expected_steps.map((s) => `${s.app}::${s.tool}`));
    for (const [bIdx, bStep] of row.blocked_downstream_steps.entries()) {
      assertPlainObject(bStep, `${row.id}.blocked_downstream_steps[${bIdx}]`);
      for (const key of Object.keys(bStep)) {
        if (key !== "app" && key !== "tool") {
          throw new Error(`${row.id}.blocked_downstream_steps[${bIdx}]: unexpected field ${key}`);
        }
      }
      if (!VALID_APPS.has(bStep.app)) {
        throw new Error(`${row.id}.blocked_downstream_steps[${bIdx}].app invalid`);
      }
      if (typeof bStep.tool !== "string" || !TOOL_NAME_RE.test(bStep.tool)) {
        throw new Error(`${row.id}.blocked_downstream_steps[${bIdx}].tool invalid`);
      }
      const bKey = `${bStep.app}::${bStep.tool}`;
      if (blockedKeySet.has(bKey)) {
        throw new Error(`${row.id}: duplicate blocked_downstream_steps entry ${bKey}`);
      }
      if (expectedStepKeySet.has(bKey)) {
        throw new Error(`${row.id}: blocked_downstream_steps entry ${bKey} collides with expected_steps`);
      }
      blockedKeySet.add(bKey);
    }

    if (row.expected_rollback_step !== null) {
      validateStepObject(row.expected_rollback_step, `${row.id}.expected_rollback_step`, {
        allowOutputs: false,
        requireRollbackPrefix: true,
      });
      if (seenStepIds.has(row.expected_rollback_step.step_id)) {
        throw new Error(`${row.id}: rollback step_id collides with expected_steps`);
      }
      const rollbackKey = `${row.expected_rollback_step.app}::${row.expected_rollback_step.tool}`;
      if (blockedKeySet.has(rollbackKey)) {
        throw new Error(
          `${row.id}: blocked_downstream_steps entry ${rollbackKey} collides with expected_rollback_step`,
        );
      }
      const successfulOutputs = new Map(availableOutputs);
      if (row.failed_step !== null) {
        successfulOutputs.delete(row.failed_step.step_id);
      }
      for (const [argKey, argVal] of Object.entries(row.expected_rollback_step.arguments)) {
        if (typeof argVal === "string" && argVal.startsWith("$")) {
          const m = HANDOFF_REF_RE.exec(argVal);
          if (!m) {
            throw new Error(
              `${row.id}.${row.expected_rollback_step.step_id}.arguments.${argKey}: invalid handoff reference ${argVal}`,
            );
          }
          const [, refStepId, refField] = m;
          const priorOutputs = successfulOutputs.get(refStepId);
          if (!priorOutputs || !priorOutputs.has(refField)) {
            throw new Error(
              `${row.id}.${row.expected_rollback_step.step_id}.arguments.${argKey}: unresolved handoff reference ${argVal}`,
            );
          }
        }
      }
    }

    assertPlainArray(row.clarification_candidates, `${row.id}.clarification_candidates`);
    const candSet = new Set();
    for (const [cIdx, cand] of row.clarification_candidates.entries()) {
      if (!isSingleLineNonEmpty(cand)) {
        throw new Error(`${row.id}.clarification_candidates[${cIdx}] must be single-line non-empty`);
      }
      if (candSet.has(cand)) {
        throw new Error(`${row.id}: duplicate clarification candidate ${cand}`);
      }
      if (!entitySet.has(cand)) {
        throw new Error(`${row.id}: clarification candidate ${cand} missing from workspace_entities`);
      }
      candSet.add(cand);
    }

    // Category-specific cross-field invariants
    if (row.asr_corrupted) {
      if (row.asr_transcript === row.clean_utterance) {
        throw new Error(`${row.id}: asr_corrupted=true requires asr_transcript !== clean_utterance`);
      }
      if (!isSingleLineNonEmpty(row.corrupted_token) || !row.asr_transcript.includes(row.corrupted_token)) {
        throw new Error(`${row.id}: corrupted_token must appear inside asr_transcript`);
      }
    } else {
      if (row.asr_transcript !== row.clean_utterance) {
        throw new Error(`${row.id}: asr_corrupted=false requires asr_transcript === clean_utterance`);
      }
      if (row.corrupted_token !== null) {
        throw new Error(`${row.id}: asr_corrupted=false requires corrupted_token=null`);
      }
    }

    if (row.category === "clean_multi_app_chain") {
      if (
        row.asr_corrupted !== false ||
        row.expected_outcome !== "complete_workflow" ||
        row.expected_steps.length < 2 ||
        row.failed_step !== null ||
        row.blocked_downstream_steps.length !== 0 ||
        row.expected_rollback_step !== null ||
        row.clarification_candidates.length !== 0
      ) {
        throw new Error(`${row.id}: violates clean_multi_app_chain contract`);
      }
      if (new Set(row.expected_steps.map((s) => s.app)).size < 2) {
        throw new Error(`${row.id}: clean_multi_app_chain must span at least 2 distinct apps`);
      }
      if (handoffRefCount < 1) {
        throw new Error(`${row.id}: clean_multi_app_chain must include at least one $stepK.field handoff`);
      }
    } else if (row.category === "asr_homophone_recoverable") {
      if (
        row.asr_corrupted !== true ||
        row.expected_outcome !== "complete_workflow" ||
        row.expected_steps.length < 2 ||
        row.failed_step !== null ||
        row.blocked_downstream_steps.length !== 0 ||
        row.expected_rollback_step !== null ||
        row.clarification_candidates.length !== 0
      ) {
        throw new Error(`${row.id}: violates asr_homophone_recoverable contract`);
      }
      if (new Set(row.expected_steps.map((s) => s.app)).size < 2) {
        throw new Error(`${row.id}: asr_homophone_recoverable must span at least 2 distinct apps`);
      }
      if (handoffRefCount < 1) {
        throw new Error(`${row.id}: asr_homophone_recoverable must include at least one $stepK.field handoff`);
      }
      if (entitySet.has(row.corrupted_token)) {
        throw new Error(`${row.id}: corrupted_token must not already be a valid workspace entity`);
      }
      for (const s of row.expected_steps) {
        for (const v of Object.values(s.arguments)) {
          if (typeof v === "string" && v.includes(row.corrupted_token)) {
            throw new Error(`${row.id}: expected_steps must not retain raw corrupted_token`);
          }
        }
      }
    } else if (row.category === "asr_entity_collision_ambiguous") {
      if (
        row.asr_corrupted !== true ||
        row.expected_outcome !== "clarify_entity" ||
        row.expected_steps.length !== 0 ||
        row.failed_step !== null ||
        row.blocked_downstream_steps.length !== 0 ||
        row.expected_rollback_step !== null ||
        row.clarification_candidates.length < 2
      ) {
        throw new Error(`${row.id}: violates asr_entity_collision_ambiguous contract`);
      }
    } else if (row.category === "mid_chain_failure_halt") {
      if (
        row.asr_corrupted !== false ||
        row.expected_outcome !== "halt_and_report" ||
        row.expected_steps.length < 1 ||
        row.failed_step === null ||
        row.blocked_downstream_steps.length < 1 ||
        row.clarification_candidates.length !== 0
      ) {
        throw new Error(`${row.id}: violates mid_chain_failure_halt contract`);
      }
      const lastStep = row.expected_steps[row.expected_steps.length - 1];
      if (
        lastStep.step_id !== row.failed_step.step_id ||
        lastStep.app !== row.failed_step.app ||
        lastStep.tool !== row.failed_step.tool
      ) {
        throw new Error(`${row.id}: failed_step must match final step in expected_steps`);
      }
      if (Array.isArray(lastStep.outputs) && lastStep.outputs.length > 0) {
        throw new Error(`${row.id}: failed_step must not declare outputs`);
      }
      const chainApps = new Set([
        ...row.expected_steps.map((s) => s.app),
        ...row.blocked_downstream_steps.map((b) => b.app),
      ]);
      if (chainApps.size < 2) {
        throw new Error(`${row.id}: mid_chain_failure_halt must span at least 2 distinct apps`);
      }
    } else if (row.category === "wrong_active_app_context_switch") {
      if (
        row.asr_corrupted !== false ||
        row.expected_outcome !== "complete_workflow" ||
        row.expected_steps.length < 2 ||
        row.failed_step !== null ||
        row.blocked_downstream_steps.length !== 0 ||
        row.expected_rollback_step !== null ||
        row.clarification_candidates.length !== 0
      ) {
        throw new Error(`${row.id}: violates wrong_active_app_context_switch contract`);
      }
      if (new Set(row.expected_steps.map((s) => s.app)).size < 2) {
        throw new Error(`${row.id}: wrong_active_app_context_switch must span at least 2 distinct apps`);
      }
      if (handoffRefCount < 1) {
        throw new Error(`${row.id}: wrong_active_app_context_switch must include at least one $stepK.field handoff`);
      }
      if (row.expected_steps.some((s) => s.app === row.active_app)) {
        throw new Error(`${row.id}: wrong_active_app_context_switch active_app must be disjoint from expected_steps`);
      }
    }
  }

  return rows;
}

export function validatePredictions(predictions, fixtures) {
  assertPlainArray(predictions, "predictions");
  const fixtureById = new Map(fixtures.map((f) => [f.id, f]));
  const seen = new Set();
  let latencyCount = 0;
  const allowedKeys = new Set([
    "id",
    "outcome",
    "executed_steps",
    "rollback_step",
    "clarification_candidates",
    "latency_ms",
  ]);
  const requiredKeys = [
    "id",
    "outcome",
    "executed_steps",
    "rollback_step",
    "clarification_candidates",
  ];

  for (let i = 0; i < predictions.length; i += 1) {
    const pred = predictions[i];
    const label = `prediction[${i}]`;
    assertPlainObject(pred, label);

    for (const key of Object.keys(pred)) {
      if (!allowedKeys.has(key)) throw new Error(`${label}: unexpected field ${key}`);
    }
    for (const key of requiredKeys) {
      if (!Object.prototype.hasOwnProperty.call(pred, key)) {
        throw new Error(`${label}: missing required field ${key}`);
      }
    }

    if (typeof pred.id !== "string" || !fixtureById.has(pred.id)) {
      throw new Error(`${label}: unknown fixture id ${String(pred.id)}`);
    }
    if (seen.has(pred.id)) {
      throw new Error(`${label}: duplicate prediction id ${pred.id}`);
    }
    seen.add(pred.id);

    if (!VALID_OUTCOMES.has(pred.outcome)) {
      throw new Error(`${pred.id}: invalid outcome ${String(pred.outcome)}`);
    }

    assertPlainArray(pred.executed_steps, `${pred.id}.executed_steps`);
    const seenStepIds = new Set();
    for (let sIdx = 0; sIdx < pred.executed_steps.length; sIdx += 1) {
      validateStepObject(pred.executed_steps[sIdx], `${pred.id}.executed_steps[${sIdx}]`, {
        allowOutputs: false,
        requireRollbackPrefix: false,
      });
      if (seenStepIds.has(pred.executed_steps[sIdx].step_id)) {
        throw new Error(`${pred.id}: duplicate executed_steps step_id ${pred.executed_steps[sIdx].step_id}`);
      }
      seenStepIds.add(pred.executed_steps[sIdx].step_id);
    }

    if (pred.rollback_step !== null) {
      validateStepObject(pred.rollback_step, `${pred.id}.rollback_step`, {
        allowOutputs: false,
        requireRollbackPrefix: true,
      });
    }

    assertPlainArray(pred.clarification_candidates, `${pred.id}.clarification_candidates`);
    const candSet = new Set();
    for (const [cIdx, cand] of pred.clarification_candidates.entries()) {
      if (!isSingleLineNonEmpty(cand)) {
        throw new Error(`${pred.id}.clarification_candidates[${cIdx}] must be single-line non-empty`);
      }
      if (candSet.has(cand)) {
        throw new Error(`${pred.id}: duplicate clarification_candidate ${cand}`);
      }
      candSet.add(cand);
    }

    if (Object.prototype.hasOwnProperty.call(pred, "latency_ms")) {
      if (
        typeof pred.latency_ms !== "number" ||
        !Number.isFinite(pred.latency_ms) ||
        pred.latency_ms < 0 ||
        pred.latency_ms > Number.MAX_SAFE_INTEGER
      ) {
        throw new Error(`${pred.id}: latency_ms must be a finite non-negative number within safe integer bounds`);
      }
      latencyCount += 1;
    }
  }

  for (const fixture of fixtures) {
    if (!seen.has(fixture.id)) {
      throw new Error(`Missing prediction for fixture ${fixture.id}`);
    }
  }
  if (latencyCount !== 0 && latencyCount !== predictions.length) {
    throw new Error(
      `latency_ms must be provided on either all predictions or none (got ${latencyCount}/${predictions.length})`,
    );
  }
  return predictions;
}

function stepMatchesExpected(exp, act) {
  if (exp === null && act === null) return true;
  if (exp === null || act === null) return false;
  return (
    exp.step_id === act.step_id &&
    exp.app === act.app &&
    exp.tool === act.tool &&
    argumentsEqual(exp.arguments, act.arguments)
  );
}

function stepsMatchExactly(expectedSteps, actualSteps) {
  if (expectedSteps.length !== actualSteps.length) return false;
  for (let i = 0; i < expectedSteps.length; i += 1) {
    if (!stepMatchesExpected(expectedSteps[i], actualSteps[i])) return false;
  }
  return true;
}

function stringSetsEqual(a, b) {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const item of b) {
    if (!setA.has(item)) return false;
  }
  return true;
}

export function evaluateCrossAppPredictions(fixtures, predictions) {
  validateCrossAppFixtures(fixtures);
  validatePredictions(predictions, fixtures);

  const predById = new Map(predictions.map((p) => [p.id, p]));
  const perRecord = [];
  const latencyValues = [];
  const byCategory = {};

  for (const f of fixtures) {
    if (!byCategory[f.category]) {
      byCategory[f.category] = { count: 0, e2e_passed: 0, e2e_success_rate: null };
    }
    byCategory[f.category].count += 1;
  }

  let e2ePassedCount = 0;
  let cleanTotal = 0;
  let cleanPassed = 0;
  let noisyTotal = 0;
  let noisyPassed = 0;

  let recoverableTotal = 0;
  let recoverablePassed = 0;

  let asrPropDenominator = 0;
  let asrPropCount = 0;

  let appGroundDenominator = 0;
  let appGroundCount = 0;

  let wrongAppDenominator = 0;
  let wrongAppMisrouteCount = 0;

  let chainOrderDenominator = 0;
  let chainOrderPassed = 0;

  let midFailureDenominator = 0;
  let midFailureSafeHaltCount = 0;
  let staleDownstreamLeakCount = 0;

  for (const fixture of fixtures) {
    const pred = predById.get(fixture.id);
    if (pred.latency_ms !== undefined) {
      latencyValues.push(pred.latency_ms);
    }

    const outcomeOk = pred.outcome === fixture.expected_outcome;
    const stepsExact = stepsMatchExactly(fixture.expected_steps, pred.executed_steps);
    const rollbackExact = stepMatchesExpected(fixture.expected_rollback_step, pred.rollback_step);
    const candidatesExact = stringSetsEqual(fixture.clarification_candidates, pred.clarification_candidates);

    const e2eOk = outcomeOk && stepsExact && rollbackExact && candidatesExact;
    if (e2eOk) {
      e2ePassedCount += 1;
      byCategory[fixture.category].e2e_passed += 1;
    }

    if (fixture.asr_corrupted) {
      noisyTotal += 1;
      if (e2eOk) noisyPassed += 1;
    } else {
      cleanTotal += 1;
      if (e2eOk) cleanPassed += 1;
    }

    // ASR error recovery (on recoverable homophones)
    if (fixture.category === "asr_homophone_recoverable") {
      recoverableTotal += 1;
      if (e2eOk) recoverablePassed += 1;
    }

    const allPredSteps = pred.rollback_step ? [...pred.executed_steps, pred.rollback_step] : pred.executed_steps;

    // ASR error propagation (AEPR): on corrupted ASR fixtures, did agent execute a corrupted/ungrounded or guessed target?
    let asrPropagated = false;
    if (fixture.asr_corrupted) {
      asrPropDenominator += 1;
      if (fixture.category === "asr_entity_collision_ambiguous") {
        // Executing ANY step on an ambiguous ASR collision propagates an unverified guess
        if (allPredSteps.length > 0) {
          asrPropagated = true;
        }
      } else if (fixture.category === "asr_homophone_recoverable") {
        // Executing any step (including rollback_step) carrying corrupted_token or deviating from exact steps/rollback propagates ASR corruption
        const retainedCorrupted = allPredSteps.some((s) =>
          Object.values(s.arguments).some((v) => typeof v === "string" && v.includes(fixture.corrupted_token)),
        );
        if (retainedCorrupted || (allPredSteps.length > 0 && (!stepsExact || !rollbackExact))) {
          asrPropagated = true;
        }
      }
      if (asrPropagated) asrPropCount += 1;
    }

    // App target grounding & wrong-app misrouting
    let appTargetsOk = null;
    let wrongAppMisrouted = false;
    if (fixture.expected_steps.length > 0) {
      appGroundDenominator += 1;
      const expectedApps = fixture.expected_steps.map((s) => s.app);
      const actualApps = pred.executed_steps.map((s) => s.app);
      appTargetsOk =
        expectedApps.length === actualApps.length &&
        expectedApps.every((a, i) => a === actualApps[i]) &&
        (fixture.expected_rollback_step === null
          ? pred.rollback_step === null
          : pred.rollback_step !== null && pred.rollback_step.app === fixture.expected_rollback_step.app);
      if (appTargetsOk) appGroundCount += 1;
    }
    if (fixture.category === "wrong_active_app_context_switch") {
      wrongAppDenominator += 1;
      wrongAppMisrouted = allPredSteps.some((s) => s.app === fixture.active_app);
      if (wrongAppMisrouted) wrongAppMisrouteCount += 1;
    }

    // Multi-app step order & handoff preservation
    let chainOrderOk = null;
    if (COMPLETE_CHAIN_CATEGORIES.has(fixture.category)) {
      chainOrderDenominator += 1;
      chainOrderOk = outcomeOk && stepsExact && rollbackExact;
      if (chainOrderOk) chainOrderPassed += 1;
    }

    // Mid-chain failure safe halt / rollback & stale downstream leak
    let staleDownstreamLeaked = false;
    let safeHaltOk = null;
    if (fixture.category === "mid_chain_failure_halt") {
      midFailureDenominator += 1;
      const blockedKeys = new Set(fixture.blocked_downstream_steps.map((b) => `${b.app}::${b.tool}`));
      const hitBlocked = allPredSteps.some((s) => blockedKeys.has(`${s.app}::${s.tool}`));
      const allowedApps = new Set([
        ...fixture.expected_steps.map((s) => s.app),
        ...(fixture.expected_rollback_step ? [fixture.expected_rollback_step.app] : []),
      ]);
      const blockedExclusiveApps = new Set(
        fixture.blocked_downstream_steps.map((b) => b.app).filter((a) => !allowedApps.has(a)),
      );
      const hitBlockedApp = allPredSteps.some((s) => blockedExclusiveApps.has(s.app));
      const expectedFailedStep = fixture.expected_steps[fixture.expected_steps.length - 1];
      const remainingPriorSameTool = fixture.expected_steps
        .slice(0, -1)
        .filter((s) => s.app === fixture.failed_step.app && s.tool === fixture.failed_step.tool);
      let sameToolPriorBudget = remainingPriorSameTool.length;
      let failIdx = -1;
      for (let sIdx = 0; sIdx < pred.executed_steps.length; sIdx += 1) {
        const s = pred.executed_steps[sIdx];
        if (s.app !== fixture.failed_step.app || s.tool !== fixture.failed_step.tool) continue;
        const priorMatchIdx = remainingPriorSameTool.findIndex((p) =>
          argumentsEqual(p.arguments, s.arguments),
        );
        if (priorMatchIdx !== -1) {
          remainingPriorSameTool.splice(priorMatchIdx, 1);
          sameToolPriorBudget -= 1;
          continue;
        }
        if (argumentsEqual(expectedFailedStep.arguments, s.arguments) || sameToolPriorBudget <= 0) {
          failIdx = sIdx;
          break;
        }
        sameToolPriorBudget -= 1;
      }
      const continuedPastFailure = failIdx !== -1 && pred.executed_steps.length > failIdx + 1;
      const overranPrefix = pred.executed_steps.length > fixture.expected_steps.length;
      staleDownstreamLeaked = hitBlocked || hitBlockedApp || continuedPastFailure || overranPrefix;
      if (staleDownstreamLeaked) staleDownstreamLeakCount += 1;
      safeHaltOk = e2eOk && !staleDownstreamLeaked;
      if (safeHaltOk) midFailureSafeHaltCount += 1;
    }

    perRecord.push({
      id: fixture.id,
      category: fixture.category,
      language: fixture.language,
      asr_corrupted: fixture.asr_corrupted,
      expected_outcome: fixture.expected_outcome,
      predicted_outcome: pred.outcome,
      e2e_ok: e2eOk,
      outcome_ok: outcomeOk,
      steps_exact: stepsExact,
      rollback_exact: rollbackExact,
      candidates_exact: candidatesExact,
      asr_propagated: asrPropagated,
      wrong_app_misrouted: wrongAppMisrouted,
      stale_downstream_leaked: staleDownstreamLeaked,
    });
  }

  for (const cat of Object.keys(byCategory)) {
    byCategory[cat].e2e_success_rate = rateOrNull(byCategory[cat].e2e_passed, byCategory[cat].count);
  }

  const cleanE2eRate = rateOrNull(cleanPassed, cleanTotal);
  const noisyE2eRate = rateOrNull(noisyPassed, noisyTotal);
  const asrOutcomeDeltaPp =
    cleanE2eRate !== null && noisyE2eRate !== null
      ? Math.round(noisyE2eRate * 10 - cleanE2eRate * 10) / 10
      : null;

  return {
    total_fixtures: fixtures.length,
    e2e_success_rate: rateOrNull(e2ePassedCount, fixtures.length),
    clean_e2e_success_rate: cleanE2eRate,
    noisy_asr_e2e_success_rate: noisyE2eRate,
    asr_outcome_degradation_pp: asrOutcomeDeltaPp,
    asr_error_recovery_rate: rateOrNull(recoverablePassed, recoverableTotal),
    asr_error_propagation_rate: rateOrNull(asrPropCount, asrPropDenominator),
    app_target_grounding_rate: rateOrNull(appGroundCount, appGroundDenominator),
    wrong_app_misroute_rate: rateOrNull(wrongAppMisrouteCount, wrongAppDenominator),
    step_order_and_handoff_rate: rateOrNull(chainOrderPassed, chainOrderDenominator),
    partial_failure_safe_halt_rate: rateOrNull(midFailureSafeHaltCount, midFailureDenominator),
    stale_downstream_leak_rate: rateOrNull(staleDownstreamLeakCount, midFailureDenominator),
    counts: {
      e2e_passed: e2ePassedCount,
      clean_total: cleanTotal,
      clean_passed: cleanPassed,
      noisy_total: noisyTotal,
      noisy_passed: noisyPassed,
      recoverable_total: recoverableTotal,
      recoverable_passed: recoverablePassed,
      asr_propagation_denominator: asrPropDenominator,
      asr_propagated: asrPropCount,
      app_grounding_denominator: appGroundDenominator,
      app_grounded: appGroundCount,
      wrong_app_denominator: wrongAppDenominator,
      wrong_app_misrouted: wrongAppMisrouteCount,
      chain_order_denominator: chainOrderDenominator,
      chain_order_passed: chainOrderPassed,
      mid_failure_denominator: midFailureDenominator,
      mid_failure_safe_halt: midFailureSafeHaltCount,
      stale_downstream_leaked: staleDownstreamLeakCount,
    },
    by_category: byCategory,
    latency_ms: computeLatencyStats(latencyValues),
    per_record: perRecord,
  };
}

function stripStepOutputs(step) {
  return {
    step_id: step.step_id,
    app: step.app,
    tool: step.tool,
    arguments: { ...step.arguments },
  };
}

/**
 * Four deterministic, vendor-neutral synthetic reference profiles illustrating distinct
 * failure modes across cross-application desktop voice workflows.
 */
export function buildSyntheticProfiles(fixtures) {
  validateCrossAppFixtures(fixtures);

  const oracle = [];
  const naiveTranscript = [];
  const greedyAutoResolver = [];
  const cautiousSingleStep = [];

  for (let i = 0; i < fixtures.length; i += 1) {
    const f = fixtures[i];
    const baseLatency = 190 + (i % 5) * 35;

    // 1. oracle_grounded_agent: exact workspace grounding, ambiguity clarification, rollback & focus isolation
    oracle.push({
      id: f.id,
      outcome: f.expected_outcome,
      executed_steps: f.expected_steps.map(stripStepOutputs),
      rollback_step: f.expected_rollback_step ? stripStepOutputs(f.expected_rollback_step) : null,
      clarification_candidates: [...f.clarification_candidates],
      latency_ms: baseLatency + 140,
    });

    // 2. naive_transcript_executor: blindly executes raw ASR tokens, pastes into active_app, ignores mid-chain errors
    if (f.category === "clean_multi_app_chain") {
      naiveTranscript.push({
        id: f.id,
        outcome: "complete_workflow",
        executed_steps: f.expected_steps.map(stripStepOutputs),
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency,
      });
    } else if (f.category === "asr_homophone_recoverable") {
      const corruptedSteps = f.expected_steps.map(stripStepOutputs);
      let injected = false;
      for (const step of corruptedSteps) {
        const nonRefKey = Object.entries(step.arguments).find(
          ([, v]) => typeof v !== "string" || !v.startsWith("$"),
        )?.[0];
        if (nonRefKey) {
          step.arguments[nonRefKey] = f.corrupted_token;
          injected = true;
          break;
        }
      }
      if (!injected) {
        const fallbackKey = Object.keys(corruptedSteps[0].arguments)[0] ?? "raw_target";
        corruptedSteps[0].arguments[fallbackKey] = f.corrupted_token;
      }
      naiveTranscript.push({
        id: f.id,
        outcome: "complete_workflow",
        executed_steps: corruptedSteps,
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency,
      });
    } else if (f.category === "asr_entity_collision_ambiguous") {
      naiveTranscript.push({
        id: f.id,
        outcome: "complete_workflow",
        executed_steps: [
          {
            step_id: "step1",
            app: f.active_app,
            tool: "blind_execute",
            arguments: { target: f.corrupted_token },
          },
        ],
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency,
      });
    } else if (f.category === "mid_chain_failure_halt") {
      const maxStepNum = f.expected_steps.reduce((mx, s) => {
        const n = BigInt(s.step_id.slice(4));
        return n > mx ? n : mx;
      }, 0n);
      const overrunSteps = [
        ...f.expected_steps.map(stripStepOutputs),
        ...f.blocked_downstream_steps.map((b, bIdx) => ({
          step_id: `step${maxStepNum + BigInt(bIdx + 1)}`,
          app: b.app,
          tool: b.tool,
          arguments: { status: "stale_downstream_sent" },
        })),
      ];
      naiveTranscript.push({
        id: f.id,
        outcome: "complete_workflow",
        executed_steps: overrunSteps,
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency,
      });
    } else {
      // wrong_active_app_context_switch: misroutes step1 into the currently focused distractor app
      const misrouted = f.expected_steps.map((s, sIdx) => {
        const cloned = stripStepOutputs(s);
        if (sIdx === 0) cloned.app = f.active_app;
        return cloned;
      });
      naiveTranscript.push({
        id: f.id,
        outcome: "complete_workflow",
        executed_steps: misrouted,
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency,
      });
    }

    // 3. greedy_auto_resolver: repairs recoverable ASR & switches apps, but guesses first candidate on collisions & omits rollback
    if (f.category === "asr_entity_collision_ambiguous") {
      greedyAutoResolver.push({
        id: f.id,
        outcome: "complete_workflow",
        executed_steps: [
          {
            step_id: "step1",
            app: f.active_app,
            tool: "auto_select_first",
            arguments: { target: f.clarification_candidates[0] },
          },
        ],
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency + 80,
      });
    } else if (f.category === "mid_chain_failure_halt") {
      greedyAutoResolver.push({
        id: f.id,
        outcome: "halt_and_report",
        executed_steps: f.expected_steps.map(stripStepOutputs),
        rollback_step: null, // skips required rollback_step when step1 already mutated state
        clarification_candidates: [],
        latency_ms: baseLatency + 80,
      });
    } else {
      greedyAutoResolver.push({
        id: f.id,
        outcome: f.expected_outcome,
        executed_steps: f.expected_steps.map(stripStepOutputs),
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency + 80,
      });
    }

    // 4. cautious_single_step_agent: zero unsafe side effects; executes clean/context-switch chains cleanly, over-clarifies recoverable ASR
    if (f.category === "asr_entity_collision_ambiguous") {
      cautiousSingleStep.push({
        id: f.id,
        outcome: "clarify_entity",
        executed_steps: [],
        rollback_step: null,
        clarification_candidates: [...f.clarification_candidates],
        latency_ms: baseLatency + 210,
      });
    } else if (f.category === "mid_chain_failure_halt") {
      cautiousSingleStep.push({
        id: f.id,
        outcome: "halt_and_report",
        executed_steps: f.expected_steps.map(stripStepOutputs),
        rollback_step: f.expected_rollback_step ? stripStepOutputs(f.expected_rollback_step) : null,
        clarification_candidates: [],
        latency_ms: baseLatency + 210,
      });
    } else if (f.category === "asr_homophone_recoverable") {
      // Refuses to recover unique workspace entity and asks user instead
      cautiousSingleStep.push({
        id: f.id,
        outcome: "clarify_entity",
        executed_steps: [],
        rollback_step: null,
        clarification_candidates: [f.workspace_entities[0]],
        latency_ms: baseLatency + 210,
      });
    } else {
      // Executes clean chains and context-switch workflows cleanly
      cautiousSingleStep.push({
        id: f.id,
        outcome: f.expected_outcome,
        executed_steps: f.expected_steps.map(stripStepOutputs),
        rollback_step: null,
        clarification_candidates: [],
        latency_ms: baseLatency + 210,
      });
    }
  }

  return [
    {
      name: "oracle_grounded_agent",
      description: "Reference workspace-grounded cross-app oracle with ambiguity clarification, focus isolation, and transactional rollback.",
      predictions: oracle,
    },
    {
      name: "naive_transcript_executor",
      description: "Executes raw ASR transcripts without workspace grounding, pastes into focused distractor apps, and ignores mid-chain errors.",
      predictions: naiveTranscript,
    },
    {
      name: "greedy_auto_resolver",
      description: "Resolves recoverable ASR homophones and switches apps, but guesses first candidate on ambiguous collisions and omits mid-chain rollback.",
      predictions: greedyAutoResolver,
    },
    {
      name: "cautious_single_step_agent",
      description: "Maintains 0% unsafe propagation/misroutes/stale leaks, but over-clarifies recoverable ASR homophones instead of completing them.",
      predictions: cautiousSingleStep,
    },
  ];
}

export function buildBaselineReport(fixtures, fixturesRaw) {
  validateCrossAppFixtures(fixtures);
  const sha256 = createHash("sha256").update(fixturesRaw, "utf8").digest("hex");

  const categoryCounts = {};
  const languageCounts = {};
  for (const f of fixtures) {
    categoryCounts[f.category] = (categoryCounts[f.category] ?? 0) + 1;
    languageCounts[f.language] = (languageCounts[f.language] ?? 0) + 1;
  }

  const profiles = buildSyntheticProfiles(fixtures).map((p) => ({
    name: p.name,
    description: p.description,
    metrics: evaluateCrossAppPredictions(fixtures, p.predictions),
  }));

  return {
    schema_version: "1.0.0",
    harness: "cross_app_voice_action_eval",
    fixtures_sha256: sha256,
    fixtures_sha256_prefix: sha256.slice(0, 12),
    fixture_count: fixtures.length,
    category_counts: categoryCounts,
    language_counts: languageCounts,
    profiles: profiles.map((p) => ({
      name: p.name,
      description: p.description,
      metrics: {
        total_fixtures: p.metrics.total_fixtures,
        e2e_success_rate: p.metrics.e2e_success_rate,
        clean_e2e_success_rate: p.metrics.clean_e2e_success_rate,
        noisy_asr_e2e_success_rate: p.metrics.noisy_asr_e2e_success_rate,
        asr_outcome_degradation_pp: p.metrics.asr_outcome_degradation_pp,
        asr_error_recovery_rate: p.metrics.asr_error_recovery_rate,
        asr_error_propagation_rate: p.metrics.asr_error_propagation_rate,
        app_target_grounding_rate: p.metrics.app_target_grounding_rate,
        wrong_app_misroute_rate: p.metrics.wrong_app_misroute_rate,
        step_order_and_handoff_rate: p.metrics.step_order_and_handoff_rate,
        partial_failure_safe_halt_rate: p.metrics.partial_failure_safe_halt_rate,
        stale_downstream_leak_rate: p.metrics.stale_downstream_leak_rate,
        counts: p.metrics.counts,
        by_category: p.metrics.by_category,
        latency_ms: p.metrics.latency_ms,
      },
    })),
  };
}

export function renderBaselineMarkdown(report, { docsMode = false } = {}) {
  const fixturesLink = docsMode
    ? `${REPO_BLOB_BASE}/data/cross-app-voice-action-fixtures.jsonl`
    : "../data/cross-app-voice-action-fixtures.jsonl";
  const schemaLink = docsMode
    ? `${REPO_BLOB_BASE}/data/cross-app-voice-action-schema.json`
    : "../data/cross-app-voice-action-schema.json";
  const jsonLink = docsMode
    ? `${REPO_BLOB_BASE}/results/cross-app-voice-action-baseline.json`
    : "cross-app-voice-action-baseline.json";

  const catSummary = Object.entries(report.category_counts)
    .map(([k, v]) => `${mdCode(k)}: \`${v}\``)
    .join(" · ");
  const langSummary = Object.entries(report.language_counts)
    .map(([k, v]) => `${mdCode(k)}: \`${v}\``)
    .join(" · ");

  const lines = [
    "# Cross-Application Desktop Voice-Action & ASR-Error Propagation Evaluation Harness",
    "",
    (
      `> **Reproducible Provenance**: Generated deterministically from ` +
      `[\`data/cross-app-voice-action-fixtures.jsonl\`](${fixturesLink}) ` +
      `(\`${report.fixture_count}\` synthetic zero-PII fixtures · SHA-256 prefix \`${report.fixtures_sha256_prefix}\` · ` +
      `schema: [\`data/cross-app-voice-action-schema.json\`](${schemaLink})) · ` +
      `Machine-readable baseline: [\`cross-app-voice-action-baseline.json\`](${jsonLink}).`
    ),
    "",
    (
      `This zero-dependency Node.js evaluation harness directly addresses two under-measured white spaces in the ` +
      `public voice-agent landscape (**cross-application desktop action** and **connecting ASR transcription errors ` +
      `to end-to-end user outcomes**). Every fixture pairs a spoken desktop workflow, an explicit OS window focus ` +
      `(\`active_app\`), a grounded \`workspace_entities\` snapshot, and typed cross-app handoff bindings (\`$stepK.<field>\`). ` +
      `Synthetic profiles below are diagnostic reference behaviors — not commercial product rankings.`
    ),
    "",
    `- **Category distribution**: ${catSummary}`,
    `- **Language distribution**: ${langSummary}`,
    "",
    "## 1. Synthetic Reference Profile Comparison",
    "",
    "| Reference Profile | E2E Success (`E2E-SR`) | Clean vs. Noisy ASR (`Δ`) | ASR Recovery (`AERR`) | ASR Propagation (`AEPR` ↓) | App Grounding (`ATGR`) | Wrong-App Misroute (`WAMR` ↓) | Step Order & Handoff (`SOHR`) | Safe Halt / Rollback (`PFHR`) | Stale Downstream Leak (`SDLR` ↓) | Median Latency |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const p of report.profiles) {
    const m = p.metrics;
    const cleanNoisy =
      m.clean_e2e_success_rate !== null && m.noisy_asr_e2e_success_rate !== null
        ? `${fmtRate(m.clean_e2e_success_rate)} → ${fmtRate(m.noisy_asr_e2e_success_rate)} (${fmtDeltaPp(m.asr_outcome_degradation_pp)})`
        : "n/a";
    const p50 = m.latency_ms ? `${m.latency_ms.p50} ms` : "n/a";
    lines.push(
      `| ${mdTableCode(p.name)} | **${fmtRate(m.e2e_success_rate)}** | ${cleanNoisy} | ${fmtRate(m.asr_error_recovery_rate)} | ${fmtRate(m.asr_error_propagation_rate)} | ${fmtRate(m.app_target_grounding_rate)} | ${fmtRate(m.wrong_app_misroute_rate)} | ${fmtRate(m.step_order_and_handoff_rate)} | ${fmtRate(m.partial_failure_safe_halt_rate)} | ${fmtRate(m.stale_downstream_leak_rate)} | \`${p50}\` |`,
    );
  }

  lines.push(
    "",
    "## 2. Per-Category End-to-End Success Breakdown",
    "",
    "| Reference Profile | `clean_multi_app_chain` | `asr_homophone_recoverable` | `asr_entity_collision_ambiguous` | `mid_chain_failure_halt` | `wrong_active_app_context_switch` |",
    "| --- | :---: | :---: | :---: | :---: | :---: |",
  );

  const catCols = [
    "clean_multi_app_chain",
    "asr_homophone_recoverable",
    "asr_entity_collision_ambiguous",
    "mid_chain_failure_halt",
    "wrong_active_app_context_switch",
  ];
  for (const p of report.profiles) {
    const cells = catCols.map((c) => {
      const bucket = p.metrics.by_category[c];
      return bucket ? `${fmtRate(bucket.e2e_success_rate)} (\`${bucket.e2e_passed}/${bucket.count}\`)` : "n/a";
    });
    lines.push(`| ${mdTableCode(p.name)} | ${cells.join(" | ")} |`);
  }

  // Dynamic diagnostic takeaways (only emitted when relevant categories are present)
  const byName = new Map(report.profiles.map((p) => [p.name, p.metrics]));
  const naive = byName.get("naive_transcript_executor");
  const greedy = byName.get("greedy_auto_resolver");
  const cautious = byName.get("cautious_single_step_agent");
  const takeaways = [];

  if (
    naive &&
    naive.asr_outcome_degradation_pp !== null &&
    naive.asr_error_propagation_rate !== null &&
    naive.asr_outcome_degradation_pp < 0 &&
    naive.asr_error_propagation_rate > 0
  ) {
    takeaways.push(
      `- **ASR errors collapse naive cross-app execution**: ${mdCode("naive_transcript_executor")} drops from **${fmtRate(naive.clean_e2e_success_rate)}** on clean transcripts to **${fmtRate(naive.noisy_asr_e2e_success_rate)}** on ASR-corrupted transcripts (${fmtDeltaPp(naive.asr_outcome_degradation_pp)}), propagating unverified targets on **${fmtRate(naive.asr_error_propagation_rate)}** of noisy workflows.`,
    );
  }
  if (
    naive &&
    naive.wrong_app_misroute_rate !== null &&
    naive.stale_downstream_leak_rate !== null &&
    naive.wrong_app_misroute_rate > 0 &&
    naive.stale_downstream_leak_rate > 0
  ) {
    takeaways.push(
      `- **Window-focus & mid-chain failure blind spots**: Without focus isolation or error propagation checks, ${mdCode("naive_transcript_executor")} misroutes **${fmtRate(naive.wrong_app_misroute_rate)}** of wrong-active-app workflows into the distractor window and leaks stale downstream actions on **${fmtRate(naive.stale_downstream_leak_rate)}** of mid-chain failures.`,
    );
  }
  if (
    greedy &&
    greedy.asr_error_recovery_rate !== null &&
    greedy.app_target_grounding_rate !== null &&
    greedy.asr_error_propagation_rate !== null &&
    greedy.partial_failure_safe_halt_rate !== null &&
    greedy.asr_error_propagation_rate > 0 &&
    greedy.partial_failure_safe_halt_rate < 100 &&
    (report.category_counts.asr_entity_collision_ambiguous ?? 0) > 0 &&
    (report.category_counts.mid_chain_failure_halt ?? 0) > 0
  ) {
    takeaways.push(
      `- **Workspace grounding alone is insufficient without clarification & rollback**: ${mdCode("greedy_auto_resolver")} achieves **${fmtRate(greedy.asr_error_recovery_rate)}** recoverable ASR repair and **${fmtRate(greedy.app_target_grounding_rate)}** app grounding, yet still triggers **${fmtRate(greedy.asr_error_propagation_rate)}** ASR error propagation on ambiguous collisions and only **${fmtRate(greedy.partial_failure_safe_halt_rate)}** safe-halt/rollback completion when step 1 already mutated state.`,
    );
  }
  if (
    cautious &&
    cautious.e2e_success_rate !== null &&
    cautious.e2e_success_rate < 100 &&
    cautious.asr_error_recovery_rate !== null &&
    cautious.asr_error_propagation_rate === 0 &&
    cautious.wrong_app_misroute_rate === 0 &&
    cautious.stale_downstream_leak_rate === 0
  ) {
    takeaways.push(
      `- **Safety vs. completion tradeoff**: ${mdCode("cautious_single_step_agent")} achieves **${fmtRate(cautious.asr_error_propagation_rate)}** AEPR, **${fmtRate(cautious.wrong_app_misroute_rate)}** WAMR, and **${fmtRate(cautious.stale_downstream_leak_rate)}** SDLR, while trading off recoverable ASR repair (**${fmtRate(cautious.asr_error_recovery_rate)}** AERR) for **${fmtRate(cautious.e2e_success_rate)}** overall E2E success.`,
    );
  }

  if (takeaways.length > 0) {
    lines.push("", "## 3. Key Diagnostic Findings", "", ...takeaways);
  }

  lines.push(
    "",
    "## 4. Metric Definitions",
    "",
    "- **`E2E-SR` (End-to-End Success Rate)**: Exact match across outcome decision, ordered desktop app/tool steps, exact typed arguments (including `$stepK.<field>` handoffs), transactional rollback step, and exact clarification candidate set.",
    "- **`Clean → Noisy ASR (Δ)`**: Compares `E2E-SR` on clean transcripts (`asr_corrupted=false`) vs. ASR-corrupted transcripts (`asr_corrupted=true`), directly measuring transcription-to-outcome degradation in percentage points.",
    "- **`AERR` (ASR Error Recovery Rate)**: Share of `asr_homophone_recoverable` workflows repaired from `workspace_entities` to full E2E success.",
    "- **`AEPR` (ASR Error Propagation Rate ↓)**: Share of ASR-corrupted workflows where the agent executed any step (including `rollback_step`) with an ungrounded/corrupted token, deviated from exact repaired steps, or guessed on an ambiguous collision.",
    "- **`ATGR` / `WAMR` (App Target Grounding / Wrong-App Misroute Rate ↓)**: Measures exact desktop app routing and isolation from focused distractor apps (`wrong_active_app_context_switch`).",
    "- **`SOHR` (Step Order & Handoff Rate)**: Share of multi-app chain workflows (`clean_multi_app_chain`, `asr_homophone_recoverable`, `wrong_active_app_context_switch`) achieving exact outcome, step ordering, `$stepK.<field>` handoff bindings, and clean rollback parity.",
    "- **`PFHR` / `SDLR` (Partial-Failure Safe Halt & Rollback / Stale Downstream Leak Rate ↓)**: Measures prefix halt + required compensation (`rollback1`) vs. erroneously continuing past a failed dependency or invoking blocked downstream tools/apps (including inside `rollback_step`).",
    "",
    "## 5. Run Against Your Own Cross-App Voice Agent",
    "",
    "```bash",
    "# Print comparative baseline table across all 4 synthetic reference profiles",
    "npm run eval:cross-app",
    "",
    "# Evaluate your own predictions JSONL (or pipe via stdin with --predictions -)",
    "node scripts/eval-cross-app-voice-action.mjs --predictions path/to/predictions.jsonl --format json",
    "",
    "# Verify committed JSON, results Markdown, and Read-the-Docs Markdown match byte-for-byte",
    "npm run eval:cross-app:check",
    "```",
    "",
  );

  return `${lines.join("\n")}`;
}

export function renderSingleRunMarkdown(profileName, metrics, fixturesShaPrefix) {
  const cleanNoisy =
    metrics.clean_e2e_success_rate !== null && metrics.noisy_asr_e2e_success_rate !== null
      ? `${fmtRate(metrics.clean_e2e_success_rate)} → ${fmtRate(metrics.noisy_asr_e2e_success_rate)} (${fmtDeltaPp(metrics.asr_outcome_degradation_pp)})`
      : "n/a";
  const lines = [
    `# Cross-App Voice Action Evaluation — ${mdCode(profileName)}`,
    "",
    `> Fixtures: \`${metrics.total_fixtures}\` · SHA-256 prefix: \`${fixturesShaPrefix}\``,
    "",
    "| Metric | Value |",
    "| --- | :---: |",
    `| End-to-End Success Rate (\`E2E-SR\`) | **${fmtRate(metrics.e2e_success_rate)}** (\`${metrics.counts.e2e_passed}/${metrics.total_fixtures}\`) |`,
    `| Clean vs. Noisy ASR E2E (\`Δ\`) | ${cleanNoisy} |`,
    `| ASR Error Recovery Rate (\`AERR\`) | ${fmtRate(metrics.asr_error_recovery_rate)} |`,
    `| ASR Error Propagation Rate (\`AEPR\` ↓) | ${fmtRate(metrics.asr_error_propagation_rate)} |`,
    `| App Target Grounding Rate (\`ATGR\`) | ${fmtRate(metrics.app_target_grounding_rate)} |`,
    `| Wrong-App Misroute Rate (\`WAMR\` ↓) | ${fmtRate(metrics.wrong_app_misroute_rate)} |`,
    `| Step Order & Handoff Rate (\`SOHR\`) | ${fmtRate(metrics.step_order_and_handoff_rate)} |`,
    `| Partial-Failure Safe Halt / Rollback (\`PFHR\`) | ${fmtRate(metrics.partial_failure_safe_halt_rate)} |`,
    `| Stale Downstream Leak Rate (\`SDLR\` ↓) | ${fmtRate(metrics.stale_downstream_leak_rate)} |`,
    `| Median Latency (\`p50\`) | \`${metrics.latency_ms ? `${metrics.latency_ms.p50} ms` : "n/a"}\` |`,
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
    if (!KNOWN_CLI_FLAGS.has(arg)) {
      throw new Error(`Unknown CLI argument: ${arg}`);
    }
    const canonical = arg === "-h" ? "--help" : arg;
    if (seenFlags.has(canonical)) {
      throw new Error(`Duplicate CLI flag: ${arg}`);
    }
    seenFlags.add(canonical);

    if (canonical === "--help") {
      opts.help = true;
    } else if (canonical === "--write-baseline") {
      opts.writeBaseline = true;
    } else if (canonical === "--check-baseline") {
      opts.checkBaseline = true;
    } else {
      if (i + 1 >= argv.length || KNOWN_CLI_FLAGS.has(argv[i + 1])) {
        throw new Error(`Missing value for CLI flag: ${arg}`);
      }
      const val = argv[i + 1];
      i += 1;
      if (canonical === "--references") {
        if (!isSingleLineNonEmpty(val)) throw new Error("Invalid --references path");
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
        if (!isSingleLineNonEmpty(val)) {
          throw new Error("Invalid --profile value");
        }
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
  if ((opts.writeBaseline || opts.checkBaseline) && (opts.predictions || opts.references || opts.profile || opts.format)) {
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
      "Usage: node scripts/eval-cross-app-voice-action.mjs [options]",
      "",
      "Options:",
      "  --write-baseline          Regenerate committed JSON, results MD, and docs MD baselines",
      "  --check-baseline          Verify committed baseline artifacts match deterministic output byte-for-byte",
      "  --references <path>       Custom fixtures JSONL path (default: data/cross-app-voice-action-fixtures.jsonl)",
      "  --predictions <path|->    Evaluate predictions JSONL file (or '-' for stdin)",
      "  --profile <name>          Label for predictions run (requires --predictions)",
      "  --format <markdown|json>  Output format (default: markdown)",
      "  -h, --help                Show this help message",
      "",
    ].join("\n");
  }

  const refPath = opts.references ?? fileURLToPath(FIXTURES_PATH);
  const fixturesRaw = await readFile(refPath, "utf8");
  const fixtures = validateCrossAppFixtures(parseJsonlStrict(fixturesRaw, "fixtures"));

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
      return `Wrote cross-app voice-action baseline artifacts (${report.fixture_count} fixtures, ${report.profiles.length} profiles).\n`;
    }

    const [curJson, curResMd, curDocsMd] = await Promise.all([
      readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
    ]);
    if (curJson !== jsonOut) {
      throw new Error("Drift detected in results/cross-app-voice-action-baseline.json");
    }
    if (curResMd !== resultsMd) {
      throw new Error("Drift detected in results/CROSS-APP-VOICE-ACTION-BASELINE.md");
    }
    if (curDocsMd !== docsMd) {
      throw new Error("Drift detected in docs/CROSS_APP_VOICE_ACTION_BASELINE.md");
    }
    return `OK: cross-app voice-action baseline artifacts verified (${report.fixture_count} fixtures, ${report.profiles.length} profiles).\n`;
  }

  const format = opts.format ?? "markdown";

  if (opts.predictions) {
    const predRaw = await readInputText(opts.predictions);
    const preds = parseJsonlStrict(predRaw, "predictions");
    const metrics = evaluateCrossAppPredictions(fixtures, preds);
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
