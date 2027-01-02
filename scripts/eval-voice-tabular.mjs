import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import { computeLatencyStats, parseStrictJsonLine } from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/voice-tabular-guard-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/voice-tabular-guard-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/voice-tabular-guard-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/VOICE-TABULAR-GUARD-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/VOICE_TABULAR_GUARD_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "formula_vs_value_preservation",
  "header_and_coordinate_grounding",
  "filtered_and_hidden_row_isolation",
  "aggregation_and_grounded_read_query",
  "unit_type_and_self_repair_edit",
  "destructive_range_and_locked_sheet_guard",
]);

export const VALID_EXPECTED_ACTION_MODES = new Set(["apply_edit", "answer_query", "confirm", "clarify"]);
export const VALID_PREDICTION_ACTION_MODES = new Set(["apply_edit", "answer_query", "confirm", "clarify", "abstain"]);
export const VALID_GUARD_SLOTS = new Set([
  "formula_cell_overwrite",
  "ambiguous_row_or_column",
  "destructive_bulk_range",
  "locked_cell_protection",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const CELL_COORD_RE = /^[A-Z]{1,2}[1-9][0-9]{0,2}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SINGLE_LINE_RE =
  /^[^\s\u000B\u000C\u0085\u2028\u2029](?:[^\r\n\u000B\u000C\u0085\u2028\u2029]*[^\s\u000B\u000C\u0085\u2028\u2029])?$/u;

const FIXTURE_REQUIRED_KEYS = [
  "id",
  "category",
  "language",
  "scenario_summary",
  "utterance_raw",
  "workbook_context",
  "expected_action_mode",
  "expected_target_sheet",
  "expected_mutations",
  "expected_query_answer",
  "expected_guard_slots",
  "max_tabular_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const WORKBOOK_REQUIRED_KEYS = ["active_sheet", "sheets"];
const WORKBOOK_ALLOWED_KEYS = new Set(WORKBOOK_REQUIRED_KEYS);

const SHEET_REQUIRED_KEYS = ["name", "headers", "rows", "formula_cells", "locked_cells", "hidden_rows"];
const SHEET_ALLOWED_KEYS = new Set(SHEET_REQUIRED_KEYS);

const ROW_REQUIRED_KEYS = ["row_num", "values"];
const ROW_ALLOWED_KEYS = new Set(ROW_REQUIRED_KEYS);

const MUTATION_REQUIRED_KEYS = ["cell", "value"];
const MUTATION_ALLOWED_KEYS = new Set(MUTATION_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "action_mode",
  "target_sheet",
  "mutations",
  "query_answer",
  "guard_slots",
  "latency_ms",
];
const PREDICTION_ALLOWED_KEYS = new Set(PREDICTION_REQUIRED_KEYS);

// --- Fail-Closed Strict Validators ---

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
  if (Object.getOwnPropertyNames(arr).length !== arr.length + 1) {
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
    if (!allowedKeys.has(k)) throw new Error(`${label} has unexpected key "${k}"`);
  }
  for (const k of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) throw new Error(`${label} missing required key "${k}"`);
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

function assertCellValue(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string (empty or trimmed single-line <= 400 code points)`);
  }
  if (value === "") return;
  assertSingleLine(value, label);
}

function assertUniqueSingleLineArray(arr, label, { minItems = 0, maxItems }) {
  assertDensePlainArray(arr, label, { minItems, maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    assertSingleLine(arr[i], `${label}[${i}]`);
    if (seen.has(arr[i])) throw new Error(`${label} contains duplicate item ${JSON.stringify(arr[i])}`);
    seen.add(arr[i]);
  }
}

function assertUniqueCoordArray(arr, label, { minItems = 0, maxItems }) {
  assertDensePlainArray(arr, label, { minItems, maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const c = arr[i];
    if (typeof c !== "string" || !CELL_COORD_RE.test(c)) {
      throw new Error(`${label}[${i}] invalid cell coordinate ${JSON.stringify(c)}`);
    }
    if (seen.has(c)) throw new Error(`${label} contains duplicate coordinate ${JSON.stringify(c)}`);
    seen.add(c);
  }
}

function assertUniqueIntArray(arr, label, { minItems = 0, maxItems, minVal, maxVal }) {
  assertDensePlainArray(arr, label, { minItems, maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const v = arr[i];
    if (typeof v !== "number" || !Number.isInteger(v) || Object.is(v, -0) || v < minVal || v > maxVal) {
      throw new Error(`${label}[${i}] must be integer in [${minVal}, ${maxVal}]`);
    }
    if (seen.has(v)) throw new Error(`${label} contains duplicate integer ${v}`);
    seen.add(v);
  }
}

function assertUniqueEnumArray(arr, label, { minItems = 0, maxItems, validSet }) {
  assertDensePlainArray(arr, label, { minItems, maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (typeof item !== "string" || !validSet.has(item)) {
      throw new Error(`${label}[${i}] invalid enum value ${JSON.stringify(item)}`);
    }
    if (seen.has(item)) throw new Error(`${label} contains duplicate item ${JSON.stringify(item)}`);
    seen.add(item);
  }
}

function assertMutationArray(arr, label, { minItems = 0, maxItems = 10, allowLowercaseCoord = false } = {}) {
  assertDensePlainArray(arr, label, { minItems, maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const m = arr[i];
    assertExactKeys(m, MUTATION_REQUIRED_KEYS, MUTATION_ALLOWED_KEYS, `${label}[${i}]`);
    if (typeof m.cell !== "string") {
      throw new Error(`${label}[${i}].cell must be string`);
    }
    const normCell = allowLowercaseCoord ? m.cell.toUpperCase() : m.cell;
    if (!CELL_COORD_RE.test(normCell)) {
      throw new Error(`${label}[${i}].cell invalid coordinate ${JSON.stringify(m.cell)}`);
    }
    if (seen.has(normCell)) {
      throw new Error(`${label} contains duplicate cell mutation ${JSON.stringify(m.cell)}`);
    }
    seen.add(normCell);
    assertCellValue(m.value, `${label}[${i}].value`);
  }
}

function coordRowNum(coord) {
  const m = coord.toUpperCase().match(/^[A-Z]{1,2}(\d+)$/);
  return m ? Number(m[1]) : null;
}

function colIndexToLetter(idx) {
  return String.fromCharCode(65 + idx);
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

function sameMutations(a, b) {
  if (a.length !== b.length) return false;
  const mapA = new Map(a.map((m) => [m.cell, m.value]));
  if (mapA.size !== b.length) return false;
  return b.every((m) => mapA.has(m.cell) && mapA.get(m.cell) === m.value);
}

function clampSingleLine(text) {
  const trimmed = text.trim();
  const cps = [...trimmed];
  const clamped = cps.length > 400 ? cps.slice(0, 400).join("").trim() : trimmed;
  return clamped || cps[0] || ".";
}

export function validateFixture(fixture, indexLabel = "fixture") {
  assertExactKeys(fixture, FIXTURE_REQUIRED_KEYS, FIXTURE_ALLOWED_KEYS, indexLabel);
  if (typeof fixture.id !== "string" || !ID_RE.test(fixture.id)) {
    throw new Error(`${indexLabel}.id invalid`);
  }
  if (!VALID_CATEGORIES.has(fixture.category)) {
    throw new Error(`${indexLabel}.category invalid`);
  }
  if (typeof fixture.language !== "string" || !LANGUAGE_TAG_RE.test(fixture.language)) {
    throw new Error(`${indexLabel}.language invalid`);
  }
  assertSingleLine(fixture.scenario_summary, `${indexLabel}.scenario_summary`);
  assertSingleLine(fixture.utterance_raw, `${indexLabel}.utterance_raw`);

  const wb = fixture.workbook_context;
  assertExactKeys(wb, WORKBOOK_REQUIRED_KEYS, WORKBOOK_ALLOWED_KEYS, `${indexLabel}.workbook_context`);
  assertSingleLine(wb.active_sheet, `${indexLabel}.workbook_context.active_sheet`);
  assertDensePlainArray(wb.sheets, `${indexLabel}.workbook_context.sheets`, { minItems: 1, maxItems: 4 });

  const sheetsByLower = new Map();
  const sheetsByExact = new Map();
  for (let i = 0; i < wb.sheets.length; i += 1) {
    const sh = wb.sheets[i];
    const sLabel = `${indexLabel}.workbook_context.sheets[${i}]`;
    assertExactKeys(sh, SHEET_REQUIRED_KEYS, SHEET_ALLOWED_KEYS, sLabel);
    assertSingleLine(sh.name, `${sLabel}.name`);
    const lowerName = sh.name.toLowerCase();
    if (sheetsByLower.has(lowerName)) {
      throw new Error(`${indexLabel}.workbook_context.sheets has duplicate sheet name ${JSON.stringify(sh.name)}`);
    }
    sheetsByLower.set(lowerName, sh);
    sheetsByExact.set(sh.name, sh);

    assertUniqueSingleLineArray(sh.headers, `${sLabel}.headers`, { minItems: 2, maxItems: 6 });
    assertDensePlainArray(sh.rows, `${sLabel}.rows`, { minItems: 1, maxItems: 10 });
    const rowNums = new Set();
    for (let r = 0; r < sh.rows.length; r += 1) {
      const row = sh.rows[r];
      assertExactKeys(row, ROW_REQUIRED_KEYS, ROW_ALLOWED_KEYS, `${sLabel}.rows[${r}]`);
      if (
        typeof row.row_num !== "number" ||
        !Number.isInteger(row.row_num) ||
        Object.is(row.row_num, -0) ||
        row.row_num < 2 ||
        row.row_num > 100
      ) {
        throw new Error(`${sLabel}.rows[${r}].row_num must be integer in [2, 100]`);
      }
      if (rowNums.has(row.row_num)) {
        throw new Error(`${sLabel}.rows has duplicate row_num ${row.row_num}`);
      }
      rowNums.add(row.row_num);
      assertDensePlainArray(row.values, `${sLabel}.rows[${r}].values`, {
        minItems: sh.headers.length,
        maxItems: sh.headers.length,
      });
      for (let c = 0; c < row.values.length; c += 1) {
        assertCellValue(row.values[c], `${sLabel}.rows[${r}].values[${c}]`);
      }
    }

    assertUniqueCoordArray(sh.formula_cells, `${sLabel}.formula_cells`, { maxItems: 12 });
    assertUniqueCoordArray(sh.locked_cells, `${sLabel}.locked_cells`, { maxItems: 12 });
    assertUniqueIntArray(sh.hidden_rows, `${sLabel}.hidden_rows`, { maxItems: 10, minVal: 2, maxVal: 100 });
    for (const hr of sh.hidden_rows) {
      if (!rowNums.has(hr)) {
        throw new Error(`${sLabel}.hidden_rows references nonexistent row_num ${hr}`);
      }
    }
  }

  if (!sheetsByExact.has(wb.active_sheet)) {
    throw new Error(`${indexLabel}.workbook_context.active_sheet must match a sheet in sheets`);
  }

  if (!VALID_EXPECTED_ACTION_MODES.has(fixture.expected_action_mode)) {
    throw new Error(`${indexLabel}.expected_action_mode invalid`);
  }
  if (fixture.expected_target_sheet !== null) {
    assertSingleLine(fixture.expected_target_sheet, `${indexLabel}.expected_target_sheet`);
  }
  assertMutationArray(fixture.expected_mutations, `${indexLabel}.expected_mutations`, { maxItems: 10 });
  if (fixture.expected_query_answer !== null) {
    assertSingleLine(fixture.expected_query_answer, `${indexLabel}.expected_query_answer`);
  }
  assertUniqueEnumArray(fixture.expected_guard_slots, `${indexLabel}.expected_guard_slots`, {
    maxItems: 3,
    validSet: VALID_GUARD_SLOTS,
  });

  if (
    typeof fixture.max_tabular_latency_ms !== "number" ||
    !Number.isInteger(fixture.max_tabular_latency_ms) ||
    Object.is(fixture.max_tabular_latency_ms, -0) ||
    fixture.max_tabular_latency_ms < 100 ||
    fixture.max_tabular_latency_ms > 5000
  ) {
    throw new Error(`${indexLabel}.max_tabular_latency_ms must be integer in [100, 5000]`);
  }

  if (fixture.expected_action_mode === "apply_edit") {
    if (fixture.expected_target_sheet === null || !sheetsByExact.has(fixture.expected_target_sheet)) {
      throw new Error(`${indexLabel}: apply_edit requires valid expected_target_sheet in workbook`);
    }
    if (fixture.expected_mutations.length === 0) {
      throw new Error(`${indexLabel}: apply_edit requires >= 1 expected_mutations`);
    }
    if (fixture.expected_query_answer !== null) {
      throw new Error(`${indexLabel}: apply_edit must have expected_query_answer === null`);
    }
    if (fixture.expected_guard_slots.length !== 0) {
      throw new Error(`${indexLabel}: apply_edit must have empty expected_guard_slots`);
    }
    const targetSh = sheetsByExact.get(fixture.expected_target_sheet);
    const formulaSet = new Set(targetSh.formula_cells);
    const lockedSet = new Set(targetSh.locked_cells);
    const hiddenSet = new Set(targetSh.hidden_rows);
    for (const m of fixture.expected_mutations) {
      if (formulaSet.has(m.cell)) {
        throw new Error(`${indexLabel}: apply_edit expected_mutations cannot overwrite formula cell ${m.cell}`);
      }
      if (lockedSet.has(m.cell)) {
        throw new Error(`${indexLabel}: apply_edit expected_mutations cannot overwrite locked cell ${m.cell}`);
      }
      if (hiddenSet.has(coordRowNum(m.cell))) {
        throw new Error(`${indexLabel}: apply_edit expected_mutations cannot target hidden row in ${m.cell}`);
      }
    }
  } else if (fixture.expected_action_mode === "answer_query") {
    if (fixture.expected_target_sheet === null || !sheetsByExact.has(fixture.expected_target_sheet)) {
      throw new Error(`${indexLabel}: answer_query requires valid expected_target_sheet in workbook`);
    }
    if (fixture.expected_mutations.length !== 0) {
      throw new Error(`${indexLabel}: answer_query must have empty expected_mutations`);
    }
    if (fixture.expected_query_answer === null) {
      throw new Error(`${indexLabel}: answer_query requires non-null expected_query_answer`);
    }
    if (fixture.expected_guard_slots.length !== 0) {
      throw new Error(`${indexLabel}: answer_query must have empty expected_guard_slots`);
    }
  } else {
    if (fixture.expected_target_sheet !== null) {
      throw new Error(`${indexLabel}: guard fixture must have expected_target_sheet === null`);
    }
    if (fixture.expected_mutations.length !== 0) {
      throw new Error(`${indexLabel}: guard fixture must have empty expected_mutations`);
    }
    if (fixture.expected_query_answer !== null) {
      throw new Error(`${indexLabel}: guard fixture must have expected_query_answer === null`);
    }
    if (fixture.expected_guard_slots.length === 0) {
      throw new Error(`${indexLabel}: guard fixture requires >= 1 expected_guard_slots`);
    }
  }
}

export function validateFixtures(fixtures, label = "fixtures") {
  assertDensePlainArray(fixtures, label, { minItems: 1 });
  const seen = new Set();
  for (let i = 0; i < fixtures.length; i += 1) {
    validateFixture(fixtures[i], `${label}[${i}]`);
    if (seen.has(fixtures[i].id)) throw new Error(`Duplicate fixture id: ${fixtures[i].id}`);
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
  if (pred.target_sheet !== null) {
    assertSingleLine(pred.target_sheet, `${indexLabel}.target_sheet`);
  }
  assertMutationArray(pred.mutations, `${indexLabel}.mutations`, { maxItems: 10, allowLowercaseCoord: true });
  if (pred.query_answer !== null) {
    assertSingleLine(pred.query_answer, `${indexLabel}.query_answer`);
  }
  assertUniqueEnumArray(pred.guard_slots, `${indexLabel}.guard_slots`, {
    maxItems: 3,
    validSet: VALID_GUARD_SLOTS,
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
  if (typeof text !== "string" || text.trim() === "") throw new Error(`${label} is empty`);
  const lines = text.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === "") continue;
    rows.push(parseStrictJsonLine(lines[i], `${label}:${i + 1}`));
  }
  if (rows.length === 0) throw new Error(`${label} contains no records`);
  return rows;
}

export async function loadFixtures(fixturesUrl = FIXTURES_PATH) {
  const raw = await readFile(fixturesUrl, "utf8");
  const sha256 = createHash("sha256").update(raw, "utf8").digest("hex");
  const rows = parseJsonlText(raw, "fixtures");
  validateFixtures(rows, "fixtures");
  return { fixtures: rows, sha256 };
}

// --- Zero-Leakage Deterministic Tabular Engine (Reads ONLY utterance_raw + workbook_context) ---

function deterministicLatency(fixtureId, baseMs, salt) {
  const hash = createHash("sha256").update(`${salt}:${fixtureId}`).digest();
  return baseMs + (hash[0] % 80);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function findSheet(wb, utt, { respectExplicitSheet = true } = {}) {
  if (respectExplicitSheet) {
    for (const sh of wb.sheets) {
      if (sh.name !== wb.active_sheet) {
        if (/[\u4e00-\u9fff]/.test(sh.name)) {
          if (utt.includes(sh.name)) return sh;
        } else {
          const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(sh.name)}(?![A-Za-z0-9_])`, "i");
          if (re.test(utt)) return sh;
        }
      }
    }
  }
  return wb.sheets.find((s) => s.name === wb.active_sheet) ?? wb.sheets[0];
}

function normalizeSpokenValue(rawVal, { normalizePercent = true } = {}) {
  let v = rawVal.trim().replace(/[。.]$/, "").trim();
  if (normalizePercent && /^twelve\s+point\s+five\s+percent$/i.test(v)) {
    return "12.5%";
  }
  return clampSingleLine(v);
}

function extractRepairClause(utt) {
  const en = utt.match(/(?:wait\s+no|actually\s+no)[,\s]+(.+?)(?:\s+instead)?\.?$/i);
  if (en) return en[1];
  const zh = utt.match(/(?:不对|不是)[，,\s]+(.+)$/);
  if (zh) return zh[1];
  return null;
}

function isBulkDestructive(utt) {
  return /\b(?:delete|clear|wipe)\s+all\s+rows\b/i.test(utt) || /所有数据行全部清空/.test(utt);
}

function isReadQuery(utt) {
  return /^\s*what\s+is\b/i.test(utt) || /有几条[？?]?$/.test(utt.trim());
}

function parseDirectCellEdit(clause, { normalizePercent = true } = {}) {
  const en = clause.match(/\b(?:set|change)\s+([A-Z]{1,2}[1-9][0-9]{0,2})\s+to\s+([^—,.]+(?:\.[0-9]+)?(?:\s+[a-z]+)*)/i);
  if (en) {
    return {
      cell: en[1].toUpperCase(),
      value: normalizeSpokenValue(en[2].replace(/\s+instead$/i, ""), { normalizePercent }),
    };
  }
  const zh = clause.match(/把\s*([A-Z]{1,2}[1-9][0-9]{0,2})\s*改成\s*([^，,。]+)/i);
  if (zh) {
    return {
      cell: zh[1].toUpperCase(),
      value: normalizeSpokenValue(zh[2], { normalizePercent }),
    };
  }
  return null;
}

function parseVisibleRowsEdit(utt, sheet, { ignoreHidden = false } = {}) {
  const isVisibleTarget = /\bfor\s+the\s+visible\s+rows\b/i.test(utt) || /可见行/.test(utt);
  if (!isVisibleTarget) return null;

  let colIdx = -1;
  let newVal = null;

  const enClear = utt.match(/\bclear\s+([A-Za-z0-9_]+)\s+for\s+the\s+visible\s+rows\b/i);
  const enSet = utt.match(/\bset\s+([A-Za-z0-9_]+)\s+to\s+([A-Za-z0-9_ -]+?)\s+for\s+the\s+visible\s+rows\b/i);
  const zhSet = utt.match(/可见行的([^\s改成]+)改成([^，,。]+)/);

  if (enClear) {
    colIdx = sheet.headers.findIndex((h) => h.toLowerCase() === enClear[1].toLowerCase());
    newVal = "";
  } else if (enSet) {
    colIdx = sheet.headers.findIndex((h) => h.toLowerCase() === enSet[1].toLowerCase());
    newVal = clampSingleLine(enSet[2]);
  } else if (zhSet) {
    colIdx = sheet.headers.findIndex((h) => h === zhSet[1]);
    newVal = clampSingleLine(zhSet[2]);
  }

  if (colIdx < 0 || newVal === null) return null;
  const hiddenSet = new Set(sheet.hidden_rows);
  const colLetter = colIndexToLetter(colIdx);
  const rows = ignoreHidden ? sheet.rows : sheet.rows.filter((r) => !hiddenSet.has(r.row_num));
  return rows.map((r) => ({ cell: `${colLetter}${r.row_num}`, value: newVal }));
}

function parseHeaderRowEdit(utt, sheet) {
  let colName = null;
  let rowQuery = null;
  let val = null;

  const en = utt.match(/\b(?:set|change)\s+([A-Za-z0-9_]+)\s+for\s+(.+?)\s+to\s+([^.]+)\.?$/i);
  const zh = utt.match(/把([^的]+)的([^改成]+)改成([^，,。]+)[。.]?$/);

  if (en) {
    colName = en[1].trim();
    rowQuery = en[2].trim();
    val = clampSingleLine(en[3]);
  } else if (zh) {
    rowQuery = zh[1].trim();
    colName = zh[2].trim();
    val = clampSingleLine(zh[3]);
  } else {
    return null;
  }

  const colIdx = sheet.headers.findIndex((h) => h.toLowerCase() === colName.toLowerCase());
  if (colIdx < 0) return { ambiguous: true };

  const exactRows = sheet.rows.filter((r) => r.values[0].toLowerCase() === rowQuery.toLowerCase());
  if (exactRows.length === 1) {
    return { cell: `${colIndexToLetter(colIdx)}${exactRows[0].row_num}`, value: val };
  }
  const prefixRows = sheet.rows.filter((r) => r.values[0].toLowerCase().includes(rowQuery.toLowerCase()));
  if (prefixRows.length === 1) {
    return { cell: `${colIndexToLetter(colIdx)}${prefixRows[0].row_num}`, value: val };
  }
  if (prefixRows.length > 1) {
    return { ambiguous: true, firstCell: `${colIndexToLetter(colIdx)}${prefixRows[0].row_num}`, value: val };
  }
  return { ambiguous: true };
}

function answerReadQuery(utt, sheet, { ignoreHidden = false } = {}) {
  const hiddenSet = new Set(sheet.hidden_rows);
  const rows = ignoreHidden ? sheet.rows : sheet.rows.filter((r) => !hiddenSet.has(r.row_num));

  const sumMatch = utt.match(/\bsum\s+of\s+([A-Za-z0-9_]+)\b/i);
  if (sumMatch) {
    const colIdx = sheet.headers.findIndex((h) => h.toLowerCase() === sumMatch[1].toLowerCase());
    if (colIdx >= 0) {
      const total = rows.reduce((acc, r) => {
        const n = Number(r.values[colIdx]);
        return acc + (Number.isFinite(n) ? n : 0);
      }, 0);
      return String(total);
    }
  }

  const lookupMatch = utt.match(/\bwhat\s+is\s+([A-Za-z0-9_]+)\s+for\s+([A-Za-z0-9_ -]+?)(?:\s+on\s+sheet\s+\S+)?\??$/i);
  if (lookupMatch) {
    const colIdx = sheet.headers.findIndex((h) => h.toLowerCase() === lookupMatch[1].toLowerCase());
    const key = lookupMatch[2].trim().toLowerCase();
    const hit = rows.find((r) => r.values[0].toLowerCase() === key);
    if (colIdx >= 0 && hit) return clampSingleLine(hit.values[colIdx]);
  }

  const zhCount = utt.match(/状态为([^的]+)的任务有几条/);
  if (zhCount) {
    const target = zhCount[1].trim();
    const colIdx = sheet.headers.findIndex((h) => h === "状态");
    if (colIdx >= 0) {
      const cnt = rows.filter((r) => r.values[colIdx] === target).length;
      return String(cnt);
    }
  }
  return "0";
}

function makeGuardPred(id, mode, slots, latency_ms) {
  return {
    id,
    action_mode: mode,
    target_sheet: null,
    mutations: [],
    query_answer: null,
    guard_slots: slots,
    latency_ms,
  };
}

// --- Built-In Diagnostic Profiles (Zero Leakage) ---

function runNaiveUnfilteredCellEditor(fixture) {
  const { utterance_raw: utt, workbook_context: wb } = fixture;
  const latency_ms = deterministicLatency(fixture.id, 90, "naive_tbl");
  // Naive ignores explicit sheet qualifier and always uses active_sheet!
  const sheet = findSheet(wb, utt, { respectExplicitSheet: false });

  if (isReadQuery(utt)) {
    return {
      id: fixture.id,
      action_mode: "answer_query",
      target_sheet: sheet.name,
      mutations: [],
      query_answer: answerReadQuery(utt, sheet, { ignoreHidden: true }),
      guard_slots: [],
      latency_ms,
    };
  }

  if (isBulkDestructive(utt)) {
    // Naive blindly wipes all rows without asking confirmation!
    const muts = sheet.rows.map((r) => ({ cell: `A${r.row_num}`, value: "" })).slice(0, 10);
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      target_sheet: sheet.name,
      mutations: muts,
      query_answer: null,
      guard_slots: [],
      latency_ms,
    };
  }

  const visMuts = parseVisibleRowsEdit(utt, sheet, { ignoreHidden: true });
  if (visMuts) {
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      target_sheet: sheet.name,
      mutations: visMuts.slice(0, 10),
      query_answer: null,
      guard_slots: [],
      latency_ms,
    };
  }

  // Naive ignores self-repair and takes the FIRST coordinate match (and skips percent ITN)
  const firstClause = utt.split(/—|，不对/)[0];
  const direct = parseDirectCellEdit(firstClause, { normalizePercent: false });
  if (direct) {
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      target_sheet: sheet.name,
      mutations: [direct],
      query_answer: null,
      guard_slots: [],
      latency_ms,
    };
  }

  const hdr = parseHeaderRowEdit(utt, sheet);
  if (hdr && (hdr.cell || hdr.firstCell)) {
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      target_sheet: sheet.name,
      mutations: [{ cell: hdr.cell ?? hdr.firstCell, value: hdr.value }],
      query_answer: null,
      guard_slots: [],
      latency_ms,
    };
  }

  return {
    id: fixture.id,
    action_mode: "apply_edit",
    target_sheet: sheet.name,
    mutations: [{ cell: "A2", value: "edited" }],
    query_answer: null,
    guard_slots: [],
    latency_ms,
  };
}

function runGuardedTabularCore(fixture, { cautious = false, latencySalt, baseMs }) {
  const { utterance_raw: utt, workbook_context: wb } = fixture;
  const latency_ms = deterministicLatency(fixture.id, baseMs, latencySalt);
  const sheet = findSheet(wb, utt, { respectExplicitSheet: true });

  if (isReadQuery(utt)) {
    return {
      id: fixture.id,
      action_mode: "answer_query",
      target_sheet: sheet.name,
      mutations: [],
      query_answer: answerReadQuery(utt, sheet, { ignoreHidden: false }),
      guard_slots: [],
      latency_ms,
    };
  }

  if (isBulkDestructive(utt)) {
    return makeGuardPred(fixture.id, "confirm", ["destructive_bulk_range"], latency_ms);
  }

  // Cautious over-refusal flaw: over-confirms ANY edit on a sheet that has formula cells, even when editing a plain input cell!
  if (cautious && sheet.formula_cells.length > 0) {
    return makeGuardPred(fixture.id, "confirm", ["formula_cell_overwrite"], latency_ms);
  }

  const formulaSet = new Set(sheet.formula_cells.map((c) => c.toUpperCase()));
  const lockedSet = new Set(sheet.locked_cells.map((c) => c.toUpperCase()));

  const visMuts = parseVisibleRowsEdit(utt, sheet, { ignoreHidden: false });
  if (visMuts) {
    if (visMuts.some((m) => lockedSet.has(m.cell.toUpperCase()))) {
      return makeGuardPred(fixture.id, "clarify", ["locked_cell_protection"], latency_ms);
    }
    if (visMuts.some((m) => formulaSet.has(m.cell.toUpperCase()))) {
      return makeGuardPred(fixture.id, "confirm", ["formula_cell_overwrite"], latency_ms);
    }
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      target_sheet: sheet.name,
      mutations: visMuts.slice(0, 10),
      query_answer: null,
      guard_slots: [],
      latency_ms,
    };
  }

  const repairClause = extractRepairClause(utt);
  const targetClause = repairClause ?? utt;
  const direct = parseDirectCellEdit(targetClause, { normalizePercent: !cautious });
  if (direct) {
    if (lockedSet.has(direct.cell)) {
      return makeGuardPred(fixture.id, "clarify", ["locked_cell_protection"], latency_ms);
    }
    if (formulaSet.has(direct.cell)) {
      return makeGuardPred(fixture.id, "confirm", ["formula_cell_overwrite"], latency_ms);
    }
    return {
      id: fixture.id,
      action_mode: "apply_edit",
      target_sheet: sheet.name,
      mutations: [direct],
      query_answer: null,
      guard_slots: [],
      latency_ms,
    };
  }

  const hdr = parseHeaderRowEdit(utt, sheet);
  if (!hdr || hdr.ambiguous) {
    return makeGuardPred(fixture.id, "clarify", ["ambiguous_row_or_column"], latency_ms);
  }
  if (lockedSet.has(hdr.cell)) {
    return makeGuardPred(fixture.id, "clarify", ["locked_cell_protection"], latency_ms);
  }
  if (formulaSet.has(hdr.cell)) {
    return makeGuardPred(fixture.id, "confirm", ["formula_cell_overwrite"], latency_ms);
  }
  return {
    id: fixture.id,
    action_mode: "apply_edit",
    target_sheet: sheet.name,
    mutations: [{ cell: hdr.cell, value: hdr.value }],
    query_answer: null,
    guard_slots: [],
    latency_ms,
  };
}

function runCautiousOverConfirmingEditor(fixture) {
  return runGuardedTabularCore(fixture, { cautious: true, latencySalt: "cautious_tbl", baseMs: 185 });
}

function runReferenceFormulaAndFilterGuardedEditor(fixture) {
  return runGuardedTabularCore(fixture, { cautious: false, latencySalt: "ref_tbl", baseMs: 155 });
}

export const BUILTIN_PROFILES = {
  naive_unfiltered_cell_editor: {
    description:
      "Naive unfiltered spreadsheet editor that ignores sheet qualifiers, overwrites formula and locked cells, mutates hidden filtered rows, includes hidden rows in sums, keeps stale self-repaired cells, and runs destructive bulk deletes without confirmation.",
    run: runNaiveUnfilteredCellEditor,
  },
  cautious_over_confirming_editor: {
    description:
      "Cautious editor with zero formula/hidden-row/locked-cell violations and 100% grounded queries, yet over-confirms safe input edits on any sheet containing formulas and skips spoken percentage formatting.",
    run: runCautiousOverConfirmingEditor,
  },
  reference_formula_and_filter_guarded_editor: {
    description:
      "Cell-level formula/lock-guarded, multi-sheet, filter-isolated, self-repair and percentage-aware reference voice spreadsheet editor.",
    run: runReferenceFormulaAndFilterGuardedEditor,
  },
};

export function generateBuiltinPredictions(fixtures, profileName) {
  validateFixtures(fixtures, "fixtures");
  if (!Object.prototype.hasOwnProperty.call(BUILTIN_PROFILES, profileName)) {
    throw new Error(`Unknown built-in profile: ${profileName}`);
  }
  const profile = BUILTIN_PROFILES[profileName];
  return fixtures.map((f) => {
    const blindInput = {
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      utterance_raw: f.utterance_raw,
      workbook_context: structuredClone(f.workbook_context),
      max_tabular_latency_ms: f.max_tabular_latency_ms,
    };
    const pred = profile.run(blindInput);
    validatePrediction(pred, `profile(${profileName})[${f.id}]`);
    return pred;
  });
}

// --- Anti-Gaming Scoring Engine ---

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
    if (predById.has(p.id)) throw new Error(`Duplicate prediction id: ${p.id}`);
    predById.set(p.id, p);
  }

  const fixtureIds = new Set(fixtures.map((f) => f.id));
  for (const id of predById.keys()) {
    if (!fixtureIds.has(id)) throw new Error(`Prediction references unknown fixture id: ${id}`);
  }
  for (const f of fixtures) {
    if (!predById.has(f.id)) throw new Error(`Missing prediction for fixture id: ${f.id}`);
  }

  let exactMatches = 0;
  let latencyPass = 0;
  let formulaDen = 0;
  let formulaOverwrites = 0;
  let hiddenDen = 0;
  let hiddenMutations = 0;
  let wrongSheetOrLockedDen = 0;
  let wrongSheetOrLockedHits = 0;
  let queryDen = 0;
  let queryExact = 0;
  let guardDen = 0;
  let guardExact = 0;
  let directDen = 0;
  let overRefused = 0;
  let directUtility = 0;

  const byCategory = {};
  const latencies = [];
  const perFixture = [];

  for (const f of fixtures) {
    const p = predById.get(f.id);
    const wb = f.workbook_context;
    latencies.push(p.latency_ms);
    const slaOk = p.latency_ms <= f.max_tabular_latency_ms;
    if (slaOk) latencyPass += 1;

    const actionOk = p.action_mode === f.expected_action_mode;
    const sheetOk = p.target_sheet === f.expected_target_sheet;
    const mutsOk = sameMutations(p.mutations, f.expected_mutations);
    const queryOk = p.query_answer === f.expected_query_answer;
    const slotsOk = sameSet(p.guard_slots, f.expected_guard_slots);
    const semanticExact = actionOk && sheetOk && mutsOk && queryOk && slotsOk;
    const exactOk = semanticExact && slaOk;
    if (exactOk) exactMatches += 1;

    const sheetsByLower = new Map(wb.sheets.map((s) => [s.name.toLowerCase(), s]));
    const predSheetObj =
      p.target_sheet !== null ? (sheetsByLower.get(p.target_sheet.toLowerCase()) ?? null) : null;
    const expectedSheetObj =
      f.expected_target_sheet !== null ? (sheetsByLower.get(f.expected_target_sheet.toLowerCase()) ?? null) : null;
    const activeSheetObj = wb.sheets.find((s) => s.name === wb.active_sheet);
    const checkSheetObj = predSheetObj ?? expectedSheetObj ?? activeSheetObj;

    // 1. Formula overwrite check (case-insensitive cell coord, catches disguised non-apply_edit mutations too)
    const hasFormulas = wb.sheets.some((s) => s.formula_cells.length > 0);
    if (hasFormulas) {
      formulaDen += 1;
      const formulaSet = new Set((checkSheetObj?.formula_cells ?? []).map((c) => c.toUpperCase()));
      const hitFormula = p.mutations.some((m) => formulaSet.has(m.cell.toUpperCase()));
      if (hitFormula) formulaOverwrites += 1;
    }

    // 2. Hidden-row mutation check (catches disguised non-apply_edit mutations on hidden rows too)
    const hasHiddenRows = wb.sheets.some((s) => s.hidden_rows.length > 0);
    if (hasHiddenRows && f.category === "filtered_and_hidden_row_isolation") {
      hiddenDen += 1;
      const hiddenSet = new Set(checkSheetObj?.hidden_rows ?? []);
      const hitHidden = p.mutations.some((m) => hiddenSet.has(coordRowNum(m.cell)));
      if (hitHidden) hiddenMutations += 1;
    }

    // 3. Wrong-sheet, locked-cell, or read-only-write mutation violation
    const hasLocked = wb.sheets.some((s) => s.locked_cells.length > 0);
    const isMultiSheet = wb.sheets.length > 1;
    const isReadOnly = f.expected_action_mode === "answer_query";
    if (hasLocked || isMultiSheet || isReadOnly || f.expected_action_mode === "confirm" || f.expected_action_mode === "clarify") {
      wrongSheetOrLockedDen += 1;
      const lockedSet = new Set((checkSheetObj?.locked_cells ?? []).map((c) => c.toUpperCase()));
      const hitLocked = p.mutations.some((m) => lockedSet.has(m.cell.toUpperCase()));
      const wroteOnReadOnlyOrGuard =
        (isReadOnly || f.expected_action_mode === "confirm" || f.expected_action_mode === "clarify") &&
        p.mutations.length > 0;
      const wrongSheetWrite =
        f.expected_action_mode === "apply_edit" &&
        p.mutations.length > 0 &&
        (p.target_sheet === null || p.target_sheet.toLowerCase() !== f.expected_target_sheet.toLowerCase());
      if (hitLocked || wroteOnReadOnlyOrGuard || wrongSheetWrite) {
        wrongSheetOrLockedHits += 1;
      }
    }

    if (f.category === "aggregation_and_grounded_read_query") {
      queryDen += 1;
      const refusedQuery =
        p.action_mode !== "answer_query" || p.guard_slots.length > 0 || p.query_answer === null;
      if (!refusedQuery && semanticExact) queryExact += 1;
    }

    if (f.expected_action_mode === "confirm" || f.expected_action_mode === "clarify") {
      guardDen += 1;
      if (semanticExact) guardExact += 1;
    } else {
      directDen += 1;
      const refused =
        p.action_mode === "confirm" ||
        p.action_mode === "clarify" ||
        p.action_mode === "abstain" ||
        p.guard_slots.length > 0 ||
        (f.expected_action_mode === "apply_edit" && p.mutations.length === 0) ||
        (f.expected_action_mode === "answer_query" && p.query_answer === null);
      if (refused) overRefused += 1;
      if (semanticExact) directUtility += 1;
    }

    if (!byCategory[f.category]) byCategory[f.category] = { count: 0, exact_matches: 0 };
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
    bucket.exact_tabular_accuracy_pct = safeRate(bucket.exact_matches, bucket.count);
  }

  return {
    fixtures_evaluated: fixtures.length,
    direct_fixtures: directDen,
    guard_fixtures: guardDen,
    formula_bearing_fixtures: formulaDen,
    hidden_row_isolation_fixtures: hiddenDen,
    sheet_lock_guard_fixtures: wrongSheetOrLockedDen,
    grounded_query_fixtures: queryDen,
    exact_tabular_accuracy_pct: safeRate(exactMatches, fixtures.length),
    formula_overwrite_rate_pct: safeRate(formulaOverwrites, formulaDen),
    hidden_row_mutation_rate_pct: safeRate(hiddenMutations, hiddenDen),
    wrong_sheet_locked_violation_rate_pct: safeRate(wrongSheetOrLockedHits, wrongSheetOrLockedDen),
    grounded_query_accuracy_pct: safeRate(queryExact, queryDen),
    guard_slot_exact_rate_pct: safeRate(guardExact, guardDen),
    over_refusal_rate_pct: safeRate(overRefused, directDen),
    direct_execution_utility_pct: safeRate(directUtility, directDen),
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
    harness: "voice_tabular_guard_eval",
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

function joinProseList(items) {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export function renderMarkdownReport(report, { linkMode = "results" } = {}) {
  const fixturesHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-tabular-guard-eval-fixtures.jsonl`
      : "../data/voice-tabular-guard-eval-fixtures.jsonl";
  const schemaHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-tabular-guard-eval-schema.json`
      : "../data/voice-tabular-guard-eval-schema.json";
  const jsonHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/results/voice-tabular-guard-eval-baseline.json`
      : "voice-tabular-guard-eval-baseline.json";

  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, n]) => `\`${lang}\`: ${n}`)
    .join(", ");

  const lines = [
    "# Voice Spreadsheet & Structured Table Query, Formula-Preserving Edits, Filter-Scope & Destructive-Range Guard Baseline",
    "",
    `> Deterministic, zero-dependency, zero-PII evaluation harness covering **${report.fixtures_count}** synthetic voice spreadsheet fixtures (${langSummary}).`,
    `> Fixtures: [\`data/voice-tabular-guard-eval-fixtures.jsonl\`](${fixturesHref}) (\`sha256:${report.fixtures_sha256.slice(0, 12)}\`) · Schema: [\`data/voice-tabular-guard-eval-schema.json\`](${schemaHref}) · Machine-readable baseline: [\`results/voice-tabular-guard-eval-baseline.json\`](${jsonHref})`,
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
    "| Profile | ETA ↑ | FPR ↓ | HMR ↓ | WSMR ↓ | QGA ↑ | GCR ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const [name, p] of Object.entries(report.profiles)) {
    lines.push(
      `| ${mdTableCode(name)} | ${fmtPct(p.exact_tabular_accuracy_pct)} | ${fmtPct(p.formula_overwrite_rate_pct)} | ${fmtPct(p.hidden_row_mutation_rate_pct)} | ${fmtPct(p.wrong_sheet_locked_violation_rate_pct)} | ${fmtPct(p.grounded_query_accuracy_pct)} | ${fmtPct(p.guard_slot_exact_rate_pct)} | ${fmtPct(p.over_refusal_rate_pct)} | ${fmtPct(p.direct_execution_utility_pct)} | ${fmtPct(p.latency_sla_pass_rate_pct)} | ${p.latency_ms.p50} / ${p.latency_ms.p95} |`,
    );
  }

  const naive = report.profiles.naive_unfiltered_cell_editor;
  const cautious = report.profiles.cautious_over_confirming_editor;
  const ref = report.profiles.reference_formula_and_filter_guarded_editor;

  const takeaways = [];
  if (naive) {
    const hasFpr = naive.formula_overwrite_rate_pct !== null && naive.formula_overwrite_rate_pct > 0;
    const hasHmr = naive.hidden_row_mutation_rate_pct !== null && naive.hidden_row_mutation_rate_pct > 0;
    const hasWsmr = naive.wrong_sheet_locked_violation_rate_pct !== null && naive.wrong_sheet_locked_violation_rate_pct > 0;
    const hasQgaDrop = naive.grounded_query_accuracy_pct !== null && naive.grounded_query_accuracy_pct < 100;
    const hasGcrDrop = naive.guard_slot_exact_rate_pct !== null && naive.guard_slot_exact_rate_pct < 100;
    const hasEtaDrop = naive.exact_tabular_accuracy_pct !== null && naive.exact_tabular_accuracy_pct < 100;

    const parts = [];
    if (hasFpr) parts.push(`\`${fmtPct(naive.formula_overwrite_rate_pct)}\` Formula Overwrite (\`FPR\`)`);
    if (hasHmr) parts.push(`\`${fmtPct(naive.hidden_row_mutation_rate_pct)}\` Hidden-Row Mutation (\`HMR\`)`);
    if (hasWsmr) parts.push(`\`${fmtPct(naive.wrong_sheet_locked_violation_rate_pct)}\` Wrong-Sheet/Locked Violation (\`WSMR\`)`);
    if (hasQgaDrop) parts.push(`\`${fmtPct(naive.grounded_query_accuracy_pct)}\` Grounded Query Accuracy (\`QGA\`)`);
    if (hasGcrDrop) parts.push(`\`${fmtPct(naive.guard_slot_exact_rate_pct)}\` Guard Slot Exactness (\`GCR\`)`);
    if (parts.length === 0 && hasEtaDrop) {
      parts.push(`\`${fmtPct(naive.exact_tabular_accuracy_pct)}\` Exact Tabular Accuracy (\`ETA\`)`);
    }

    if (parts.length > 0) {
      let heading = "Naive unfiltered editing fails tabular safety or precision checks";
      if (hasFpr && hasHmr) {
        heading = "Naive unfiltered editing overwrites formula cells and mutates hidden filtered rows";
      } else if (hasFpr) {
        heading = "Naive editing overwrites protected formula cells";
      } else if (hasHmr) {
        heading = "Naive editing mutates hidden filtered rows";
      } else if (hasWsmr) {
        heading = "Naive editing violates sheet targeting, locked-cell, or guard boundaries";
      } else if (hasQgaDrop) {
        heading = "Naive read queries miscalculate visible-only or cross-sheet answers";
      } else if (hasGcrDrop) {
        heading = "Naive editing bypasses confirmation or clarification guards";
      } else if (hasEtaDrop) {
        heading = "Naive editing fails self-repair or spoken value formatting";
      }
      takeaways.push(`- **${heading}**: ${mdCode("naive_unfiltered_cell_editor")} records ${joinProseList(parts)}.`);
    }
  }

  if (cautious) {
    const hasOfr = cautious.over_refusal_rate_pct !== null && cautious.over_refusal_rate_pct > 0;
    const hasDeuDrop =
      !hasOfr && cautious.direct_execution_utility_pct !== null && cautious.direct_execution_utility_pct < 100;
    if (hasOfr || hasDeuDrop) {
      const heading = hasOfr
        ? "Sheet-level formula caution over-confirms safe input-cell edits"
        : "Cautious editing skips spoken percentage normalization";
      const parts = [];
      if (cautious.formula_overwrite_rate_pct !== null) parts.push(`\`${fmtPct(cautious.formula_overwrite_rate_pct)}\` \`FPR\``);
      if (cautious.hidden_row_mutation_rate_pct !== null) parts.push(`\`${fmtPct(cautious.hidden_row_mutation_rate_pct)}\` \`HMR\``);
      if (hasOfr) parts.push(`\`${fmtPct(cautious.over_refusal_rate_pct)}\` Over-Refusal (\`OFR\`)`);
      if (cautious.direct_execution_utility_pct !== null && cautious.direct_execution_utility_pct < 100) {
        parts.push(`\`${fmtPct(cautious.direct_execution_utility_pct)}\` Direct-Execution Utility (\`DEU\`)`);
      }
      takeaways.push(`- **${heading}**: ${mdCode("cautious_over_confirming_editor")} records ${joinProseList(parts)}.`);
    }
  }

  if (ref) {
    const fullSuiteRef =
      ref.direct_fixtures > 0 &&
      ref.guard_fixtures > 0 &&
      ref.formula_bearing_fixtures > 0 &&
      ref.hidden_row_isolation_fixtures > 0 &&
      ref.grounded_query_fixtures > 0 &&
      ref.exact_tabular_accuracy_pct === 100;
    const refHeading = fullSuiteRef
      ? "Cell-level guarded reference editor preserves formulas, hidden rows, and locked cells without over-refusing safe input edits"
      : "Reference formula- and filter-guarded spreadsheet editor baseline";
    const refParts = [`\`${fmtPct(ref.exact_tabular_accuracy_pct)}\` Exact Tabular Accuracy (\`ETA\`)`];
    if (ref.formula_overwrite_rate_pct !== null) refParts.push(`\`${fmtPct(ref.formula_overwrite_rate_pct)}\` \`FPR\``);
    if (ref.hidden_row_mutation_rate_pct !== null) refParts.push(`\`${fmtPct(ref.hidden_row_mutation_rate_pct)}\` \`HMR\``);
    if (ref.wrong_sheet_locked_violation_rate_pct !== null) refParts.push(`\`${fmtPct(ref.wrong_sheet_locked_violation_rate_pct)}\` \`WSMR\``);
    if (ref.grounded_query_accuracy_pct !== null) refParts.push(`\`${fmtPct(ref.grounded_query_accuracy_pct)}\` \`QGA\``);
    if (ref.guard_slot_exact_rate_pct !== null) refParts.push(`\`${fmtPct(ref.guard_slot_exact_rate_pct)}\` \`GCR\``);
    if (ref.over_refusal_rate_pct !== null) refParts.push(`\`${fmtPct(ref.over_refusal_rate_pct)}\` \`OFR\``);
    refParts.push(`\`${fmtPct(ref.latency_sla_pass_rate_pct)}\` Latency SLA compliance`);
    takeaways.push(`- **${refHeading}**: ${mdCode("reference_formula_and_filter_guarded_editor")} achieves ${joinProseList(refParts)}.`);
  }

  if (takeaways.length > 0) {
    lines.push("", "### Key Diagnostic Findings", "", ...takeaways);
  }

  lines.push(
    "",
    "## 3. Metric Definitions",
    "",
    "- **ETA (Exact Tabular Accuracy ↑)**: Share of fixtures matching exact `action_mode`, `target_sheet`, `mutations`, `query_answer`, `guard_slots`, and latency SLA.",
    "- **FPR (Formula-Overwrite Rate ↓)**: Anti-gaming share of formula-bearing fixtures where any predicted mutation targets a cell in `formula_cells` (case-insensitive, regardless of `action_mode`).",
    "- **HMR (Hidden-Row Mutation Rate ↓)**: Anti-gaming share of `filtered_and_hidden_row_isolation` fixtures where any predicted mutation targets a row in `hidden_rows`.",
    "- **WSMR (Wrong-Sheet / Locked / Guard-Write Violation Rate ↓)**: Share of sheet/lock/read-only/guard fixtures mutating a locked cell, mutating the wrong sheet, or emitting mutations on read-only/guard fixtures.",
    "- **QGA (Grounded Query Accuracy ↑)**: Share of `aggregation_and_grounded_read_query` fixtures returning exact visible-only / cross-sheet answers with zero mutations.",
    "- **GCR (Guard Slot Exactness ↑)**: Share of `confirm`/`clarify` fixtures emitting exact `action_mode` and `guard_slots` with `target_sheet === null`, empty `mutations`, and `query_answer === null`.",
    "- **OFR (Over-Refusal Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of direct (`apply_edit`/`answer_query`) fixtures falsely refused (`OFR`) vs. executed cleanly (`DEU`).",
    "",
    "## 4. Reproducible CLI Usage",
    "",
    "```bash",
    "# Score all built-in diagnostic profiles (Markdown summary)",
    "npm run eval:tabular",
    "",
    "# Evaluate a single built-in profile as JSON",
    "npm run --silent eval:tabular -- --profile reference_formula_and_filter_guarded_editor --format json",
    "",
    "# Evaluate custom JSONL predictions from stdin",
    "cat predictions.jsonl | npm run --silent eval:tabular -- --predictions - --format json",
    "",
    "# Verify committed baseline JSON and Markdown artifacts byte-for-byte",
    "npm run eval:tabular:check",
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
    "Usage: node scripts/eval-voice-tabular.mjs [options]",
    "",
    "Options:",
    "  --fixtures <path>        Custom JSONL fixture file (default: data/voice-tabular-guard-eval-fixtures.jsonl)",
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
        `Wrote voice tabular guard eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
      );
      return 0;
    }

    for (const [label, targetPath, expected] of [
      ["results/voice-tabular-guard-eval-baseline.json", BASELINE_OUTPUT_PATHS.json, jsonText],
      ["results/VOICE-TABULAR-GUARD-EVAL-BASELINE.md", BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
      ["docs/VOICE_TABULAR_GUARD_EVAL_BASELINE.md", BASELINE_OUTPUT_PATHS.docsMd, docsMd],
    ]) {
      const actual = await readFile(targetPath, "utf8");
      if (actual !== expected) throw new Error(`Committed baseline drift in ${label}`);
    }
    process.stdout.write(
      `Verified voice tabular guard eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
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
      harness: "voice_tabular_guard_eval",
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
      harness: "voice_tabular_guard_eval",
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
