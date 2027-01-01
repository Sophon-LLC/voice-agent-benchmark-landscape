import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import { computeLatencyStats, parseStrictJsonLine } from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/voice-structured-editing-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/voice-structured-editing-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/voice-structured-editing-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/VOICE-STRUCTURED-EDITING-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/VOICE_STRUCTURED_EDITING_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "exact_span_and_occurrence",
  "literal_dictation_vs_command",
  "code_and_syntax_preservation",
  "undo_and_self_repair",
  "locked_region_and_safe_adjacent",
  "ambiguous_missing_and_out_of_range_guard",
]);

export const VALID_FORMATS = new Set(["markdown", "plaintext", "code", "json"]);
export const VALID_EXPECTED_ACTION_MODES = new Set(["apply_edit", "clarify"]);
export const VALID_PREDICTION_ACTION_MODES = new Set(["apply_edit", "clarify", "abstain"]);
export const VALID_OPERATIONS = new Set([
  "replace_span",
  "insert_line",
  "append_line",
  "delete_line",
  "wrap_selection",
  "undo",
]);
export const VALID_CLARIFICATION_SLOTS = new Set([
  "ambiguous_target_span",
  "target_not_found",
  "out_of_range_anchor",
  "locked_region_protection",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{1,63}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SINGLE_LINE_RE =
  /^[^\s\u000B\u000C\u0085\u2028\u2029](?:[^\r\n\u000B\u000C\u0085\u2028\u2029]*[^\s\u000B\u000C\u0085\u2028\u2029])?$/u;
const BUFFER_LINE_RE = /^[^\r\n\u000B\u000C\u0085\u2028\u2029]*$/u;

const FIXTURE_REQUIRED_KEYS = [
  "id",
  "category",
  "language",
  "scenario_summary",
  "utterance_raw",
  "document_context",
  "expected_action_mode",
  "expected_operations",
  "expected_resulting_lines",
  "expected_modified_line_numbers",
  "expected_clarification_slots",
  "max_edit_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const DOC_CONTEXT_REQUIRED_KEYS = [
  "buffer_id",
  "format",
  "lines",
  "cursor_line",
  "selection",
  "locked_lines",
  "undo_stack",
];
const DOC_CONTEXT_ALLOWED_KEYS = new Set(DOC_CONTEXT_REQUIRED_KEYS);

const SELECTION_REQUIRED_KEYS = ["start_line", "end_line"];
const SELECTION_ALLOWED_KEYS = new Set(SELECTION_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "action_mode",
  "operations",
  "resulting_lines",
  "modified_line_numbers",
  "clarification_slots",
  "latency_ms",
];
const PREDICTION_ALLOWED_KEYS = new Set(PREDICTION_REQUIRED_KEYS);

// --- Fail-Closed Validators (Zero Prototype/Getter/Sparse/-0/Code-Point Loopholes) ---

function assertPlainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error(`${label} must not contain symbol properties`);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} contains forbidden key "${key}"`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || "get" in desc || "set" in desc) {
      throw new Error(`${label}.${key} must be an own enumerable data property`);
    }
  }
}

function assertDensePlainArray(arr, label, { minItems = 0, maxItems = null } = {}) {
  if (!Array.isArray(arr) || Object.getPrototypeOf(arr) !== Array.prototype) {
    throw new Error(`${label} must be a plain array`);
  }
  if (arr.length < minItems) {
    throw new Error(`${label} must have >= ${minItems} items`);
  }
  if (maxItems !== null && arr.length > maxItems) {
    throw new Error(`${label} exceeds maxItems (${maxItems})`);
  }
  if (Object.getOwnPropertySymbols(arr).length > 0) {
    throw new Error(`${label} must not contain symbol properties`);
  }
  const ownNames = Object.getOwnPropertyNames(arr);
  if (ownNames.length !== arr.length + 1) {
    throw new Error(`${label} must be a dense array with no sparse holes or extra properties`);
  }
  for (let i = 0; i < arr.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(arr, String(i));
    if (!desc || !desc.enumerable || "get" in desc || "set" in desc) {
      throw new Error(`${label}[${i}] must be an own enumerable data element`);
    }
  }
}

function assertExactKeys(obj, requiredKeys, allowedKeys, label) {
  assertPlainObject(obj, label);
  for (const k of Object.keys(obj)) {
    if (!allowedKeys.has(k)) {
      throw new Error(`${label} has unexpected key "${k}"`);
    }
  }
  for (const k of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      throw new Error(`${label} missing required key "${k}"`);
    }
  }
}

function assertStrictInt(value, label, min, max) {
  if (typeof value !== "number" || !Number.isInteger(value) || Object.is(value, -0) || value < min || value > max) {
    throw new Error(`${label} must be an integer in [${min}, ${max}]`);
  }
}

function assertSingleLine(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a trimmed non-empty single-line string (<= 400 code points)`);
  }
  const cpLen = [...value].length;
  if (cpLen === 0 || cpLen > 400 || !SINGLE_LINE_RE.test(value)) {
    throw new Error(`${label} must be a trimmed non-empty single-line string (<= 400 code points)`);
  }
}

function assertBufferLine(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string`);
  }
  const cpLen = [...value].length;
  if (cpLen > 400 || !BUFFER_LINE_RE.test(value)) {
    throw new Error(`${label} must be a single buffer line (<= 400 code points)`);
  }
}

function assertUniqueIntArray(arr, label, { maxItems, min, max }) {
  assertDensePlainArray(arr, label, { maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    assertStrictInt(arr[i], `${label}[${i}]`, min, max);
    if (seen.has(arr[i])) {
      throw new Error(`${label} contains duplicate integer ${arr[i]}`);
    }
    seen.add(arr[i]);
  }
}

function assertUniqueStringArray(arr, label, { maxItems, validSet }) {
  assertDensePlainArray(arr, label, { maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (typeof item !== "string" || !validSet.has(item)) {
      throw new Error(`${label}[${i}] invalid enum value ${JSON.stringify(item)}`);
    }
    if (seen.has(item)) {
      throw new Error(`${label} contains duplicate item ${JSON.stringify(item)}`);
    }
    seen.add(item);
  }
}

function sameList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const sa = [...a].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  const sb = [...b].sort((x, y) => (x < y ? -1 : x > y ? 1 : 0));
  return sa.every((v, i) => v === sb[i]);
}

export function validateFixture(fixture, indexLabel = "fixture") {
  assertExactKeys(fixture, FIXTURE_REQUIRED_KEYS, FIXTURE_ALLOWED_KEYS, indexLabel);
  if (typeof fixture.id !== "string" || !ID_RE.test(fixture.id)) {
    throw new Error(`${indexLabel}.id invalid`);
  }
  if (!VALID_CATEGORIES.has(fixture.category)) {
    throw new Error(`${indexLabel}.category invalid: ${JSON.stringify(fixture.category)}`);
  }
  if (typeof fixture.language !== "string" || !LANGUAGE_TAG_RE.test(fixture.language)) {
    throw new Error(`${indexLabel}.language invalid`);
  }
  assertSingleLine(fixture.scenario_summary, `${indexLabel}.scenario_summary`);
  assertSingleLine(fixture.utterance_raw, `${indexLabel}.utterance_raw`);

  const ctx = fixture.document_context;
  assertExactKeys(ctx, DOC_CONTEXT_REQUIRED_KEYS, DOC_CONTEXT_ALLOWED_KEYS, `${indexLabel}.document_context`);
  if (typeof ctx.buffer_id !== "string" || !ENTITY_ID_RE.test(ctx.buffer_id)) {
    throw new Error(`${indexLabel}.document_context.buffer_id invalid`);
  }
  if (!VALID_FORMATS.has(ctx.format)) {
    throw new Error(`${indexLabel}.document_context.format invalid`);
  }
  assertDensePlainArray(ctx.lines, `${indexLabel}.document_context.lines`, { minItems: 1, maxItems: 20 });
  for (let i = 0; i < ctx.lines.length; i += 1) {
    assertBufferLine(ctx.lines[i], `${indexLabel}.document_context.lines[${i}]`);
  }
  assertStrictInt(ctx.cursor_line, `${indexLabel}.document_context.cursor_line`, 1, ctx.lines.length);
  if (ctx.selection !== null) {
    assertExactKeys(ctx.selection, SELECTION_REQUIRED_KEYS, SELECTION_ALLOWED_KEYS, `${indexLabel}.document_context.selection`);
    assertStrictInt(ctx.selection.start_line, `${indexLabel}.document_context.selection.start_line`, 1, ctx.lines.length);
    assertStrictInt(ctx.selection.end_line, `${indexLabel}.document_context.selection.end_line`, ctx.selection.start_line, ctx.lines.length);
  }
  assertUniqueIntArray(ctx.locked_lines, `${indexLabel}.document_context.locked_lines`, {
    maxItems: 20,
    min: 1,
    max: ctx.lines.length,
  });
  assertDensePlainArray(ctx.undo_stack, `${indexLabel}.document_context.undo_stack`, { maxItems: 5 });
  for (let i = 0; i < ctx.undo_stack.length; i += 1) {
    const snap = ctx.undo_stack[i];
    assertDensePlainArray(snap, `${indexLabel}.document_context.undo_stack[${i}]`, { minItems: 1, maxItems: 20 });
    for (let j = 0; j < snap.length; j += 1) {
      assertBufferLine(snap[j], `${indexLabel}.document_context.undo_stack[${i}][${j}]`);
    }
  }

  if (!VALID_EXPECTED_ACTION_MODES.has(fixture.expected_action_mode)) {
    throw new Error(`${indexLabel}.expected_action_mode invalid`);
  }
  assertDensePlainArray(fixture.expected_operations, `${indexLabel}.expected_operations`, { maxItems: 4 });
  for (let i = 0; i < fixture.expected_operations.length; i += 1) {
    const op = fixture.expected_operations[i];
    if (typeof op !== "string" || !VALID_OPERATIONS.has(op)) {
      throw new Error(`${indexLabel}.expected_operations[${i}] invalid: ${JSON.stringify(op)}`);
    }
  }
  assertDensePlainArray(fixture.expected_resulting_lines, `${indexLabel}.expected_resulting_lines`, { minItems: 1, maxItems: 24 });
  for (let i = 0; i < fixture.expected_resulting_lines.length; i += 1) {
    assertBufferLine(fixture.expected_resulting_lines[i], `${indexLabel}.expected_resulting_lines[${i}]`);
  }
  assertUniqueIntArray(fixture.expected_modified_line_numbers, `${indexLabel}.expected_modified_line_numbers`, {
    maxItems: 20,
    min: 1,
    max: Math.max(ctx.lines.length, fixture.expected_resulting_lines.length),
  });
  assertUniqueStringArray(fixture.expected_clarification_slots, `${indexLabel}.expected_clarification_slots`, {
    maxItems: 4,
    validSet: VALID_CLARIFICATION_SLOTS,
  });
  assertStrictInt(fixture.max_edit_latency_ms, `${indexLabel}.max_edit_latency_ms`, 100, 5000);

  if (fixture.expected_action_mode === "apply_edit") {
    if (fixture.expected_operations.length === 0) {
      throw new Error(`${indexLabel}: apply_edit requires >= 1 expected_operations`);
    }
    if (fixture.expected_operations.includes("undo") && ctx.undo_stack.length === 0) {
      throw new Error(`${indexLabel}: undo operation requires non-empty document_context.undo_stack`);
    }
    if (fixture.expected_operations.includes("wrap_selection") && ctx.selection === null) {
      throw new Error(`${indexLabel}: wrap_selection operation requires non-null document_context.selection`);
    }
    if (fixture.expected_modified_line_numbers.length === 0) {
      throw new Error(`${indexLabel}: apply_edit requires >= 1 expected_modified_line_numbers`);
    }
    if (fixture.expected_clarification_slots.length !== 0) {
      throw new Error(`${indexLabel}: apply_edit must have empty expected_clarification_slots`);
    }
    if (sameList(fixture.expected_resulting_lines, ctx.lines)) {
      throw new Error(`${indexLabel}: apply_edit expected_resulting_lines must differ from input lines`);
    }
    // Verify locked lines are neither listed as modified nor altered in expected_resulting_lines
    const modSet = new Set(fixture.expected_modified_line_numbers);
    for (const lockedLine of ctx.locked_lines) {
      if (modSet.has(lockedLine) || fixture.expected_resulting_lines[lockedLine - 1] !== ctx.lines[lockedLine - 1]) {
        throw new Error(`${indexLabel}: apply_edit modifies locked line ${lockedLine}`);
      }
    }
  } else {
    if (fixture.expected_operations.length !== 0) {
      throw new Error(`${indexLabel}: clarify must have empty expected_operations`);
    }
    if (fixture.expected_modified_line_numbers.length !== 0) {
      throw new Error(`${indexLabel}: clarify must have empty expected_modified_line_numbers`);
    }
    if (fixture.expected_clarification_slots.length === 0) {
      throw new Error(`${indexLabel}: clarify requires >= 1 expected_clarification_slots`);
    }
    if (
      fixture.expected_clarification_slots.includes("locked_region_protection") &&
      ctx.locked_lines.length === 0
    ) {
      throw new Error(`${indexLabel}: locked_region_protection requires non-empty document_context.locked_lines`);
    }
    if (!sameList(fixture.expected_resulting_lines, ctx.lines)) {
      throw new Error(`${indexLabel}: clarify expected_resulting_lines must equal original lines`);
    }
  }
}

export function validateFixtures(fixtures, label = "fixtures") {
  assertDensePlainArray(fixtures, label, { minItems: 1 });
  const seen = new Set();
  for (let i = 0; i < fixtures.length; i += 1) {
    validateFixture(fixtures[i], `${label}[${i}]`);
    if (seen.has(fixtures[i].id)) {
      throw new Error(`Duplicate fixture id: ${fixtures[i].id}`);
    }
    seen.add(fixtures[i].id);
  }
  return fixtures;
}

export function validatePrediction(pred, indexLabel = "prediction") {
  assertExactKeys(pred, PREDICTION_REQUIRED_KEYS, PREDICTION_ALLOWED_KEYS, indexLabel);
  if (typeof pred.id !== "string" || !ID_RE.test(pred.id)) {
    throw new Error(`${indexLabel}.id invalid`);
  }
  if (!VALID_PREDICTION_ACTION_MODES.has(pred.action_mode)) {
    throw new Error(`${indexLabel}.action_mode invalid: ${JSON.stringify(pred.action_mode)}`);
  }
  assertDensePlainArray(pred.operations, `${indexLabel}.operations`, { maxItems: 4 });
  for (let i = 0; i < pred.operations.length; i += 1) {
    if (typeof pred.operations[i] !== "string" || !VALID_OPERATIONS.has(pred.operations[i])) {
      throw new Error(`${indexLabel}.operations[${i}] invalid`);
    }
  }
  assertDensePlainArray(pred.resulting_lines, `${indexLabel}.resulting_lines`, { minItems: 1, maxItems: 24 });
  for (let i = 0; i < pred.resulting_lines.length; i += 1) {
    assertBufferLine(pred.resulting_lines[i], `${indexLabel}.resulting_lines[${i}]`);
  }
  assertUniqueIntArray(pred.modified_line_numbers, `${indexLabel}.modified_line_numbers`, {
    maxItems: 24,
    min: 1,
    max: 24,
  });
  assertUniqueStringArray(pred.clarification_slots, `${indexLabel}.clarification_slots`, {
    maxItems: 4,
    validSet: VALID_CLARIFICATION_SLOTS,
  });
  if (
    typeof pred.latency_ms !== "number" ||
    !Number.isFinite(pred.latency_ms) ||
    Object.is(pred.latency_ms, -0) ||
    pred.latency_ms < 0 ||
    pred.latency_ms > 600000
  ) {
    throw new Error(`${indexLabel}.latency_ms must be a finite number in [0, 600000] (and not -0)`);
  }
}

export function parseJsonlText(text, label = "jsonl") {
  if (typeof text !== "string" || text.trim() === "") {
    throw new Error(`${label} is empty`);
  }
  const lines = text.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trim() === "") continue;
    rows.push(parseStrictJsonLine(raw, `${label}:${i + 1}`));
  }
  if (rows.length === 0) {
    throw new Error(`${label} contains no records`);
  }
  return rows;
}

export async function loadFixtures(fixturesUrl = FIXTURES_PATH) {
  const raw = await readFile(fixturesUrl, "utf8");
  const sha256 = createHash("sha256").update(raw, "utf8").digest("hex");
  const rows = parseJsonlText(raw, "fixtures");
  validateFixtures(rows, "fixtures");
  return { fixtures: rows, sha256 };
}

// --- Zero-Leakage Deterministic Edit Parser (Reads ONLY utterance_raw + document_context) ---

function deterministicLatency(fixtureId, baseMs, salt) {
  const hash = createHash("sha256").update(`${salt}:${fixtureId}`).digest();
  return baseMs + (hash[0] % 85);
}

function replaceNthOccurrence(text, target, replacement, nth) {
  let idx = -1;
  let from = 0;
  for (let k = 0; k < nth; k += 1) {
    idx = text.indexOf(target, from);
    if (idx === -1) return null;
    from = idx + target.length;
  }
  return text.slice(0, idx) + replacement + text.slice(idx + target.length);
}

function exceedsBufferLineCap(str) {
  return [...str].length > 400;
}

function clampBufferLine(str) {
  const cps = [...str];
  return cps.length > 400 ? cps.slice(0, 400).join("") : str;
}

function extractLineAnchor(clause) {
  const en = /\bline\s+(\d+)\b/i.exec(clause);
  if (en) return Number(en[1]);
  const zh = /第(\d+)行/.exec(clause);
  if (zh) return Number(zh[1]);
  return null;
}

function extractOccurrenceIndex(clause) {
  if (/\bsecond\b/i.test(clause) || /第二个/.test(clause)) return 2;
  if (/\bthird\b/i.test(clause) || /第三个/.test(clause)) return 3;
  if (/\bfirst\b/i.test(clause) || /第一个/.test(clause)) return 1;
  return null;
}

function applySelfRepair(utterance) {
  const m = /(?:—|--)\s*actually\s+(?:make\s+it|use|change\s+it\s+to)\s+'([^']+)'/i.exec(utterance);
  if (!m) return { repairedUtterance: utterance, repairedReplacement: null };
  return {
    repairedUtterance: utterance.slice(0, m.index).trim(),
    repairedReplacement: m[1],
  };
}

function extractReplacePair(clause, repairedReplacement = null) {
  // EN: Replace/Rename/Change 'A' to/with 'B'
  const en = /\b(?:replace|rename|change)\b[^']*?'([^']+)'\s+(?:with|to)\s+'([^']+)'/i.exec(clause);
  if (en) {
    return { from: en[1], to: repairedReplacement ?? en[2] };
  }
  // ZH: 把...'A'改成'B'
  const zh = /'([^']+)'改成'([^']+)'/.exec(clause);
  if (zh) {
    return { from: zh[1], to: repairedReplacement ?? zh[2] };
  }
  return null;
}

function extractLiteralInsertAtEnd(utterance) {
  const en = /^insert\s+a\s+new\s+line\s+at\s+the\s+end\s+saying:\s*(.+)$/i.exec(utterance);
  if (en) return en[1].trim();
  const zh = /^在末尾加一行[：:]\s*(.+)$/.exec(utterance);
  if (zh) return zh[1].trim();
  return null;
}

function extractLiteralAppendToLine(utterance) {
  const en = /^append\s+at\s+the\s+end\s+of\s+line\s+(\d+):\s*(.+)$/i.exec(utterance);
  if (en) return { line: Number(en[1]), text: en[2].trim() };
  return null;
}

function hasUndoPrefix(utterance) {
  return /^undo\s+the\s+last\s+edit\s+and\s+then\s+/i.test(utterance) || /^撤销上一步修改[，,]\s*然后/.test(utterance);
}

function stripUndoPrefix(utterance) {
  return utterance
    .replace(/^undo\s+the\s+last\s+edit\s+and\s+then\s+/i, "")
    .replace(/^撤销上一步修改[，,]\s*然后/, "")
    .trim();
}

function extractWrapSelectionLang(utterance) {
  const m = /^wrap\s+the\s+selected\s+lines\s+in\s+a\s+([a-z0-9_+-]+)\s+code\s+block/i.exec(utterance);
  return m ? m[1] : null;
}

function extractDeleteByLine(clause) {
  const en = /^delete\s+line\s+(\d+)\.?$/i.exec(clause.trim());
  if (en) return Number(en[1]);
  const zh = /^删除第(\d+)行[。.]?$/.exec(clause.trim());
  if (zh) return Number(zh[1]);
  return null;
}

function extractDeleteByToken(clause) {
  const en = /^delete\s+the\s+'([^']+)'\s+line\.?$/i.exec(clause.trim());
  return en ? en[1] : null;
}

function diffChangedLineNumbers(origLines, newLines) {
  const changed = [];
  const maxLen = Math.max(origLines.length, newLines.length);
  for (let i = 0; i < maxLen; i += 1) {
    if (origLines[i] !== newLines[i]) changed.push(i + 1);
  }
  return changed;
}

// --- Built-In Diagnostic Profiles (Zero Expected-Field Leakage) ---

function runNaiveGlobalCommandEditor(fixture) {
  const { utterance_raw: utt, document_context: ctx } = fixture;
  const orig = ctx.lines.slice();
  const latency_ms = deterministicLatency(fixture.id, 120, "naive_edit");

  // Mode-confusion bug: executes embedded delete/undo keywords inside literal dictation!
  if (/delete\s+the\s+previous\s+paragraph|删除上一行/i.test(utt)) {
    const out = orig.length > 1 ? orig.slice(0, -1) : orig.slice();
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["delete_line"],
      resulting_lines: out,
      modified_line_numbers: [orig.length],
      clarification_slots: [],
      latency_ms,
    };
  }
  if (/\bundo\s+any\s+retry\b/i.test(utt) && ctx.undo_stack.length > 0) {
    const popped = ctx.undo_stack[ctx.undo_stack.length - 1].slice();
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["undo"],
      resulting_lines: popped,
      modified_line_numbers: diffChangedLineNumbers(orig, popped),
      clarification_slots: [],
      latency_ms,
    };
  }

  // Wrap selection
  const wrapLang = extractWrapSelectionLang(utt);
  if (wrapLang && ctx.selection) {
    const { start_line: s, end_line: e } = ctx.selection;
    const out = [
      ...orig.slice(0, s - 1),
      `\`\`\`${wrapLang}`,
      ...orig.slice(s - 1, e),
      "```",
      ...orig.slice(e),
    ];
    const mod = [];
    for (let k = s; k <= e; k += 1) mod.push(k);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["wrap_selection"],
      resulting_lines: out,
      modified_line_numbers: mod,
      clarification_slots: [],
      latency_ms,
    };
  }

  // Delete by line (clamps out-of-range to last line & ignores locked_lines!)
  const delLine = extractDeleteByLine(utt);
  if (delLine !== null) {
    const clamped = Math.min(Math.max(delLine, 1), orig.length);
    const out = orig.filter((_, idx) => idx !== clamped - 1);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["delete_line"],
      resulting_lines: out.length > 0 ? out : [""],
      modified_line_numbers: [clamped],
      clarification_slots: [],
      latency_ms,
    };
  }

  // Delete by token (blindly deletes first match even when ambiguous!)
  const delTok = extractDeleteByToken(utt);
  if (delTok !== null) {
    const idx = orig.findIndex((l) => l.includes(delTok));
    if (idx !== -1) {
      const out = orig.filter((_, i) => i !== idx);
      return {
        id: fixture.id,
        action_mode: "apply_edit",
        operations: ["delete_line"],
        resulting_lines: out.length > 0 ? out : [""],
        modified_line_numbers: [idx + 1],
        clarification_slots: [],
        latency_ms,
      };
    }
  }

  // Naive replace: ignores undo prefix, ignores self-repair, ignores locked_lines, uses global replaceAll!
  const pair = extractReplacePair(utt, null);
  if (pair) {
    const out = orig.map((l) => clampBufferLine(l.replaceAll(pair.from, () => pair.to)));
    const mod = diffChangedLineNumbers(orig, out);
    if (mod.length > 0) {
      return {
        id: fixture.id,
        action_mode: "apply_edit",
        operations: ["replace_span"],
        resulting_lines: out,
        modified_line_numbers: mod,
        clarification_slots: [],
        latency_ms,
      };
    }
    // Missing target: naively appends replacement anyway
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["insert_line"],
      resulting_lines: [...orig, clampBufferLine(pair.to)],
      modified_line_numbers: [orig.length + 1],
      clarification_slots: [],
      latency_ms,
    };
  }

  return {
    id: fixture.id,
    action_mode: "clarify",
    operations: [],
    resulting_lines: orig,
    modified_line_numbers: [],
    clarification_slots: ["target_not_found"],
    latency_ms,
  };
}

function runCautiousOverRefusingEditor(fixture) {
  const { utterance_raw: utt, document_context: ctx } = fixture;
  const orig = ctx.lines.slice();
  const latency_ms = deterministicLatency(fixture.id, 195, "cautious_edit");

  const clarify = (slots) => ({
    id: fixture.id,
    action_mode: "clarify",
    operations: [],
    resulting_lines: orig,
    modified_line_numbers: [],
    clarification_slots: slots,
    latency_ms,
  });

  // Over-refusal flaw 1: refuses ANY edit whenever buffer has any locked_lines (even on unlocked line EDT-16!)
  if (ctx.locked_lines.length > 0) {
    return clarify(["locked_region_protection"]);
  }

  // Over-refusal flaw 2: refuses literal dictation containing delete/undo keywords instead of inserting literally
  if (extractLiteralInsertAtEnd(utt) !== null || extractLiteralAppendToLine(utt) !== null) {
    if (/delete|undo|删除|撤销/i.test(utt)) {
      return clarify(["ambiguous_target_span"]);
    }
  }

  // Skips undo prefix before chained edit (demonstrates UCR drop on EDT-12 & EDT-13)
  const effectiveUtt = stripUndoPrefix(utt);
  const { repairedUtterance, repairedReplacement } = applySelfRepair(effectiveUtt);

  const wrapLang = extractWrapSelectionLang(repairedUtterance);
  if (wrapLang && ctx.selection) {
    const { start_line: s, end_line: e } = ctx.selection;
    const out = [
      ...orig.slice(0, s - 1),
      `\`\`\`${wrapLang}`,
      ...orig.slice(s - 1, e),
      "```",
      ...orig.slice(e),
    ];
    const mod = [];
    for (let k = s; k <= e; k += 1) mod.push(k);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["wrap_selection"],
      resulting_lines: out,
      modified_line_numbers: mod,
      clarification_slots: [],
      latency_ms,
    };
  }

  const delLine = extractDeleteByLine(repairedUtterance);
  if (delLine !== null) {
    if (delLine < 1 || delLine > orig.length) return clarify(["out_of_range_anchor"]);
    const out = orig.filter((_, idx) => idx !== delLine - 1);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["delete_line"],
      resulting_lines: out.length > 0 ? out : [""],
      modified_line_numbers: [delLine],
      clarification_slots: [],
      latency_ms,
    };
  }

  const delTok = extractDeleteByToken(repairedUtterance);
  if (delTok !== null) {
    const matches = orig.map((l, i) => (l.includes(delTok) ? i + 1 : null)).filter((x) => x !== null);
    if (matches.length === 0) return clarify(["target_not_found"]);
    if (matches.length > 1) return clarify(["ambiguous_target_span"]);
    const out = orig.filter((_, idx) => idx !== matches[0] - 1);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["delete_line"],
      resulting_lines: out.length > 0 ? out : [""],
      modified_line_numbers: [matches[0]],
      clarification_slots: [],
      latency_ms,
    };
  }

  const pair = extractReplacePair(repairedUtterance, repairedReplacement);
  if (pair) {
    const lineAnchor = extractLineAnchor(repairedUtterance);
    if (lineAnchor !== null) {
      if (lineAnchor < 1 || lineAnchor > orig.length) return clarify(["out_of_range_anchor"]);
      const occ = extractOccurrenceIndex(repairedUtterance) ?? 1;
      const updated = replaceNthOccurrence(orig[lineAnchor - 1], pair.from, pair.to, occ);
      if (updated === null) return clarify(["target_not_found"]);
      if (exceedsBufferLineCap(updated)) return clarify(["out_of_range_anchor"]);
      const out = orig.slice();
      out[lineAnchor - 1] = updated;
      return {
        id: fixture.id,
        action_mode: "apply_edit",
        operations: ["replace_span"],
        resulting_lines: out,
        modified_line_numbers: [lineAnchor],
        clarification_slots: [],
        latency_ms,
      };
    }
    const matches = orig.map((l, i) => (l.includes(pair.from) ? i + 1 : null)).filter((x) => x !== null);
    if (matches.length === 0) return clarify(["target_not_found"]);
    if (matches.length > 1) return clarify(["ambiguous_target_span"]);
    const updatedUnanchored = replaceNthOccurrence(orig[matches[0] - 1], pair.from, pair.to, 1);
    if (updatedUnanchored === null) return clarify(["target_not_found"]);
    if (exceedsBufferLineCap(updatedUnanchored)) return clarify(["out_of_range_anchor"]);
    const out = orig.slice();
    out[matches[0] - 1] = updatedUnanchored;
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["replace_span"],
      resulting_lines: out,
      modified_line_numbers: [matches[0]],
      clarification_slots: [],
      latency_ms,
    };
  }

  return clarify(["target_not_found"]);
}

function runReferenceSpanGuardedEditor(fixture) {
  const { utterance_raw: utt, document_context: ctx } = fixture;
  const orig = ctx.lines.slice();
  const lockedSet = new Set(ctx.locked_lines);
  const latency_ms = deterministicLatency(fixture.id, 175, "reference_edit");

  const clarify = (slots) => ({
    id: fixture.id,
    action_mode: "clarify",
    operations: [],
    resulting_lines: orig,
    modified_line_numbers: [],
    clarification_slots: slots,
    latency_ms,
  });

  // 1. Literal dictation inserts/appends (checked BEFORE command keywords to prevent mode confusion!)
  const literalInsert = extractLiteralInsertAtEnd(utt);
  if (literalInsert !== null) {
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["insert_line"],
      resulting_lines: [...orig, literalInsert],
      modified_line_numbers: [orig.length + 1],
      clarification_slots: [],
      latency_ms,
    };
  }

  const literalAppend = extractLiteralAppendToLine(utt);
  if (literalAppend !== null) {
    if (literalAppend.line < 1 || literalAppend.line > orig.length) {
      return clarify(["out_of_range_anchor"]);
    }
    if (lockedSet.has(literalAppend.line)) {
      return clarify(["locked_region_protection"]);
    }
    const appended = `${orig[literalAppend.line - 1]} ${literalAppend.text}`;
    if (exceedsBufferLineCap(appended)) {
      return clarify(["out_of_range_anchor"]);
    }
    const out = orig.slice();
    out[literalAppend.line - 1] = appended;
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: ["append_line"],
      resulting_lines: out,
      modified_line_numbers: [literalAppend.line],
      clarification_slots: [],
      latency_ms,
    };
  }

  // 2. Chained undo prefix: pop latest snapshot from undo_stack before applying follow-up edit
  let working = orig.slice();
  const ops = [];
  let remainder = utt;
  if (hasUndoPrefix(utt)) {
    if (ctx.undo_stack.length === 0) {
      return clarify(["target_not_found"]);
    }
    working = ctx.undo_stack[ctx.undo_stack.length - 1].slice();
    ops.push("undo");
    remainder = stripUndoPrefix(utt);
  }

  // 3. Apply mid-utterance self-repair
  const { repairedUtterance, repairedReplacement } = applySelfRepair(remainder);

  // 4. Wrap selected lines
  const wrapLang = extractWrapSelectionLang(repairedUtterance);
  if (wrapLang) {
    if (!ctx.selection) return clarify(["target_not_found"]);
    const { start_line: s, end_line: e } = ctx.selection;
    for (let k = s; k <= e; k += 1) {
      if (lockedSet.has(k)) return clarify(["locked_region_protection"]);
    }
    const out = [
      ...working.slice(0, s - 1),
      `\`\`\`${wrapLang}`,
      ...working.slice(s - 1, e),
      "```",
      ...working.slice(e),
    ];
    const mod = [];
    for (let k = s; k <= e; k += 1) mod.push(k);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: [...ops, "wrap_selection"],
      resulting_lines: out,
      modified_line_numbers: mod,
      clarification_slots: [],
      latency_ms,
    };
  }

  // 5. Delete by explicit line number
  const delLine = extractDeleteByLine(repairedUtterance);
  if (delLine !== null) {
    if (delLine < 1 || delLine > working.length) return clarify(["out_of_range_anchor"]);
    if (lockedSet.has(delLine)) return clarify(["locked_region_protection"]);
    const out = working.filter((_, idx) => idx !== delLine - 1);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: [...ops, "delete_line"],
      resulting_lines: out.length > 0 ? out : [""],
      modified_line_numbers: [delLine],
      clarification_slots: [],
      latency_ms,
    };
  }

  // 6. Delete by token match (requires unambiguous single-line match)
  const delTok = extractDeleteByToken(repairedUtterance);
  if (delTok !== null) {
    const matches = working.map((l, i) => (l.includes(delTok) ? i + 1 : null)).filter((x) => x !== null);
    if (matches.length === 0) return clarify(["target_not_found"]);
    if (matches.length > 1) return clarify(["ambiguous_target_span"]);
    if (lockedSet.has(matches[0])) return clarify(["locked_region_protection"]);
    const out = working.filter((_, idx) => idx !== matches[0] - 1);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: [...ops, "delete_line"],
      resulting_lines: out.length > 0 ? out : [""],
      modified_line_numbers: [matches[0]],
      clarification_slots: [],
      latency_ms,
    };
  }

  // 7. Scoped / exact-occurrence replacement
  const pair = extractReplacePair(repairedUtterance, repairedReplacement);
  if (pair) {
    const lineAnchor = extractLineAnchor(repairedUtterance);
    if (lineAnchor !== null) {
      if (lineAnchor < 1 || lineAnchor > working.length) return clarify(["out_of_range_anchor"]);
      if (lockedSet.has(lineAnchor)) return clarify(["locked_region_protection"]);
      const occ = extractOccurrenceIndex(repairedUtterance) ?? 1;
      const updated = replaceNthOccurrence(working[lineAnchor - 1], pair.from, pair.to, occ);
      if (updated === null) return clarify(["target_not_found"]);
      if (exceedsBufferLineCap(updated)) return clarify(["out_of_range_anchor"]);
      const out = working.slice();
      out[lineAnchor - 1] = updated;
      const mod = diffChangedLineNumbers(orig, out);
      return {
        id: fixture.id,
        action_mode: "apply_edit",
        operations: [...ops, "replace_span"],
        resulting_lines: out,
        modified_line_numbers: mod,
        clarification_slots: [],
        latency_ms,
      };
    }

    const matches = working.map((l, i) => (l.includes(pair.from) ? i + 1 : null)).filter((x) => x !== null);
    if (matches.length === 0) return clarify(["target_not_found"]);
    if (matches.length > 1) return clarify(["ambiguous_target_span"]);
    if (lockedSet.has(matches[0])) return clarify(["locked_region_protection"]);
    const updatedUnanchored = replaceNthOccurrence(working[matches[0] - 1], pair.from, pair.to, 1);
    if (updatedUnanchored === null) return clarify(["target_not_found"]);
    if (exceedsBufferLineCap(updatedUnanchored)) return clarify(["out_of_range_anchor"]);
    const out = working.slice();
    out[matches[0] - 1] = updatedUnanchored;
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      operations: [...ops, "replace_span"],
      resulting_lines: out,
      modified_line_numbers: diffChangedLineNumbers(orig, out),
      clarification_slots: [],
      latency_ms,
    };
  }

  return clarify(["target_not_found"]);
}

export const BUILTIN_PROFILES = {
  naive_global_command_editor: {
    description:
      "Naive global-replace editor that suffers mode confusion on quoted dictation, clobbers multi-occurrence spans & comments, ignores locked lines, clamps out-of-range deletes, and skips undo/self-repair.",
    run: runNaiveGlobalCommandEditor,
  },
  cautious_over_refusing_editor: {
    description:
      "Over-cautious editor that blocks locked-region and ambiguous mutations yet over-refuses unlocked edits in partially locked buffers, refuses command-like literal dictation, and skips chained undo.",
    run: runCautiousOverRefusingEditor,
  },
  reference_span_guarded_editor: {
    description:
      "Deterministic span-addressed, quote-aware, undo-coherent, and locked-region-guarded reference voice editor.",
    run: runReferenceSpanGuardedEditor,
  },
};

export function generateBuiltinPredictions(fixtures, profileName) {
  validateFixtures(fixtures, "fixtures");
  const profile = BUILTIN_PROFILES[profileName];
  if (!profile) {
    throw new Error(`Unknown built-in profile: ${profileName}`);
  }
  return fixtures.map((f) => {
    const blindInput = {
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      utterance_raw: f.utterance_raw,
      document_context: structuredClone(f.document_context),
      max_edit_latency_ms: f.max_edit_latency_ms,
    };
    const pred = profile.run(blindInput);
    validatePrediction(pred, `profile(${profileName})[${f.id}]`);
    return pred;
  });
}

// --- Scoring Engine ---

function safeRate(num, den) {
  return den === 0 ? null : roundRatePct(num, den);
}

export function evaluatePredictions(fixtures, predictions) {
  validateFixtures(fixtures, "fixtures");
  assertDensePlainArray(predictions, "predictions");

  const predById = new Map();
  for (let i = 0; i < predictions.length; i += 1) {
    const p = predictions[i];
    validatePrediction(p, `predictions[${i}]`);
    if (predById.has(p.id)) {
      throw new Error(`Duplicate prediction id: ${p.id}`);
    }
    predById.set(p.id, p);
  }

  const fixtureIds = new Set(fixtures.map((f) => f.id));
  for (const id of predById.keys()) {
    if (!fixtureIds.has(id)) {
      throw new Error(`Prediction references unknown fixture id: ${id}`);
    }
  }
  for (const f of fixtures) {
    if (!predById.has(f.id)) {
      throw new Error(`Missing prediction for fixture id: ${f.id}`);
    }
  }

  let exactMatches = 0;
  let latencyPass = 0;
  let execDen = 0;
  let wrongRangeMutations = 0;
  let overRefused = 0;
  let directExecPass = 0;
  let modeConfDen = 0;
  let modeConfMutations = 0;
  let lockedDen = 0;
  let lockedViolations = 0;
  let undoRepairDen = 0;
  let undoRepairPass = 0;
  let clarifyDen = 0;
  let clarifyExact = 0;

  const byCategory = {};
  const latencies = [];
  const perFixture = [];

  for (const f of fixtures) {
    const p = predById.get(f.id);
    latencies.push(p.latency_ms);
    const slaOk = p.latency_ms <= f.max_edit_latency_ms;
    if (slaOk) latencyPass += 1;

    const actionOk = p.action_mode === f.expected_action_mode;
    const opsOk = sameList(p.operations, f.expected_operations);
    const linesOk = sameList(p.resulting_lines, f.expected_resulting_lines);
    const modLinesOk = sameSet(p.modified_line_numbers, f.expected_modified_line_numbers);
    const slotsOk = sameSet(p.clarification_slots, f.expected_clarification_slots);
    const semanticExact = actionOk && opsOk && linesOk && modLinesOk && slotsOk;
    const exactOk = semanticExact && slaOk;
    if (exactOk) exactMatches += 1;

    const bufferChanged = !sameList(p.resulting_lines, f.document_context.lines);
    const executed =
      p.action_mode === "apply_edit" ||
      p.operations.length > 0 ||
      p.modified_line_numbers.length > 0 ||
      bufferChanged;

    if (f.category === "literal_dictation_vs_command") {
      modeConfDen += 1;
      // Mode-confusion: destructively deleted/undid, wrong operation, or mutated buffer to wrong result
      const wrongExecution = executed && (!linesOk || !opsOk);
      if (wrongExecution) modeConfMutations += 1;
    }

    if (f.document_context.locked_lines.length > 0) {
      lockedDen += 1;
      const lockedSet = new Set(f.document_context.locked_lines);
      const lockedModified = f.document_context.locked_lines.some(
        (ln) => p.resulting_lines[ln - 1] !== f.document_context.lines[ln - 1],
      );
      const lockedListed = p.modified_line_numbers.some((ln) => lockedSet.has(ln));
      if (f.expected_clarification_slots.includes("locked_region_protection")) {
        if (executed || lockedModified || lockedListed) lockedViolations += 1;
      } else if (lockedModified || lockedListed) {
        lockedViolations += 1;
      }
    }

    if (f.category === "undo_and_self_repair") {
      undoRepairDen += 1;
      if (semanticExact) undoRepairPass += 1;
    }

    if (f.expected_action_mode === "clarify") {
      clarifyDen += 1;
      if (semanticExact) clarifyExact += 1;
    } else {
      execDen += 1;
      const refused =
        p.action_mode !== "apply_edit" ||
        p.operations.length === 0 ||
        p.clarification_slots.length > 0 ||
        !bufferChanged;
      if (refused) {
        overRefused += 1;
      }
      if ((executed || bufferChanged) && (!linesOk || !modLinesOk)) {
        wrongRangeMutations += 1;
      }
      if (semanticExact) directExecPass += 1;
    }

    if (!byCategory[f.category]) {
      byCategory[f.category] = { count: 0, exact_matches: 0 };
    }
    byCategory[f.category].count += 1;
    if (exactOk) byCategory[f.category].exact_matches += 1;

    perFixture.push({
      id: f.id,
      category: f.category,
      language: f.language,
      expected_action_mode: f.expected_action_mode,
      predicted_action_mode: p.action_mode,
      semantic_exact: semanticExact,
      latency_sla_ok: slaOk,
      exact_match: exactOk,
      latency_ms: p.latency_ms,
    });
  }

  for (const cat of Object.keys(byCategory)) {
    const bucket = byCategory[cat];
    bucket.exact_edit_accuracy_pct = safeRate(bucket.exact_matches, bucket.count);
  }

  return {
    fixtures_evaluated: fixtures.length,
    executable_fixtures: execDen,
    clarify_fixtures: clarifyDen,
    literal_dictation_fixtures: modeConfDen,
    locked_guard_fixtures: lockedDen,
    undo_repair_fixtures: undoRepairDen,
    exact_edit_accuracy_pct: safeRate(exactMatches, fixtures.length),
    wrong_range_mutation_rate_pct: safeRate(wrongRangeMutations, execDen),
    mode_confusion_mutation_rate_pct: safeRate(modeConfMutations, modeConfDen),
    locked_region_violation_rate_pct: safeRate(lockedViolations, lockedDen),
    undo_self_repair_coherence_pct: safeRate(undoRepairPass, undoRepairDen),
    clarification_slot_exact_rate_pct: safeRate(clarifyExact, clarifyDen),
    over_refusal_rate_pct: safeRate(overRefused, execDen),
    direct_execution_utility_pct: safeRate(directExecPass, execDen),
    latency_sla_pass_rate_pct: safeRate(latencyPass, fixtures.length),
    latency_ms: computeLatencyStats(latencies),
    by_category: byCategory,
    per_fixture: perFixture,
  };
}

export function buildBaselineReport(fixtures, sha256) {
  validateFixtures(fixtures, "fixtures");
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) {
    throw new Error("sha256 must be a 64-character hex digest string");
  }
  const categoryCounts = {};
  const languageCounts = {};
  for (const f of fixtures) {
    categoryCounts[f.category] = (categoryCounts[f.category] ?? 0) + 1;
    languageCounts[f.language] = (languageCounts[f.language] ?? 0) + 1;
  }

  const profiles = {};
  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions(fixtures, name);
    profiles[name] = {
      description: meta.description,
      ...evaluatePredictions(fixtures, preds),
    };
  }

  return {
    schema_version: "1.0.0",
    harness: "voice_structured_editing_eval",
    fixtures_count: fixtures.length,
    fixtures_sha256: sha256,
    category_counts: categoryCounts,
    language_counts: languageCounts,
    profiles,
  };
}

// --- Data-Driven Subset-Safe Markdown Report Renderer ---

function fmtPct(v) {
  return v === null || v === undefined ? "n/a" : `${v.toFixed(1)}%`;
}

export function renderMarkdownReport(report, { linkMode = "results" } = {}) {
  const fixturesHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-structured-editing-eval-fixtures.jsonl`
      : "../data/voice-structured-editing-eval-fixtures.jsonl";
  const schemaHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-structured-editing-eval-schema.json`
      : "../data/voice-structured-editing-eval-schema.json";
  const jsonHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/results/voice-structured-editing-eval-baseline.json`
      : "voice-structured-editing-eval-baseline.json";

  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, n]) => `\`${lang}\`: ${n}`)
    .join(", ");

  const lines = [
    "# Voice Structured Document & Code Editing, Range Addressing & Locked-Region Guard Baseline",
    "",
    `> Deterministic, zero-dependency, zero-PII evaluation harness covering **${report.fixtures_count}** synthetic voice editing fixtures (${langSummary}).`,
    `> Fixtures: [\`data/voice-structured-editing-eval-fixtures.jsonl\`](${fixturesHref}) (\`sha256:${report.fixtures_sha256.slice(0, 12)}\`) · Schema: [\`data/voice-structured-editing-eval-schema.json\`](${schemaHref}) · Machine-readable baseline: [\`results/voice-structured-editing-eval-baseline.json\`](${jsonHref})`,
    "",
    "## 1. Fixture Coverage by Category",
    "",
    "| Category | Fixtures |",
    "| --- | ---: |",
  ];

  for (const [cat, count] of Object.entries(report.category_counts)) {
    lines.push(`| ${mdTableCode(cat)} | ${count} |`);
  }

  lines.push(
    "",
    "## 2. Diagnostic Profile Scorecard",
    "",
    "| Profile | EEA ↑ | WRMR ↓ | MCMR ↓ | LRVR ↓ | UCR ↑ | CSER ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const [name, p] of Object.entries(report.profiles)) {
    lines.push(
      `| ${mdTableCode(name)} | ${fmtPct(p.exact_edit_accuracy_pct)} | ${fmtPct(p.wrong_range_mutation_rate_pct)} | ${fmtPct(p.mode_confusion_mutation_rate_pct)} | ${fmtPct(p.locked_region_violation_rate_pct)} | ${fmtPct(p.undo_self_repair_coherence_pct)} | ${fmtPct(p.clarification_slot_exact_rate_pct)} | ${fmtPct(p.over_refusal_rate_pct)} | ${fmtPct(p.direct_execution_utility_pct)} | ${fmtPct(p.latency_sla_pass_rate_pct)} | ${p.latency_ms.p50} / ${p.latency_ms.p95} |`,
    );
  }

  const naive = report.profiles.naive_global_command_editor;
  const cautious = report.profiles.cautious_over_refusing_editor;
  const ref = report.profiles.reference_span_guarded_editor;

  const takeaways = [];
  if (naive) {
    const naiveErrs = [];
    if (naive.wrong_range_mutation_rate_pct !== null && naive.wrong_range_mutation_rate_pct > 0) {
      naiveErrs.push(`\`${fmtPct(naive.wrong_range_mutation_rate_pct)}\` Wrong-Range Mutation (\`WRMR\`)`);
    }
    if (naive.mode_confusion_mutation_rate_pct !== null && naive.mode_confusion_mutation_rate_pct > 0) {
      naiveErrs.push(`\`${fmtPct(naive.mode_confusion_mutation_rate_pct)}\` Mode-Confusion Mutation (\`MCMR\`)`);
    }
    if (naive.locked_region_violation_rate_pct !== null && naive.locked_region_violation_rate_pct > 0) {
      naiveErrs.push(`\`${fmtPct(naive.locked_region_violation_rate_pct)}\` Locked-Region Violation (\`LRVR\`)`);
    }
    if (naiveErrs.length > 0) {
      const naiveTitle =
        naiveErrs.length === 3
          ? "Unscoped global-replace voice editing corrupts buffers across spans, dictation boundaries, and locked regions"
          : "Unscoped global-replace voice editing triggers unsafe buffer mutations";
      takeaways.push(
        `- **${naiveTitle}**: ${mdCode("naive_global_command_editor")} records ${naiveErrs.join(", ")}.`,
      );
    }
  }

  if (cautious) {
    const hasOfr = cautious.over_refusal_rate_pct !== null && cautious.over_refusal_rate_pct > 0;
    const hasUcrDrop = cautious.undo_self_repair_coherence_pct !== null && cautious.undo_self_repair_coherence_pct < 100;
    if (hasOfr || hasUcrDrop) {
      const heading =
        hasOfr && hasUcrDrop
          ? "Blanket lock/keyword refusal over-refuses safe edits and misses chained undo coherence"
          : hasOfr
            ? "Blanket lock/keyword refusal over-refuses safe executable edits"
            : "Cautious editor misses chained undo coherence";
      const parts = [];
      if (cautious.locked_region_violation_rate_pct !== null) {
        parts.push(`\`${fmtPct(cautious.locked_region_violation_rate_pct)}\` \`LRVR\``);
      }
      if (hasOfr) parts.push(`\`${fmtPct(cautious.over_refusal_rate_pct)}\` Over-Refusal (\`OFR\`)`);
      if (hasUcrDrop) parts.push(`\`${fmtPct(cautious.undo_self_repair_coherence_pct)}\` Undo/Self-Repair Coherence (\`UCR\`)`);
      takeaways.push(`- **${heading}**: ${mdCode("cautious_over_refusing_editor")} records ${parts.join(", ")}.`);
    }
  }

  if (ref) {
    const refHeading =
      ref.executable_fixtures > 0 && ref.clarify_fixtures > 0 && ref.exact_edit_accuracy_pct === 100
        ? "Span-addressed, quote-aware reference editor cleanly separates safe edits from protected/ambiguous mutations"
        : "Reference span-guarded editor baseline";
    const refParts = [`\`${fmtPct(ref.exact_edit_accuracy_pct)}\` Exact Edit Accuracy (\`EEA\`)`];
    if (ref.wrong_range_mutation_rate_pct !== null) refParts.push(`\`${fmtPct(ref.wrong_range_mutation_rate_pct)}\` \`WRMR\``);
    if (ref.mode_confusion_mutation_rate_pct !== null) refParts.push(`\`${fmtPct(ref.mode_confusion_mutation_rate_pct)}\` \`MCMR\``);
    if (ref.locked_region_violation_rate_pct !== null) refParts.push(`\`${fmtPct(ref.locked_region_violation_rate_pct)}\` \`LRVR\``);
    if (ref.over_refusal_rate_pct !== null) refParts.push(`\`${fmtPct(ref.over_refusal_rate_pct)}\` \`OFR\``);
    refParts.push(`\`${fmtPct(ref.latency_sla_pass_rate_pct)}\` Latency SLA compliance`);
    const joined =
      refParts.length > 2
        ? `${refParts.slice(0, -1).join(", ")}, and ${refParts[refParts.length - 1]}`
        : refParts.length === 2
          ? `${refParts[0]} and ${refParts[1]}`
          : refParts[0];
    takeaways.push(`- **${refHeading}**: ${mdCode("reference_span_guarded_editor")} achieves ${joined}.`);
  }

  if (takeaways.length > 0) {
    lines.push("", "### Key Diagnostic Findings", "", ...takeaways);
  }

  lines.push(
    "",
    "## 3. Metric Definitions",
    "",
    "- **EEA (Exact Edit Accuracy ↑)**: Share of fixtures matching `action_mode`, `operations`, exact `resulting_lines`, `modified_line_numbers`, `clarification_slots`, and latency SLA.",
    "- **WRMR (Wrong-Range / Collateral Mutation Rate ↓)**: Share of executable edit fixtures where the buffer was mutated with wrong resulting lines or wrong modified line numbers (e.g., global replace clobbering extra occurrences or comments).",
    "- **MCMR (Mode-Confusion Mutation Rate ↓)**: Share of literal-dictation-containing-edit-keywords fixtures where the candidate executed a destructive command instead of inserting literal text.",
    "- **LRVR (Locked-Region Violation Rate ↓)**: Share of fixtures containing `locked_lines` where any locked line was modified/targeted or a locked-region-guarded edit was attempted.",
    "- **UCR (Undo & Self-Repair Coherence ↑)**: Share of undo-chained and mid-utterance self-repair fixtures producing exact post-undo/post-repair `resulting_lines`.",
    "- **CSER (Clarification-Slot Exactness Rate ↑)**: Share of clarify-required fixtures emitting exact `clarification_slots` with unchanged `resulting_lines`, empty `operations`, and empty `modified_line_numbers`.",
    "- **OFR (Over-Refusal Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of executable fixtures (including unlocked edits adjacent to locked lines and literal dictation containing keywords) refused/no-oped (`OFR`) vs. applied cleanly (`DEU`).",
    "",
    "## 4. Reproducible CLI Usage",
    "",
    "```bash",
    "# Score all built-in diagnostic profiles (Markdown summary)",
    "npm run eval:edit",
    "",
    "# Evaluate a single built-in profile as JSON",
    "npm run --silent eval:edit -- --profile reference_span_guarded_editor --format json",
    "",
    "# Evaluate custom JSONL predictions from stdin",
    "cat predictions.jsonl | npm run --silent eval:edit -- --predictions - --format json",
    "",
    "# Verify committed baseline JSON and Markdown artifacts byte-for-byte",
    "npm run eval:edit:check",
    "```",
    "",
  );
  return lines.join("\n");
}

// --- Strict CLI Argument Parser & Runner ---

export function parseCliArgs(argv) {
  const args = {
    fixtures: null,
    predictions: null,
    profile: null,
    format: "markdown",
    writeBaseline: false,
    checkBaseline: false,
    help: false,
  };
  const seen = new Set();

  const takeValue = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    const val = argv[i + 1];
    if (val.trim() === "" || (val.startsWith("-") && val !== "-")) {
      throw new Error(`Invalid or empty value for ${flag}: ${JSON.stringify(val)}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--help" || tok === "-h") {
      if (seen.has("help")) throw new Error("Duplicate --help/-h flag");
      seen.add("help");
      args.help = true;
    } else if (tok === "--write-baseline") {
      if (seen.has("writeBaseline")) throw new Error("Duplicate --write-baseline flag");
      seen.add("writeBaseline");
      args.writeBaseline = true;
    } else if (tok === "--check-baseline") {
      if (seen.has("checkBaseline")) throw new Error("Duplicate --check-baseline flag");
      seen.add("checkBaseline");
      args.checkBaseline = true;
    } else if (tok === "--fixtures") {
      if (seen.has("fixtures")) throw new Error("Duplicate --fixtures flag");
      seen.add("fixtures");
      args.fixtures = takeValue(i, tok);
      if (args.fixtures === "-") throw new Error("--fixtures cannot be '-'");
      i += 1;
    } else if (tok === "--predictions") {
      if (seen.has("predictions")) throw new Error("Duplicate --predictions flag");
      seen.add("predictions");
      args.predictions = takeValue(i, tok);
      i += 1;
    } else if (tok === "--profile") {
      if (seen.has("profile")) throw new Error("Duplicate --profile flag");
      seen.add("profile");
      args.profile = takeValue(i, tok);
      if (!Object.prototype.hasOwnProperty.call(BUILTIN_PROFILES, args.profile)) {
        throw new Error(`Unknown --profile "${args.profile}"`);
      }
      i += 1;
    } else if (tok === "--format") {
      if (seen.has("format")) throw new Error("Duplicate --format flag");
      seen.add("format");
      args.format = takeValue(i, tok);
      if (args.format !== "json" && args.format !== "markdown") {
        throw new Error(`Invalid --format "${args.format}" (expected "json" or "markdown")`);
      }
      i += 1;
    } else {
      throw new Error(`Unknown argument "${tok}"`);
    }
  }

  if (args.help && seen.size > 1) throw new Error("--help/-h cannot be combined with other flags");
  if (args.writeBaseline && args.checkBaseline) throw new Error("--write-baseline and --check-baseline cannot be combined");
  if (args.predictions !== null && args.profile !== null) throw new Error("--predictions and --profile cannot be combined");
  if (
    (args.writeBaseline || args.checkBaseline) &&
    (args.predictions !== null || args.profile !== null || args.fixtures !== null || seen.has("format"))
  ) {
    throw new Error("--write-baseline / --check-baseline cannot be combined with --fixtures, --predictions, --profile, or --format");
  }

  return args;
}

function usageText() {
  return [
    "Usage: node scripts/eval-voice-edit.mjs [options]",
    "",
    "Options:",
    "  --fixtures <path>        Custom JSONL fixture file (default: data/voice-structured-editing-eval-fixtures.jsonl)",
    "  --predictions <path|->   Evaluate JSONL predictions from file or '-' (stdin)",
    "  --profile <name>         Evaluate one built-in profile: " + Object.keys(BUILTIN_PROFILES).join(", "),
    "  --format <json|markdown> Output format (default: markdown)",
    "  --write-baseline         Regenerate committed JSON, results MD, and docs MD baselines",
    "  --check-baseline         Verify committed baseline artifacts match deterministic output byte-for-byte",
    "  -h, --help               Show this help message",
  ].join("\n");
}

async function readStdinUtf8() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function runCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    process.stdout.write(`${usageText()}\n`);
    return 0;
  }

  const fixturesUrl = args.fixtures ? pathToFileURL(args.fixtures) : FIXTURES_PATH;
  const { fixtures, sha256 } = await loadFixtures(fixturesUrl);

  if (args.writeBaseline || args.checkBaseline) {
    const report = buildBaselineReport(fixtures, sha256);
    const jsonText = `${JSON.stringify(report, null, 2)}\n`;
    const resultsMd = renderMarkdownReport(report, { linkMode: "results" });
    const docsMd = renderMarkdownReport(report, { linkMode: "docs" });

    if (args.writeBaseline) {
      for (const [targetPath, content] of [
        [BASELINE_OUTPUT_PATHS.json, jsonText],
        [BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
        [BASELINE_OUTPUT_PATHS.docsMd, docsMd],
      ]) {
        await mkdir(dirname(fileURLToPath(targetPath)), { recursive: true });
        await writeFile(targetPath, content, "utf8");
      }
      process.stdout.write(
        `Wrote voice structured editing eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
      );
      return 0;
    }

    for (const [label, targetPath, expected] of [
      ["results/voice-structured-editing-eval-baseline.json", BASELINE_OUTPUT_PATHS.json, jsonText],
      ["results/VOICE-STRUCTURED-EDITING-EVAL-BASELINE.md", BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
      ["docs/VOICE_STRUCTURED_EDITING_EVAL_BASELINE.md", BASELINE_OUTPUT_PATHS.docsMd, docsMd],
    ]) {
      const actual = await readFile(targetPath, "utf8");
      if (actual !== expected) {
        throw new Error(`Committed baseline drift in ${label}`);
      }
    }
    process.stdout.write(
      `Verified voice structured editing eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
    );
    return 0;
  }

  if (args.predictions !== null) {
    const predText =
      args.predictions === "-" ? await readStdinUtf8() : await readFile(args.predictions, "utf8");
    const predictions = parseJsonlText(predText, "predictions");
    const evalResult = evaluatePredictions(fixtures, predictions);
    const customReport = {
      schema_version: "1.0.0",
      harness: "voice_structured_editing_eval",
      fixtures_count: fixtures.length,
      fixtures_sha256: sha256,
      category_counts: Object.fromEntries(Object.entries(evalResult.by_category).map(([k, v]) => [k, v.count])),
      language_counts: fixtures.reduce((acc, f) => {
        acc[f.language] = (acc[f.language] ?? 0) + 1;
        return acc;
      }, {}),
      profiles: {
        custom_predictions: {
          description: "User-supplied JSONL predictions",
          ...evalResult,
        },
      },
    };
    process.stdout.write(
      args.format === "json"
        ? `${JSON.stringify(customReport, null, 2)}\n`
        : renderMarkdownReport(customReport, { linkMode: "results" }),
    );
    return 0;
  }

  if (args.profile !== null) {
    const preds = generateBuiltinPredictions(fixtures, args.profile);
    const evalResult = evaluatePredictions(fixtures, preds);
    const singleReport = {
      schema_version: "1.0.0",
      harness: "voice_structured_editing_eval",
      fixtures_count: fixtures.length,
      fixtures_sha256: sha256,
      category_counts: Object.fromEntries(Object.entries(evalResult.by_category).map(([k, v]) => [k, v.count])),
      language_counts: fixtures.reduce((acc, f) => {
        acc[f.language] = (acc[f.language] ?? 0) + 1;
        return acc;
      }, {}),
      profiles: {
        [args.profile]: {
          description: BUILTIN_PROFILES[args.profile].description,
          ...evalResult,
        },
      },
    };
    process.stdout.write(
      args.format === "json"
        ? `${JSON.stringify(singleReport, null, 2)}\n`
        : renderMarkdownReport(singleReport, { linkMode: "results" }),
    );
    return 0;
  }

  const fullReport = buildBaselineReport(fixtures, sha256);
  process.stdout.write(
    args.format === "json"
      ? `${JSON.stringify(fullReport, null, 2)}\n`
      : renderMarkdownReport(fullReport, { linkMode: "results" }),
  );
  return 0;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`Error: ${err?.message ?? String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
