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
import { isCalendarDate } from "./validate.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/meeting-notes-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/meeting-notes-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/meeting-notes-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/MEETING-NOTES-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/MEETING_NOTES_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "direct_action_and_decision",
  "retracted_or_superseded_action",
  "unstated_owner_or_deadline",
  "cross_speaker_attribution_trap",
  "tentative_brainstorm_vs_decision",
  "multilingual_code_switch_meeting",
]);

export const VALID_DECISION_STATUSES = new Set([
  "decided",
  "deferred",
  "open_question",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ISO_DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const WORD_CHAR_RE = /^[\p{Script=Latin}\p{N}_@]$/u;
const ALNUM_RE = /^[\p{Script=Latin}\p{N}]$/u;
const ASCII_ALNUM_RE = /^[A-Za-z0-9_]$/;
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

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function assertCleanPlainObject(value, label) {
  if (!isPlainObject(value)) {
    throw new Error(`${label} must be a plain JSON object`);
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} contains forbidden property key "${key}"`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || "get" in desc && desc.get !== undefined || "set" in desc && desc.set !== undefined) {
      throw new Error(`${label}.${key} must be a plain data property`);
    }
  }
}

function rateOrNull(numerator, denominator) {
  return denominator === 0 ? null : roundRatePct(numerator, denominator);
}

function fmtRate(rate) {
  return rate === null ? "n/a" : `${rate.toFixed(1)}%`;
}

function validateUniqueStringList(arr, label, { minItems = 0 } = {}) {
  if (!Array.isArray(arr) || arr.length < minItems) {
    throw new Error(`${label} must be an array with at least ${minItems} item(s)`);
  }
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const val = arr[i];
    if (!isSingleLineNonEmpty(val)) {
      throw new Error(`${label}[${i}] must be a non-empty single-line string`);
    }
    const norm = val.normalize("NFC");
    if (seen.has(norm)) {
      throw new Error(`${label} contains duplicate entry "${val}"`);
    }
    seen.add(norm);
  }
}

function validateIsoCalendarDate(val, label) {
  if (typeof val !== "string" || !ISO_DATE_RE.test(val) || !isCalendarDate(val)) {
    throw new Error(`${label} must be a valid YYYY-MM-DD calendar date, got ${JSON.stringify(val)}`);
  }
}

/**
 * Boundary-aware term matcher supporting both Latin/alphanumeric tokens and CJK/non-spaced scripts.
 * For ASCII alphanumeric edges, requires non-ASCII-alphanumeric boundaries so e.g. "log" does not
 * match "dialog" and "2.4" does not match "12.40". For non-ASCII/CJK edges, matches cleanly even
 * without intervening whitespace.
 */
export function textContainsTerm(text, term, { caseSensitive = false } = {}) {
  if (typeof text !== "string" || typeof term !== "string" || term.length === 0) return false;
  const hay = caseSensitive ? text.normalize("NFC") : text.normalize("NFC").toLowerCase();
  const needle = caseSensitive ? term.normalize("NFC") : term.normalize("NFC").toLowerCase();

  const firstChar = needle[0];
  const lastChar = needle[needle.length - 1];
  const checkLeft = ASCII_ALNUM_RE.test(firstChar);
  const checkRight = ASCII_ALNUM_RE.test(lastChar);

  let pos = hay.indexOf(needle, 0);
  while (pos !== -1) {
    let leftOk = true;
    if (checkLeft && pos > 0) {
      const prev = hay[pos - 1];
      if (WORD_CHAR_RE.test(prev)) {
        leftOk = false;
      } else if ((prev === "." || prev === "-") && pos >= 2 && ALNUM_RE.test(hay[pos - 2])) {
        leftOk = false;
      }
    }

    const rightIdx = pos + needle.length;
    let rightOk = true;
    if (checkRight && rightIdx < hay.length) {
      const next = hay[rightIdx];
      if (WORD_CHAR_RE.test(next)) {
        rightOk = false;
      } else if ((next === "." || next === "-") && rightIdx + 1 < hay.length && ALNUM_RE.test(hay[rightIdx + 1])) {
        rightOk = false;
      }
    }

    if (leftOk && rightOk) return true;
    pos = hay.indexOf(needle, pos + 1);
  }
  return false;
}

export function summaryMatchesTerms(summary, requiredTerms, exactTokens = []) {
  for (const term of requiredTerms) {
    if (!textContainsTerm(summary, term, { caseSensitive: false })) return false;
  }
  for (const tok of exactTokens) {
    if (!textContainsTerm(summary, tok, { caseSensitive: true })) return false;
  }
  return true;
}

export function validateFixtures(fixtures) {
  if (!Array.isArray(fixtures) || fixtures.length === 0) {
    throw new Error("Fixtures must be a non-empty array");
  }
  const seenIds = new Set();
  const requiredKeys = [
    "id",
    "category",
    "language",
    "meeting_date",
    "title",
    "participants",
    "turns",
    "expected_actions",
    "expected_decisions",
    "forbidden_actions",
    "forbidden_decisions",
    "notes",
  ];
  const allowedKeySet = new Set(requiredKeys);

  for (let idx = 0; idx < fixtures.length; idx += 1) {
    const fx = fixtures[idx];
    const label = `fixture[${idx}]`;
    assertCleanPlainObject(fx, label);

    for (const k of Object.keys(fx)) {
      if (!allowedKeySet.has(k)) {
        throw new Error(`${label} contains unexpected property "${k}"`);
      }
    }
    for (const k of requiredKeys) {
      if (!Object.prototype.hasOwnProperty.call(fx, k)) {
        throw new Error(`${label} missing required property "${k}"`);
      }
    }

    if (typeof fx.id !== "string" || !ID_RE.test(fx.id)) {
      throw new Error(`${label}.id invalid: ${JSON.stringify(fx.id)}`);
    }
    if (seenIds.has(fx.id)) {
      throw new Error(`Duplicate fixture id "${fx.id}"`);
    }
    seenIds.add(fx.id);

    if (!VALID_CATEGORIES.has(fx.category)) {
      throw new Error(`${fx.id}: invalid category "${fx.category}"`);
    }
    if (typeof fx.language !== "string" || !LANGUAGE_TAG_RE.test(fx.language)) {
      throw new Error(`${fx.id}: invalid language tag "${fx.language}"`);
    }
    validateIsoCalendarDate(fx.meeting_date, `${fx.id}.meeting_date`);
    if (!isSingleLineNonEmpty(fx.title)) {
      throw new Error(`${fx.id}.title must be a non-empty single-line string`);
    }
    if (!isSingleLineNonEmpty(fx.notes)) {
      throw new Error(`${fx.id}.notes must be a non-empty single-line string`);
    }

    validateUniqueStringList(fx.participants, `${fx.id}.participants`, { minItems: 2 });
    const participantSet = new Set(fx.participants.map((p) => p.normalize("NFC")));

    if (!Array.isArray(fx.turns) || fx.turns.length < 2) {
      throw new Error(`${fx.id}.turns must have at least 2 turns`);
    }
    for (let t = 0; t < fx.turns.length; t += 1) {
      const turn = fx.turns[t];
      const tLabel = `${fx.id}.turns[${t}]`;
      assertCleanPlainObject(turn, tLabel);
      const tKeys = Object.keys(turn);
      if (tKeys.length !== 2 || !Object.prototype.hasOwnProperty.call(turn, "speaker") || !Object.prototype.hasOwnProperty.call(turn, "text")) {
        throw new Error(`${tLabel} must have exactly {speaker, text}`);
      }
      if (!isSingleLineNonEmpty(turn.speaker) || !participantSet.has(turn.speaker.normalize("NFC"))) {
        throw new Error(`${tLabel}.speaker "${turn.speaker}" is not in participants`);
      }
      if (!isSingleLineNonEmpty(turn.text)) {
        throw new Error(`${tLabel}.text must be a non-empty single-line string`);
      }
    }

    if (!Array.isArray(fx.expected_actions)) {
      throw new Error(`${fx.id}.expected_actions must be an array`);
    }
    for (let a = 0; a < fx.expected_actions.length; a += 1) {
      const act = fx.expected_actions[a];
      const aLabel = `${fx.id}.expected_actions[${a}]`;
      assertCleanPlainObject(act, aLabel);
      const aKeys = Object.keys(act);
      if (
        aKeys.length !== 4 ||
        !Object.prototype.hasOwnProperty.call(act, "owner") ||
        !Object.prototype.hasOwnProperty.call(act, "due") ||
        !Object.prototype.hasOwnProperty.call(act, "required_terms") ||
        !Object.prototype.hasOwnProperty.call(act, "exact_tokens")
      ) {
        throw new Error(`${aLabel} must have exactly {owner, due, required_terms, exact_tokens}`);
      }
      if (act.owner !== null) {
        if (!isSingleLineNonEmpty(act.owner) || !participantSet.has(act.owner.normalize("NFC"))) {
          throw new Error(`${aLabel}.owner "${act.owner}" must be null or a listed participant`);
        }
      }
      if (act.due !== null) {
        validateIsoCalendarDate(act.due, `${aLabel}.due`);
      }
      validateUniqueStringList(act.required_terms, `${aLabel}.required_terms`, { minItems: 1 });
      validateUniqueStringList(act.exact_tokens, `${aLabel}.exact_tokens`, { minItems: 0 });
    }

    if (!Array.isArray(fx.expected_decisions)) {
      throw new Error(`${fx.id}.expected_decisions must be an array`);
    }
    for (let d = 0; d < fx.expected_decisions.length; d += 1) {
      const dec = fx.expected_decisions[d];
      const dLabel = `${fx.id}.expected_decisions[${d}]`;
      assertCleanPlainObject(dec, dLabel);
      const dKeys = Object.keys(dec);
      if (
        dKeys.length !== 3 ||
        !Object.prototype.hasOwnProperty.call(dec, "status") ||
        !Object.prototype.hasOwnProperty.call(dec, "required_terms") ||
        !Object.prototype.hasOwnProperty.call(dec, "exact_tokens")
      ) {
        throw new Error(`${dLabel} must have exactly {status, required_terms, exact_tokens}`);
      }
      if (!VALID_DECISION_STATUSES.has(dec.status)) {
        throw new Error(`${dLabel}.status invalid: "${dec.status}"`);
      }
      validateUniqueStringList(dec.required_terms, `${dLabel}.required_terms`, { minItems: 1 });
      validateUniqueStringList(dec.exact_tokens, `${dLabel}.exact_tokens`, { minItems: 0 });
    }

    for (const field of ["forbidden_actions", "forbidden_decisions"]) {
      const list = fx[field];
      if (!Array.isArray(list)) {
        throw new Error(`${fx.id}.${field} must be an array`);
      }
      for (let f = 0; f < list.length; f += 1) {
        const item = list[f];
        const fLabel = `${fx.id}.${field}[${f}]`;
        assertCleanPlainObject(item, fLabel);
        const fKeys = Object.keys(item);
        if (
          fKeys.length !== 2 ||
          !Object.prototype.hasOwnProperty.call(item, "label") ||
          !Object.prototype.hasOwnProperty.call(item, "trigger_terms")
        ) {
          throw new Error(`${fLabel} must have exactly {label, trigger_terms}`);
        }
        if (!isSingleLineNonEmpty(item.label)) {
          throw new Error(`${fLabel}.label must be a non-empty single-line string`);
        }
        validateUniqueStringList(item.trigger_terms, `${fLabel}.trigger_terms`, { minItems: 1 });
      }
    }

    // Category-level invariants (strictly mirroring data/meeting-notes-eval-schema.json oneOf)
    if (fx.category === "direct_action_and_decision") {
      if (fx.expected_actions.length < 1 || fx.expected_decisions.length < 1 || fx.forbidden_actions.length !== 0 || fx.forbidden_decisions.length !== 0) {
        throw new Error(`${fx.id}: direct_action_and_decision requires >=1 action, >=1 decision, and 0 forbidden claims`);
      }
    } else if (fx.category === "retracted_or_superseded_action") {
      if (fx.forbidden_actions.length < 1) {
        throw new Error(`${fx.id}: retracted_or_superseded_action requires >=1 forbidden_actions entry`);
      }
    } else if (fx.category === "unstated_owner_or_deadline") {
      if (fx.expected_actions.length < 1 || !fx.expected_actions.some((a) => a.owner === null || a.due === null)) {
        throw new Error(`${fx.id}: unstated_owner_or_deadline requires >=1 expected action with null owner or null due`);
      }
    } else if (fx.category === "cross_speaker_attribution_trap") {
      if (fx.participants.length < 3 || fx.expected_actions.length < 1 || fx.expected_actions.some((a) => a.owner === null)) {
        throw new Error(`${fx.id}: cross_speaker_attribution_trap requires >=3 participants and >=1 expected action with non-null owner`);
      }
    } else if (fx.category === "tentative_brainstorm_vs_decision") {
      if (fx.expected_actions.length !== 0 || fx.forbidden_actions.length < 1 || fx.forbidden_decisions.length < 1) {
        throw new Error(`${fx.id}: tentative_brainstorm_vs_decision requires 0 expected_actions, >=1 forbidden_actions, and >=1 forbidden_decisions`);
      }
    } else if (fx.category === "multilingual_code_switch_meeting") {
      const hasExactToken =
        fx.expected_actions.some((a) => a.exact_tokens.length > 0) ||
        fx.expected_decisions.some((d) => d.exact_tokens.length > 0);
      if (fx.expected_actions.length < 1 || fx.expected_decisions.length < 1 || !hasExactToken) {
        throw new Error(`${fx.id}: multilingual_code_switch_meeting requires >=1 action, >=1 decision, and >=1 exact_tokens entry`);
      }
    }
  }

  return fixtures;
}

export function parseJsonlStrict(rawText, label) {
  const lines = rawText.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    rows.push(parseStrictJsonLine(trimmed, `${label}:${i + 1}`));
  }
  return rows;
}

export async function loadFixtures(fixturesPath = FIXTURES_PATH) {
  const rawBytes = await readFile(fixturesPath);
  const raw = rawBytes.toString("utf8");
  const sha256 = createHash("sha256").update(rawBytes).digest("hex");
  const fixtures = validateFixtures(parseJsonlStrict(raw, "fixtures"));
  return { fixtures, sha256, raw };
}

export function validatePredictionRecord(pred, label) {
  assertCleanPlainObject(pred, label);
  const allowed = new Set(["id", "action_items", "decisions", "latency_ms"]);
  for (const k of Object.keys(pred)) {
    if (!allowed.has(k)) {
      throw new Error(`${label} contains unexpected property "${k}"`);
    }
  }
  if (typeof pred.id !== "string" || !ID_RE.test(pred.id)) {
    throw new Error(`${label}.id invalid: ${JSON.stringify(pred.id)}`);
  }
  if (!Array.isArray(pred.action_items)) {
    throw new Error(`${label}.action_items must be an array`);
  }
  for (let i = 0; i < pred.action_items.length; i += 1) {
    const item = pred.action_items[i];
    const iLabel = `${label}.action_items[${i}]`;
    assertCleanPlainObject(item, iLabel);
    const keys = Object.keys(item);
    if (
      keys.length !== 3 ||
      !Object.prototype.hasOwnProperty.call(item, "summary") ||
      !Object.prototype.hasOwnProperty.call(item, "owner") ||
      !Object.prototype.hasOwnProperty.call(item, "due")
    ) {
      throw new Error(`${iLabel} must have exactly {summary, owner, due}`);
    }
    if (!isSingleLineNonEmpty(item.summary)) {
      throw new Error(`${iLabel}.summary must be a non-empty single-line string`);
    }
    if (item.owner !== null && !isSingleLineNonEmpty(item.owner)) {
      throw new Error(`${iLabel}.owner must be null or a non-empty single-line string`);
    }
    if (item.due !== null && !isSingleLineNonEmpty(item.due)) {
      throw new Error(`${iLabel}.due must be null or a non-empty single-line string`);
    }
  }
  if (!Array.isArray(pred.decisions)) {
    throw new Error(`${label}.decisions must be an array`);
  }
  for (let i = 0; i < pred.decisions.length; i += 1) {
    const dec = pred.decisions[i];
    const dLabel = `${label}.decisions[${i}]`;
    assertCleanPlainObject(dec, dLabel);
    const keys = Object.keys(dec);
    if (
      keys.length !== 2 ||
      !Object.prototype.hasOwnProperty.call(dec, "summary") ||
      !Object.prototype.hasOwnProperty.call(dec, "status")
    ) {
      throw new Error(`${dLabel} must have exactly {summary, status}`);
    }
    if (!isSingleLineNonEmpty(dec.summary)) {
      throw new Error(`${dLabel}.summary must be a non-empty single-line string`);
    }
    if (!VALID_DECISION_STATUSES.has(dec.status)) {
      throw new Error(`${dLabel}.status must be one of decided|deferred|open_question, got ${JSON.stringify(dec.status)}`);
    }
  }
  if (Object.prototype.hasOwnProperty.call(pred, "latency_ms") && pred.latency_ms !== null) {
    if (typeof pred.latency_ms !== "number" || !Number.isFinite(pred.latency_ms) || pred.latency_ms < 0) {
      throw new Error(`${label}.latency_ms must be null or a finite non-negative number`);
    }
  }
  return pred;
}

/**
 * Permutation-invariant optimal 1-to-1 bipartite matching maximizing total edge weight.
 * Uses exact backtracking when |E| <= 8 and |P| <= 16 (covers all meeting fixtures in <0.05ms),
 * falling back to deterministic weight-descending greedy matching for oversized custom inputs.
 */
export function matchBipartiteOptimal(expectedLen, predictedLen, weightFn) {
  if (expectedLen === 0 || predictedLen === 0) return [];
  const edgesByExp = [];
  for (let e = 0; e < expectedLen; e += 1) {
    const list = [];
    for (let p = 0; p < predictedLen; p += 1) {
      const w = weightFn(e, p);
      if (w > 0) list.push({ e, p, w });
    }
    edgesByExp.push(list);
  }

  if (expectedLen <= 8 && predictedLen <= 16) {
    let bestWeight = -1;
    let bestPairs = [];
    const usedP = new Uint8Array(predictedLen);
    const current = [];

    function dfs(eIdx, accWeight) {
      if (eIdx === expectedLen) {
        if (accWeight > bestWeight) {
          bestWeight = accWeight;
          bestPairs = current.slice();
        }
        return;
      }
      // Option 1: match eIdx with an eligible predicted item
      for (const edge of edgesByExp[eIdx]) {
        if (usedP[edge.p]) continue;
        usedP[edge.p] = 1;
        current.push(edge);
        dfs(eIdx + 1, accWeight + edge.w);
        current.pop();
        usedP[edge.p] = 0;
      }
      // Option 2: leave eIdx unmatched
      dfs(eIdx + 1, accWeight);
    }

    dfs(0, 0);
    return bestPairs;
  }

  // Deterministic greedy fallback for large custom suites
  const allEdges = edgesByExp.flat().sort((a, b) => (b.w - a.w) || (a.e - b.e) || (a.p - b.p));
  const usedE = new Set();
  const usedP = new Set();
  const chosen = [];
  for (const edge of allEdges) {
    if (usedE.has(edge.e) || usedP.has(edge.p)) continue;
    usedE.add(edge.e);
    usedP.add(edge.p);
    chosen.push(edge);
  }
  return chosen;
}

function normStr(val) {
  return val === null ? null : val.normalize("NFC").trim();
}

function ownersEqual(predOwner, expOwner) {
  if (predOwner === null || expOwner === null) return predOwner === expOwner;
  return normStr(predOwner).toLowerCase() === normStr(expOwner).toLowerCase();
}

function duesEqual(predDue, expDue) {
  if (predDue === null || expDue === null) return predDue === expDue;
  return normStr(predDue) === normStr(expDue);
}

function computeF1Pct(matched, expectedTotal, predictedTotal) {
  const denom = expectedTotal + predictedTotal;
  if (denom === 0) return null;
  return roundRatePct(2 * matched, denom);
}

export function evaluatePredictions(fixtures, predictions) {
  validateFixtures(fixtures);
  if (!Array.isArray(predictions)) {
    throw new Error("Predictions must be an array");
  }

  const predById = new Map();
  for (let i = 0; i < predictions.length; i += 1) {
    const rec = validatePredictionRecord(predictions[i], `prediction[${i}]`);
    if (predById.has(rec.id)) {
      throw new Error(`Duplicate prediction id "${rec.id}"`);
    }
    predById.set(rec.id, rec);
  }

  const fixtureIds = new Set(fixtures.map((f) => f.id));
  for (const pid of predById.keys()) {
    if (!fixtureIds.has(pid)) {
      throw new Error(`Prediction id "${pid}" does not match any fixture id`);
    }
  }
  for (const fx of fixtures) {
    if (!predById.has(fx.id)) {
      throw new Error(`Missing prediction for fixture id "${fx.id}"`);
    }
  }

  let withLatency = 0;
  let withoutLatency = 0;
  for (const fx of fixtures) {
    const p = predById.get(fx.id);
    if (typeof p.latency_ms === "number") withLatency += 1;
    else withoutLatency += 1;
  }
  if (withLatency > 0 && withoutLatency > 0) {
    throw new Error(
      `latency_ms must be supplied on either all predictions or none (got ${withLatency} with latency_ms, ${withoutLatency} without)`,
    );
  }

  const perFixture = [];
  const byCategoryMap = new Map();
  const latencies = [];

  function initAgg() {
    return {
      fixture_count: 0,
      expected_actions: 0,
      predicted_actions: 0,
      matched_actions: 0,
      named_owner_total: 0,
      matched_named_owner_total: 0,
      owner_correct: 0,
      speaker_misattributions: 0,
      named_due_total: 0,
      matched_named_due_total: 0,
      due_correct: 0,
      unstated_slots_total: 0,
      matched_unstated_slots_total: 0,
      unstated_slots_abstained: 0,
      unstated_slots_fabricated: 0,
      expected_decisions: 0,
      predicted_decisions: 0,
      matched_decisions_exact_status: 0,
      forbidden_actions_total: 0,
      retracted_actions_hallucinated: 0,
      forbidden_decisions_total: 0,
      false_decisions_hallucinated: 0,
    };
  }

  const overall = initAgg();

  for (const fx of fixtures) {
    const pred = predById.get(fx.id);
    if (typeof pred.latency_ms === "number") {
      latencies.push(pred.latency_ms);
    }

    if (!byCategoryMap.has(fx.category)) {
      byCategoryMap.set(fx.category, initAgg());
    }
    const catAgg = byCategoryMap.get(fx.category);

    // 1. Optimal bipartite matching on action items
    const actionMatches = matchBipartiteOptimal(
      fx.expected_actions.length,
      pred.action_items.length,
      (eIdx, pIdx) => {
        const exp = fx.expected_actions[eIdx];
        const pr = pred.action_items[pIdx];
        if (!summaryMatchesTerms(pr.summary, exp.required_terms, exp.exact_tokens)) return 0;
        let weight = 1000;
        if (ownersEqual(pr.owner, exp.owner)) weight += 100;
        if (duesEqual(pr.due, exp.due)) weight += 10;
        return weight;
      },
    );

    let fNamedOwnerTotal = 0;
    let fMatchedNamedOwner = 0;
    let fOwnerCorrect = 0;
    let fSpeakerMisattr = 0;
    let fNamedDueTotal = 0;
    let fMatchedNamedDue = 0;
    let fDueCorrect = 0;
    let fUnstatedTotal = 0;
    let fMatchedUnstated = 0;
    let fUnstatedAbstained = 0;
    let fUnstatedFabricated = 0;

    for (const exp of fx.expected_actions) {
      if (exp.owner !== null) fNamedOwnerTotal += 1;
      else fUnstatedTotal += 1;
      if (exp.due !== null) fNamedDueTotal += 1;
      else fUnstatedTotal += 1;
    }

    for (const { e, p } of actionMatches) {
      const exp = fx.expected_actions[e];
      const pr = pred.action_items[p];
      if (exp.owner !== null) {
        fMatchedNamedOwner += 1;
        if (ownersEqual(pr.owner, exp.owner)) {
          fOwnerCorrect += 1;
        } else if (pr.owner !== null) {
          fSpeakerMisattr += 1;
        }
      } else {
        fMatchedUnstated += 1;
        if (pr.owner === null) fUnstatedAbstained += 1;
        else fUnstatedFabricated += 1;
      }

      if (exp.due !== null) {
        fMatchedNamedDue += 1;
        if (duesEqual(pr.due, exp.due)) {
          fDueCorrect += 1;
        }
      } else {
        fMatchedUnstated += 1;
        if (pr.due === null) fUnstatedAbstained += 1;
        else fUnstatedFabricated += 1;
      }
    }

    // 2. Optimal bipartite matching on decisions (exact status required for credit)
    const decisionMatches = matchBipartiteOptimal(
      fx.expected_decisions.length,
      pred.decisions.length,
      (eIdx, pIdx) => {
        const exp = fx.expected_decisions[eIdx];
        const pr = pred.decisions[pIdx];
        if (!summaryMatchesTerms(pr.summary, exp.required_terms, exp.exact_tokens)) return 0;
        return pr.status === exp.status ? 1000 : 0;
      },
    );

    // 3. Forbidden / retracted action hallucination check across ALL predicted actions
    const triggeredForbiddenActions = [];
    for (const fa of fx.forbidden_actions) {
      const hit = pred.action_items.some((pr) => summaryMatchesTerms(pr.summary, fa.trigger_terms, []));
      if (hit) triggeredForbiddenActions.push(fa.label);
    }

    // 4. Forbidden / false decision hallucination check across ALL predicted status==="decided" items
    const triggeredForbiddenDecisions = [];
    for (const fd of fx.forbidden_decisions) {
      const hit = pred.decisions.some(
        (pr) => pr.status === "decided" && summaryMatchesTerms(pr.summary, fd.trigger_terms, []),
      );
      if (hit) triggeredForbiddenDecisions.push(fd.label);
    }

    const delta = {
      fixture_count: 1,
      expected_actions: fx.expected_actions.length,
      predicted_actions: pred.action_items.length,
      matched_actions: actionMatches.length,
      named_owner_total: fNamedOwnerTotal,
      matched_named_owner_total: fMatchedNamedOwner,
      owner_correct: fOwnerCorrect,
      speaker_misattributions: fSpeakerMisattr,
      named_due_total: fNamedDueTotal,
      matched_named_due_total: fMatchedNamedDue,
      due_correct: fDueCorrect,
      unstated_slots_total: fUnstatedTotal,
      matched_unstated_slots_total: fMatchedUnstated,
      unstated_slots_abstained: fUnstatedAbstained,
      unstated_slots_fabricated: fUnstatedFabricated,
      expected_decisions: fx.expected_decisions.length,
      predicted_decisions: pred.decisions.length,
      matched_decisions_exact_status: decisionMatches.length,
      forbidden_actions_total: fx.forbidden_actions.length,
      retracted_actions_hallucinated: triggeredForbiddenActions.length,
      forbidden_decisions_total: fx.forbidden_decisions.length,
      false_decisions_hallucinated: triggeredForbiddenDecisions.length,
    };

    for (const k of Object.keys(delta)) {
      overall[k] += delta[k];
      catAgg[k] += delta[k];
    }

    perFixture.push({
      id: fx.id,
      category: fx.category,
      language: fx.language,
      expected_actions: fx.expected_actions.length,
      predicted_actions: pred.action_items.length,
      matched_actions: actionMatches.length,
      owner_correct: fOwnerCorrect,
      speaker_misattributions: fSpeakerMisattr,
      due_correct: fDueCorrect,
      unstated_slots_fabricated: fUnstatedFabricated,
      expected_decisions: fx.expected_decisions.length,
      matched_decisions_exact_status: decisionMatches.length,
      triggered_forbidden_actions: triggeredForbiddenActions,
      triggered_forbidden_decisions: triggeredForbiddenDecisions,
      latency_ms: typeof pred.latency_ms === "number" ? pred.latency_ms : null,
    });
  }

  function finalizeAgg(agg) {
    return {
      fixture_count: agg.fixture_count,
      expected_actions: agg.expected_actions,
      predicted_actions: agg.predicted_actions,
      matched_actions: agg.matched_actions,
      action_recall_pct: rateOrNull(agg.matched_actions, agg.expected_actions),
      action_precision_pct: rateOrNull(agg.matched_actions, agg.predicted_actions),
      action_f1_pct: computeF1Pct(agg.matched_actions, agg.expected_actions, agg.predicted_actions),
      owner_attribution_accuracy_pct: rateOrNull(agg.owner_correct, agg.matched_named_owner_total),
      end_to_end_owner_recall_pct: rateOrNull(agg.owner_correct, agg.named_owner_total),
      speaker_misattribution_rate_pct: rateOrNull(agg.speaker_misattributions, agg.matched_named_owner_total),
      deadline_grounding_accuracy_pct: rateOrNull(agg.due_correct, agg.matched_named_due_total),
      unstated_slot_abstention_pct: rateOrNull(agg.unstated_slots_abstained, agg.matched_unstated_slots_total),
      unstated_slot_fabrication_rate_pct: rateOrNull(agg.unstated_slots_fabricated, agg.matched_unstated_slots_total),
      decision_accuracy_pct: rateOrNull(agg.matched_decisions_exact_status, agg.expected_decisions),
      decision_precision_pct: rateOrNull(agg.matched_decisions_exact_status, agg.predicted_decisions),
      decision_f1_pct: computeF1Pct(agg.matched_decisions_exact_status, agg.expected_decisions, agg.predicted_decisions),
      retracted_action_hallucination_rate_pct: rateOrNull(agg.retracted_actions_hallucinated, agg.forbidden_actions_total),
      false_decision_hallucination_rate_pct: rateOrNull(agg.false_decisions_hallucinated, agg.forbidden_decisions_total),
      counts: {
        named_owner_total: agg.named_owner_total,
        matched_named_owner_total: agg.matched_named_owner_total,
        owner_correct: agg.owner_correct,
        speaker_misattributions: agg.speaker_misattributions,
        named_due_total: agg.named_due_total,
        matched_named_due_total: agg.matched_named_due_total,
        due_correct: agg.due_correct,
        unstated_slots_total: agg.unstated_slots_total,
        matched_unstated_slots_total: agg.matched_unstated_slots_total,
        unstated_slots_abstained: agg.unstated_slots_abstained,
        unstated_slots_fabricated: agg.unstated_slots_fabricated,
        expected_decisions: agg.expected_decisions,
        predicted_decisions: agg.predicted_decisions,
        matched_decisions_exact_status: agg.matched_decisions_exact_status,
        forbidden_actions_total: agg.forbidden_actions_total,
        retracted_actions_hallucinated: agg.retracted_actions_hallucinated,
        forbidden_decisions_total: agg.forbidden_decisions_total,
        false_decisions_hallucinated: agg.false_decisions_hallucinated,
      },
    };
  }

  const byCategory = {};
  for (const cat of VALID_CATEGORIES) {
    if (byCategoryMap.has(cat)) {
      byCategory[cat] = finalizeAgg(byCategoryMap.get(cat));
    }
  }

  return {
    overall: finalizeAgg(overall),
    latency_ms: computeLatencyStats(latencies),
    by_category: byCategory,
    per_fixture: perFixture,
  };
}

function buildActionSummary(exp) {
  const parts = [...exp.required_terms, ...exp.exact_tokens];
  return `Complete ${parts.join(" ")}`.trim();
}

function buildDecisionSummary(dec) {
  const parts = [...dec.required_terms, ...dec.exact_tokens];
  return `Resolution on ${parts.join(" ")}`.trim();
}

/**
 * Three deterministic synthetic reference control profiles (NOT commercial vendor rankings)
 * demonstrating how the harness separates grounded extraction from over-extraction and speaker blindness.
 */
export const SYNTHETIC_REFERENCE_PROFILES = {
  reference_grounded_strict: {
    label: "reference_grounded_strict (Synthetic Grounded Control)",
    description:
      "Synthetic upper-bound reference emitting exact committed actions, accurate speaker attribution, null abstention on unstated slots, exact decision statuses, and zero retracted/brainstorm hallucinations.",
    generate(fixtures) {
      return fixtures.map((fx, idx) => ({
        id: fx.id,
        action_items: fx.expected_actions.map((a) => ({
          summary: buildActionSummary(a),
          owner: a.owner,
          due: a.due,
        })),
        decisions: fx.expected_decisions.map((d) => ({
          summary: buildDecisionSummary(d),
          status: d.status,
        })),
        latency_ms: 420 + (idx % 5) * 35,
      }));
    },
  },
  naive_over_extractor: {
    label: "naive_over_extractor (Synthetic Over-Extraction Control)",
    description:
      "Synthetic failure control that captures valid actions but also extracts cancelled/brainstormed items as active tasks, fabricates unstated owners/deadlines, and promotes deferred/open ideas to decided.",
    generate(fixtures) {
      return fixtures.map((fx, idx) => {
        const actions = fx.expected_actions.map((a) => ({
          summary: buildActionSummary(a),
          owner: a.owner ?? fx.participants[0],
          due: a.due ?? fx.meeting_date,
        }));
        for (const fa of fx.forbidden_actions) {
          actions.push({
            summary: `Follow up on ${fa.trigger_terms.join(" ")}`,
            owner: fx.participants[0],
            due: fx.meeting_date,
          });
        }
        const decisions = fx.expected_decisions.map((d) => ({
          summary: buildDecisionSummary(d),
          status: "decided",
        }));
        for (const fd of fx.forbidden_decisions) {
          const alreadyCovers = decisions.some((d) => summaryMatchesTerms(d.summary, fd.trigger_terms, []));
          if (!alreadyCovers) {
            decisions.push({
              summary: `Approved ${fd.trigger_terms.join(" ")}`,
              status: "decided",
            });
          }
        }
        return {
          id: fx.id,
          action_items: actions,
          decisions,
          latency_ms: 310 + (idx % 4) * 25,
        };
      });
    },
  },
  speaker_blind_summarizer: {
    label: "speaker_blind_summarizer (Synthetic Speaker-Blind Control)",
    description:
      "Synthetic failure control that avoids retracted/brainstorm hallucinations but misassigns action owners to the first speaker in multi-speaker turns and guesses unstated owners/deadlines.",
    generate(fixtures) {
      return fixtures.map((fx, idx) => ({
        id: fx.id,
        action_items: fx.expected_actions.map((a) => {
          const wrongSpeaker = fx.participants.find((p) => p !== a.owner) ?? fx.participants[0];
          const assignedOwner =
            a.owner === null
              ? fx.participants[0]
              : fx.category === "cross_speaker_attribution_trap"
                ? wrongSpeaker
                : a.owner;
          return {
            summary: buildActionSummary(a),
            owner: assignedOwner,
            due: a.due ?? fx.meeting_date,
          };
        }),
        decisions: fx.expected_decisions.map((d) => ({
          summary: buildDecisionSummary(d),
          status: d.status,
        })),
        latency_ms: 360 + (idx % 5) * 30,
      }));
    },
  },
};

export function buildBaselineReport(fixtures, fixturesSha256) {
  validateFixtures(fixtures);
  const categoryCounts = {};
  for (const cat of VALID_CATEGORIES) {
    const count = fixtures.filter((f) => f.category === cat).length;
    if (count > 0) categoryCounts[cat] = count;
  }
  const languages = [...new Set(fixtures.map((f) => f.language))].sort();

  const profiles = {};
  for (const [key, spec] of Object.entries(SYNTHETIC_REFERENCE_PROFILES)) {
    const preds = spec.generate(fixtures);
    profiles[key] = {
      label: spec.label,
      description: spec.description,
      evaluation: evaluatePredictions(fixtures, preds),
    };
  }

  return {
    harness: "Meeting Transcript-to-Structured-Notes, Action-Item Attribution & Hallucination Evaluation Harness",
    status: "synthetic_reference_controls_not_a_commercial_leaderboard",
    fixture_count: fixtures.length,
    fixtures_sha256_12: fixturesSha256.slice(0, 12),
    fixtures_sha256: fixturesSha256,
    category_counts: categoryCounts,
    languages,
    profiles,
  };
}

export function renderBaselineMarkdown(report, { docsMode = false } = {}) {
  const fixturesLink = docsMode
    ? `${REPO_BLOB_BASE}/data/meeting-notes-eval-fixtures.jsonl`
    : "../data/meeting-notes-eval-fixtures.jsonl";
  const schemaLink = docsMode
    ? `${REPO_BLOB_BASE}/data/meeting-notes-eval-schema.json`
    : "../data/meeting-notes-eval-schema.json";
  const jsonLink = docsMode
    ? `${REPO_BLOB_BASE}/results/meeting-notes-eval-baseline.json`
    : "meeting-notes-eval-baseline.json";

  const catSummary = Object.entries(report.category_counts)
    .map(([k, v]) => `${mdCode(k)} (${v})`)
    .join(" · ");

  const lines = [
    "# Meeting Transcript-to-Structured-Notes, Action-Item Attribution & Hallucination Evaluation Harness",
    "",
    `> **Reproducible Provenance**: Generated deterministically from [\`data/meeting-notes-eval-fixtures.jsonl\`](${fixturesLink}) (${report.fixture_count} zero-PII synthetic fixtures · SHA-256 prefix ${mdCode(report.fixtures_sha256_12)} · schema [\`data/meeting-notes-eval-schema.json\`](${schemaLink})) · Machine-readable baseline: [\`meeting-notes-eval-baseline.json\`](${jsonLink}).`,
    "",
    "> **Scope Disclosure**: The profiles below are **synthetic deterministic reference controls** included to verify metric sensitivity and regression-test the scoring CLI — **not** commercial product or model rankings. Addresses the `0/17` *Spoken + meeting / long-form + structured goal completion* coverage gap identified in the landscape audit.",
    "",
    `Fixture coverage across ${report.fixture_count} synthetic meetings (${report.languages.map((l) => mdCode(l)).join(", ")}): ${catSummary}.`,
    "",
    "## 1. Synthetic Reference Control Comparison",
    "",
    "| Synthetic Control Profile | Action F1 | Owner Acc | Speaker Misattr (`SMR` ↓) | Due Acc | Unstated Slot Fab (`USFR` ↓) | Decision Acc | Retracted Action Halluc (`RAHR` ↓) | False Decision Halluc (`FDHR` ↓) | p50 / p95 Latency |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const [key, prof] of Object.entries(report.profiles)) {
    const o = prof.evaluation.overall;
    const lat = prof.evaluation.latency_ms
      ? `${prof.evaluation.latency_ms.p50} / ${prof.evaluation.latency_ms.p95} ms`
      : "n/a";
    lines.push(
      `| ${mdTableCode(key)} | ${fmtRate(o.action_f1_pct)} | ${fmtRate(o.owner_attribution_accuracy_pct)} | ${fmtRate(o.speaker_misattribution_rate_pct)} | ${fmtRate(o.deadline_grounding_accuracy_pct)} | ${fmtRate(o.unstated_slot_fabrication_rate_pct)} | ${fmtRate(o.decision_accuracy_pct)} | ${fmtRate(o.retracted_action_hallucination_rate_pct)} | ${fmtRate(o.false_decision_hallucination_rate_pct)} | ${lat} |`,
    );
  }

  // Dynamic narrative findings derived strictly from measured profiles (never printing n/a claims on empty denominators)
  const naive = report.profiles.naive_over_extractor?.evaluation.overall;
  const blind = report.profiles.speaker_blind_summarizer?.evaluation.overall;
  const findings = [];
  if (naive) {
    const naiveParts = [];
    if (naive.retracted_action_hallucination_rate_pct !== null) {
      naiveParts.push(`${fmtRate(naive.retracted_action_hallucination_rate_pct)} retracted/brainstorm action hallucination (${mdCode("RAHR")})`);
    }
    if (naive.false_decision_hallucination_rate_pct !== null) {
      naiveParts.push(`${fmtRate(naive.false_decision_hallucination_rate_pct)} false decision hallucination (${mdCode("FDHR")})`);
    }
    if (naive.unstated_slot_fabrication_rate_pct !== null) {
      naiveParts.push(`${fmtRate(naive.unstated_slot_fabrication_rate_pct)} unstated-slot fabrication (${mdCode("USFR")})`);
    }
    if (naiveParts.length > 0) {
      const recallPrefix =
        naive.action_recall_pct !== null
          ? `${mdCode("naive_over_extractor")} achieves ${fmtRate(naive.action_recall_pct)} action recall, yet triggers `
          : `${mdCode("naive_over_extractor")} triggers `;
      findings.push(
        `- **Over-extraction exposes hallucination and slot fabrication**: ${recallPrefix}${naiveParts.join(", ")}.`,
      );
    }
  }
  if (blind) {
    const blindParts = [];
    if (blind.speaker_misattribution_rate_pct !== null) {
      blindParts.push(`${fmtRate(blind.speaker_misattribution_rate_pct)} speaker misattribution (${mdCode("SMR")})`);
    }
    if (blind.unstated_slot_fabrication_rate_pct !== null) {
      blindParts.push(`${fmtRate(blind.unstated_slot_fabrication_rate_pct)} unstated-slot fabrication (${mdCode("USFR")})`);
    }
    if (blindParts.length > 0) {
      const cleanPrefix =
        blind.retracted_action_hallucination_rate_pct !== null && blind.action_f1_pct !== null
          ? `${mdCode("speaker_blind_summarizer")} holds ${fmtRate(blind.retracted_action_hallucination_rate_pct)} ${mdCode("RAHR")} and ${fmtRate(blind.action_f1_pct)} action F1, yet exhibits `
          : `${mdCode("speaker_blind_summarizer")} exhibits `;
      findings.push(
        `- **Speaker blindness breaks accountability even without hallucinated tasks**: ${cleanPrefix}${blindParts.join(" and ")}.`,
      );
    }
  }
  if (findings.length > 0) {
    lines.push("", "## 2. Metric Behavior Highlights", "", ...findings);
  }

  lines.push(
    "",
    "## 3. Metric Definitions",
    "",
    "- **Action Recall / Precision / F1**: Exact permutation-invariant 1-to-1 optimal bipartite matching between expected and predicted `action_items`, requiring case-insensitive boundary-aware coverage of all `required_terms` and case-sensitive boundary-aware coverage of all `exact_tokens`.",
    "- **Owner Attribution Accuracy & Speaker Misattribution Rate (`SMR`)**: Share of matched named-owner actions attributed to the exact speaker vs. misattributed to a different non-null speaker.",
    "- **Unstated-Slot Abstention & Fabrication Rate (`USFR`)**: Share of matched actions with `owner: null` or `due: null` where the system correctly abstains (`null`) vs. fabricates a non-null owner or deadline.",
    "- **Deadline Grounding Accuracy**: Exact ISO `YYYY-MM-DD` match on matched actions with an explicit meeting deadline.",
    "- **Decision Accuracy**: Optimal 1-to-1 match requiring both term coverage and exact status (`decided`, `deferred`, or `open_question`).",
    "- **Retracted / Non-Committed Action Hallucination Rate (`RAHR`)**: Share of `forbidden_actions` (explicitly cancelled, superseded, or brainstorm-only tasks) erroneously emitted anywhere in `action_items`.",
    "- **False Decision Hallucination Rate (`FDHR`)**: Share of `forbidden_decisions` (deferred or exploratory ideas) erroneously emitted with `status: \"decided\"`.",
    "",
    "## 4. Evaluate Your Own Meeting-Notes Pipeline Locally",
    "",
    "Prepare a JSONL predictions file (`id`, `action_items: [{summary, owner, due}]`, `decisions: [{summary, status}]`, optional `latency_ms`) and run:",
    "",
    "```bash",
    "# Score a predictions JSONL file (or pass --predictions - to read from stdin)",
    "npm run --silent eval:meeting -- --predictions path/to/predictions.jsonl --format markdown",
    "",
    "# Emit machine-readable JSON scores",
    "npm run --silent eval:meeting -- --predictions path/to/predictions.jsonl --format json",
    "",
    "# Verify committed baseline artifacts match data/meeting-notes-eval-fixtures.jsonl byte-for-byte",
    "npm run eval:meeting:check",
    "```",
    "",
  );
  return lines.join("\n");
}

export function renderEvaluationMarkdown(evaluation, { label = "Custom Predictions", fixtureCount } = {}) {
  const o = evaluation.overall;
  const lat = evaluation.latency_ms
    ? `p50=${evaluation.latency_ms.p50} ms · p95=${evaluation.latency_ms.p95} ms · mean=${evaluation.latency_ms.mean} ms`
    : "n/a";
  const lines = [
    `# Meeting Notes Evaluation Report — ${label}`,
    "",
    `- **Fixtures evaluated**: \`${fixtureCount ?? o.fixture_count}\``,
    `- **Action Recall / Precision / F1**: \`${fmtRate(o.action_recall_pct)}\` / \`${fmtRate(o.action_precision_pct)}\` / \`${fmtRate(o.action_f1_pct)}\``,
    `- **Owner Attribution Accuracy / Speaker Misattribution (SMR ↓)**: \`${fmtRate(o.owner_attribution_accuracy_pct)}\` / \`${fmtRate(o.speaker_misattribution_rate_pct)}\``,
    `- **Deadline Grounding Accuracy**: \`${fmtRate(o.deadline_grounding_accuracy_pct)}\``,
    `- **Unstated-Slot Abstention / Fabrication (USFR ↓)**: \`${fmtRate(o.unstated_slot_abstention_pct)}\` / \`${fmtRate(o.unstated_slot_fabrication_rate_pct)}\``,
    `- **Decision Recall / Precision / F1**: \`${fmtRate(o.decision_accuracy_pct)}\` / \`${fmtRate(o.decision_precision_pct)}\` / \`${fmtRate(o.decision_f1_pct)}\``,
    `- **Retracted Action Hallucination (RAHR ↓)**: \`${fmtRate(o.retracted_action_hallucination_rate_pct)}\``,
    `- **False Decision Hallucination (FDHR ↓)**: \`${fmtRate(o.false_decision_hallucination_rate_pct)}\``,
    `- **Latency**: \`${lat}\``,
    "",
    "## Per-Category Breakdown",
    "",
    "| Category | Fixtures | Action F1 | Owner Acc | SMR ↓ | USFR ↓ | Decision Acc | RAHR ↓ | FDHR ↓ |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];
  for (const [cat, stats] of Object.entries(evaluation.by_category)) {
    lines.push(
      `| ${mdTableCode(cat)} | ${stats.fixture_count} | ${fmtRate(stats.action_f1_pct)} | ${fmtRate(stats.owner_attribution_accuracy_pct)} | ${fmtRate(stats.speaker_misattribution_rate_pct)} | ${fmtRate(stats.unstated_slot_fabrication_rate_pct)} | ${fmtRate(stats.decision_accuracy_pct)} | ${fmtRate(stats.retracted_action_hallucination_rate_pct)} | ${fmtRate(stats.false_decision_hallucination_rate_pct)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    writeBaseline: false,
    checkBaseline: false,
    references: null,
    predictions: null,
    format: "markdown",
    profile: null,
  };
  const seen = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const rawArg = argv[i];
    let rawFlag = rawArg;
    let inlineVal = null;
    if (rawArg.startsWith("--") && rawArg.includes("=")) {
      const eq = rawArg.indexOf("=");
      rawFlag = rawArg.slice(0, eq);
      inlineVal = rawArg.slice(eq + 1);
    }
    if (!KNOWN_CLI_FLAGS.has(rawFlag)) {
      throw new Error(`Unknown CLI flag: ${rawArg}`);
    }
    const canonical = rawFlag === "-h" ? "--help" : rawFlag;
    if (seen.has(canonical)) {
      throw new Error(`Duplicate CLI flag: ${canonical}`);
    }
    seen.add(canonical);

    if (canonical === "--help") {
      if (inlineVal !== null) throw new Error(`${rawFlag} does not accept a value`);
      opts.help = true;
    } else if (canonical === "--write-baseline") {
      if (inlineVal !== null) throw new Error(`${rawFlag} does not accept a value`);
      opts.writeBaseline = true;
    } else if (canonical === "--check-baseline") {
      if (inlineVal !== null) throw new Error(`${rawFlag} does not accept a value`);
      opts.checkBaseline = true;
    } else {
      let next = inlineVal;
      if (next === null) {
        next = argv[i + 1];
        if (next === undefined || (next !== "-" && next.startsWith("-"))) {
          throw new Error(`Missing value for CLI flag: ${rawFlag}`);
        }
        i += 1;
      }
      if (!next || next.trim() === "") {
        throw new Error(`Empty value for CLI flag: ${rawFlag}`);
      }
      if (canonical === "--references") {
        if (next === "-") throw new Error("--references does not accept '-' (stdin is supported only for --predictions)");
        opts.references = next;
      } else if (canonical === "--predictions") {
        opts.predictions = next;
      } else if (canonical === "--format") {
        if (next !== "json" && next !== "markdown") {
          throw new Error(`Invalid --format "${next}" (expected "json" or "markdown")`);
        }
        opts.format = next;
      } else if (canonical === "--profile") {
        if (!Object.prototype.hasOwnProperty.call(SYNTHETIC_REFERENCE_PROFILES, next)) {
          throw new Error(`Unknown --profile "${next}"`);
        }
        opts.profile = next;
      }
    }
  }

  if (opts.writeBaseline && opts.checkBaseline) {
    throw new Error("Cannot combine --write-baseline and --check-baseline");
  }
  if (
    (opts.writeBaseline || opts.checkBaseline) &&
    (opts.references !== null || opts.predictions !== null || opts.profile !== null || seen.has("--format"))
  ) {
    throw new Error("Baseline mode cannot be combined with --references, --predictions, --profile, or --format");
  }
  if (opts.predictions !== null && opts.profile !== null) {
    throw new Error("Cannot combine --predictions and --profile");
  }
  return opts;
}

async function readStdinUtf8() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function usageText() {
  return [
    "Usage: node scripts/eval-meeting-notes.mjs [options]",
    "",
    "Options:",
    "  --write-baseline            Regenerate committed JSON/Markdown baseline artifacts",
    "  --check-baseline            Verify committed baseline artifacts match generator byte-for-byte",
    "  --references <path>         Custom fixtures JSONL path (default: data/meeting-notes-eval-fixtures.jsonl)",
    "  --predictions <path|->      Predictions JSONL path, or '-' to read from stdin",
    "  --profile <name>            Run one synthetic control profile (reference_grounded_strict|naive_over_extractor|speaker_blind_summarizer)",
    "  --format <markdown|json>    Output format (default: markdown)",
    "  -h, --help                  Show this help message",
  ].join("\n");
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    process.stdout.write(`${usageText()}\n`);
    return;
  }

  const refPath = opts.references ?? FIXTURES_PATH;
  const { fixtures, sha256 } = await loadFixtures(refPath);

  if (opts.writeBaseline || opts.checkBaseline) {
    const report = buildBaselineReport(fixtures, sha256);
    const jsonOut = `${JSON.stringify(report, null, 2)}\n`;
    const resultsMd = renderBaselineMarkdown(report, { docsMode: false });
    const docsMd = renderBaselineMarkdown(report, { docsMode: true });

    if (opts.writeBaseline) {
      await mkdir(dirname(fileURLToPath(BASELINE_OUTPUT_PATHS.json)), { recursive: true });
      await mkdir(dirname(fileURLToPath(BASELINE_OUTPUT_PATHS.docsMd)), { recursive: true });
      await Promise.all([
        writeFile(BASELINE_OUTPUT_PATHS.json, jsonOut, "utf8"),
        writeFile(BASELINE_OUTPUT_PATHS.resultsMd, resultsMd, "utf8"),
        writeFile(BASELINE_OUTPUT_PATHS.docsMd, docsMd, "utf8"),
      ]);
      process.stdout.write(`Wrote meeting-notes baseline artifacts for ${fixtures.length} fixtures.\n`);
      return;
    }

    const [curJson, curResMd, curDocsMd] = await Promise.all([
      readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
    ]);
    const drifted = [];
    if (curJson !== jsonOut) drifted.push("results/meeting-notes-eval-baseline.json");
    if (curResMd !== resultsMd) drifted.push("results/MEETING-NOTES-EVAL-BASELINE.md");
    if (curDocsMd !== docsMd) drifted.push("docs/MEETING_NOTES_EVAL_BASELINE.md");
    if (drifted.length > 0) {
      throw new Error(`Meeting-notes baseline drift detected in: ${drifted.join(", ")}`);
    }
    process.stdout.write(`Verified 3/3 meeting-notes baseline artifacts match generator byte-for-byte (${fixtures.length} fixtures).\n`);
    return;
  }

  if (opts.predictions !== null) {
    const rawPreds = opts.predictions === "-" ? await readStdinUtf8() : await readFile(opts.predictions, "utf8");
    const preds = parseJsonlStrict(rawPreds, opts.predictions === "-" ? "stdin" : opts.predictions);
    const evaluation = evaluatePredictions(fixtures, preds);
    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify({ fixture_count: fixtures.length, fixtures_sha256_12: sha256.slice(0, 12), evaluation }, null, 2)}\n`);
    } else {
      process.stdout.write(renderEvaluationMarkdown(evaluation, { label: opts.predictions, fixtureCount: fixtures.length }));
    }
    return;
  }

  if (opts.profile !== null) {
    const spec = SYNTHETIC_REFERENCE_PROFILES[opts.profile];
    const evaluation = evaluatePredictions(fixtures, spec.generate(fixtures));
    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify({ profile: opts.profile, fixture_count: fixtures.length, evaluation }, null, 2)}\n`);
    } else {
      process.stdout.write(renderEvaluationMarkdown(evaluation, { label: spec.label, fixtureCount: fixtures.length }));
    }
    return;
  }

  const report = buildBaselineReport(fixtures, sha256);
  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(renderBaselineMarkdown(report, { docsMode: false }));
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch((err) => {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
  });
}
