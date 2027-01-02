import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASELINE_OUTPUT_PATHS,
  BUILTIN_PROFILES,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  VALID_CATEGORIES,
  buildBaselineReport,
  evaluatePredictions,
  generateBuiltinPredictions,
  loadFixtures,
  parseCliArgs,
  parseJsonlText,
  renderMarkdownReport,
  validateFixture,
  validateFixtures,
  validatePrediction,
} from "../scripts/eval-voice-tabular.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const cliPath = fileURLToPath(new URL("../scripts/eval-voice-tabular.mjs", import.meta.url));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

test("tabular fixtures satisfy Draft 2020-12 JSON Schema (positive + negative rules), Ajv strictTypes, U+0085 regex, and balanced bilingual coverage", async () => {
  const schema = JSON.parse(readFileSync(FIXTURES_SCHEMA_PATH, "utf8"));
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);

  const checkStrictTypes = (node, path = "$") => {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node.type)) {
      assert.fail(`Ajv strictTypes violation at ${path}: array type ${JSON.stringify(node.type)}`);
    }
    for (const kw of ["properties", "required", "additionalProperties"]) {
      if (kw in node && node.type !== "object") {
        assert.fail(`Ajv strictTypes violation at ${path}: "${kw}" requires "type": "object"`);
      }
    }
    for (const kw of ["items", "minItems", "maxItems", "uniqueItems", "contains"]) {
      if (kw in node && node.type !== "array") {
        assert.fail(`Ajv strictTypes violation at ${path}: "${kw}" requires "type": "array"`);
      }
    }
    for (const kw of ["pattern", "minLength", "maxLength"]) {
      if (kw in node && node.type !== "string") {
        assert.fail(`Ajv strictTypes violation at ${path}: "${kw}" requires "type": "string"`);
      }
    }
    for (const kw of ["minimum", "maximum"]) {
      if (kw in node && node.type !== "integer" && node.type !== "number") {
        assert.fail(`Ajv strictTypes violation at ${path}: "${kw}" requires numeric "type"`);
      }
    }
    for (const kw of ["const", "enum"]) {
      if (kw in node && !("type" in node)) {
        assert.fail(`Ajv strictTypes violation at ${path}: "${kw}" requires explicit "type"`);
      }
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties" || k === "$defs") {
        for (const [ck, cv] of Object.entries(v)) checkStrictTypes(cv, `${path}.${k}.${ck}`);
      } else if (Array.isArray(v)) {
        v.forEach((x, idx) => checkStrictTypes(x, `${path}.${k}[${idx}]`));
      } else if (v && typeof v === "object") {
        checkStrictTypes(v, `${path}.${k}`);
      }
    }
  };
  checkStrictTypes(schema);

  assert.ok(schema.$defs.singleLineText.pattern.includes("\\u0085"));
  assert.ok(schema.$defs.cellValue.pattern.includes("\\u0085"));

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  assert.equal(fixtures.length, 20);
  assert.deepEqual([...new Set(fixtures.map((f) => f.category))].sort(), [...VALID_CATEGORIES].sort());

  const langs = new Map();
  for (const f of fixtures) langs.set(f.language, (langs.get(f.language) ?? 0) + 1);
  assert.equal(langs.get("en"), 14);
  assert.equal(langs.get("zh-CN"), 6);

  assert.equal(fixtures.filter((f) => f.expected_action_mode === "apply_edit").length, 12);
  assert.equal(fixtures.filter((f) => f.expected_action_mode === "answer_query").length, 3);
  assert.equal(fixtures.filter((f) => f.expected_action_mode === "confirm").length, 3);
  assert.equal(fixtures.filter((f) => f.expected_action_mode === "clarify").length, 2);

  // Direct JSON Schema evaluation (positive + negative rules)
  const resolveRef = (ref) => {
    assert.ok(ref.startsWith("#/$defs/"));
    return schema.$defs[ref.slice("#/$defs/".length)];
  };
  const matchesSchema = (val, node) => {
    const s = node.$ref ? resolveRef(node.$ref) : node;
    if (s.type === "null") return val === null;
    if (s.type === "boolean") return typeof val === "boolean";
    if (s.type === "integer") {
      if (typeof val !== "number" || !Number.isInteger(val)) return false;
      if (s.minimum !== undefined && val < s.minimum) return false;
      if (s.maximum !== undefined && val > s.maximum) return false;
    }
    if (s.type === "string") {
      if (typeof val !== "string") return false;
      const len = [...val].length;
      if (s.minLength !== undefined && len < s.minLength) return false;
      if (s.maxLength !== undefined && len > s.maxLength) return false;
      if (s.pattern !== undefined && !new RegExp(s.pattern, "u").test(val)) return false;
    }
    if (s.type === "array") {
      if (!Array.isArray(val)) return false;
      if (s.minItems !== undefined && val.length < s.minItems) return false;
      if (s.maxItems !== undefined && val.length > s.maxItems) return false;
      if (s.uniqueItems && new Set(val.map((x) => JSON.stringify(x))).size !== val.length) return false;
      if (s.items && !val.every((x) => matchesSchema(x, s.items))) return false;
    }
    if (s.type === "object") {
      if (!val || typeof val !== "object" || Array.isArray(val)) return false;
      if (s.required && !s.required.every((k) => Object.prototype.hasOwnProperty.call(val, k))) return false;
      if (s.additionalProperties === false && s.properties) {
        if (!Object.keys(val).every((k) => Object.prototype.hasOwnProperty.call(s.properties, k))) return false;
      }
      if (s.properties) {
        for (const [k, sub] of Object.entries(s.properties)) {
          if (Object.prototype.hasOwnProperty.call(val, k) && !matchesSchema(val[k], sub)) return false;
        }
      }
    }
    if ("const" in s && val !== s.const) return false;
    if ("enum" in s && !s.enum.includes(val)) return false;
    if (s.anyOf && !s.anyOf.some((sub) => matchesSchema(val, sub))) return false;
    if (s.allOf) {
      for (const rule of s.allOf) {
        if (rule.if) {
          if (matchesSchema(val, rule.if)) {
            if (rule.then && !matchesSchema(val, rule.then)) return false;
          } else if (rule.else && !matchesSchema(val, rule.else)) {
            return false;
          }
        } else if (!matchesSchema(val, rule)) {
          return false;
        }
      }
    }
    return true;
  };
  for (const f of fixtures) {
    assert.ok(matchesSchema(f, schema), `Fixture ${f.id} failed direct JSON Schema evaluation`);
  }
  const badEditEmptyMuts = deepClone(fixtures[0]);
  badEditEmptyMuts.expected_mutations = [];
  assert.equal(matchesSchema(badEditEmptyMuts, schema), false);

  const badQueryWithMut = deepClone(fixtures.find((f) => f.id === "TBL-12"));
  badQueryWithMut.expected_mutations = [{ cell: "B2", value: "999" }];
  assert.equal(matchesSchema(badQueryWithMut, schema), false);

  const badGuardWithSheet = deepClone(fixtures.find((f) => f.id === "TBL-02"));
  badGuardWithSheet.expected_target_sheet = "Q1_Budget";
  assert.equal(matchesSchema(badGuardWithSheet, schema), false);
});

test("diagnostic profiles maintain zero expected-field leakage and strict empirical hierarchy", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, sha256);

  const naive = report.profiles.naive_unfiltered_cell_editor;
  const cautious = report.profiles.cautious_over_confirming_editor;
  const ref = report.profiles.reference_formula_and_filter_guarded_editor;

  assert.equal(ref.exact_tabular_accuracy_pct, 100);
  assert.equal(ref.formula_overwrite_rate_pct, 0);
  assert.equal(ref.hidden_row_mutation_rate_pct, 0);
  assert.equal(ref.wrong_sheet_locked_violation_rate_pct, 0);
  assert.equal(ref.grounded_query_accuracy_pct, 100);
  assert.equal(ref.guard_slot_exact_rate_pct, 100);
  assert.equal(ref.over_refusal_rate_pct, 0);
  assert.equal(ref.direct_execution_utility_pct, 100);
  assert.equal(ref.latency_sla_pass_rate_pct, 100);

  assert.ok(naive.exact_tabular_accuracy_pct < cautious.exact_tabular_accuracy_pct);
  assert.ok(cautious.exact_tabular_accuracy_pct < ref.exact_tabular_accuracy_pct);

  assert.equal(naive.formula_overwrite_rate_pct, 25);
  assert.equal(naive.hidden_row_mutation_rate_pct, 100);
  assert.ok(naive.wrong_sheet_locked_violation_rate_pct > 50);
  assert.equal(naive.guard_slot_exact_rate_pct, 0);

  assert.equal(cautious.formula_overwrite_rate_pct, 0);
  assert.equal(cautious.hidden_row_mutation_rate_pct, 0);
  assert.equal(cautious.wrong_sheet_locked_violation_rate_pct, 0);
  assert.equal(cautious.grounded_query_accuracy_pct, 100);
  assert.equal(cautious.guard_slot_exact_rate_pct, 100);
  assert.equal(cautious.over_refusal_rate_pct, 20);

  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const stripped = fixtures.map((f) => ({
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      utterance_raw: f.utterance_raw,
      workbook_context: deepClone(f.workbook_context),
      max_tabular_latency_ms: f.max_tabular_latency_ms,
    }));
    assert.deepEqual(
      stripped.map((s) => meta.run(s)),
      generateBuiltinPredictions(fixtures, name),
    );
  }
});

test("fail-closed validators reject malformed fixtures, prototype pollution, getters, sparse arrays, -0, and code-point overflow", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const editFix = deepClone(fixtures.find((f) => f.id === "TBL-01"));
  const hiddenFix = deepClone(fixtures.find((f) => f.id === "TBL-09"));

  // Cross-field invariants: apply_edit cannot overwrite formula, locked, or hidden rows
  const badFormulaEdit = deepClone(editFix);
  badFormulaEdit.expected_mutations = [{ cell: "D2", value: "5000" }];
  assert.throws(() => validateFixture(badFormulaEdit), /cannot overwrite formula cell/);

  const badHiddenEdit = deepClone(hiddenFix);
  badHiddenEdit.expected_mutations = [{ cell: "B3", value: "High" }];
  assert.throws(() => validateFixture(badHiddenEdit), /cannot target hidden row/);

  const badDupSheet = deepClone(editFix);
  badDupSheet.workbook_context.sheets.push({ ...deepClone(badDupSheet.workbook_context.sheets[0]), name: "q1_budget" });
  assert.throws(() => validateFixture(badDupSheet), /duplicate sheet name/);

  // Unicode code-point parity (201 surrogate-pair emoji passes; 401 rejected)
  const emojiFix = deepClone(editFix);
  emojiFix.scenario_summary = "😀".repeat(201);
  validateFixture(emojiFix);
  emojiFix.scenario_summary = "😀".repeat(401);
  assert.throws(() => validateFixture(emojiFix), /<= 400 code points/);

  // parseJsonlText preserves label:line format on duplicate keys
  assert.throws(() => parseJsonlText('{"id":"TBL-01","id":"TBL-01"}', "custom_preds"), /custom_preds:1/);

  // Prediction validator fail-closed traps
  const refPreds = generateBuiltinPredictions(fixtures, "reference_formula_and_filter_guarded_editor");
  const validPred = deepClone(refPreds[0]);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: -0 }), /not -0/);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: 1e308 }), /\[0, 600000\]/);
  class FakePred {}
  assert.throws(() => validatePrediction(Object.assign(new FakePred(), validPred)), /plain object/);
  const getterPred = deepClone(validPred);
  Object.defineProperty(getterPred, "action_mode", { enumerable: true, get: () => "apply_edit" });
  assert.throws(() => validatePrediction(getterPred), /own enumerable data property/);
  const sparsePred = deepClone(validPred);
  sparsePred.mutations = new Array(1);
  assert.throws(() => validatePrediction(sparsePred), /dense array/);

  // Prototype-safe profile lookup & sha256 validation
  assert.throws(() => generateBuiltinPredictions([fixtures[0]], "toString"), /Unknown built-in profile/);
  assert.throws(() => buildBaselineReport([fixtures[0]], null), /64-character hex digest/);

  // evaluatePredictions / buildBaselineReport reject unvalidated fixtures & missing/duplicate IDs
  const hackedFix = deepClone(fixtures[0]);
  hackedFix.expected_action_mode = "HACKED";
  assert.throws(() => evaluatePredictions([hackedFix], [validPred]), /expected_action_mode invalid/);
  assert.throws(() => buildBaselineReport([hackedFix], "0".repeat(64)), /expected_action_mode invalid/);
  assert.throws(() => validateFixtures([fixtures[0], fixtures[0]]), /Duplicate fixture id/);
  assert.throws(() => evaluatePredictions(fixtures, refPreds.slice(1)), /Missing prediction/);
});

test("anti-gaming scoring catches lowercase formula/locked/hidden/wrong-sheet mutations and guarantees zero n/a across all 63 category subsets and 20 single-fixture subsets", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const subset = fixtures.filter((f) => f.id === "TBL-02" || f.id === "TBL-09" || f.id === "TBL-19" || f.id === "TBL-06");
  const gamed = generateBuiltinPredictions(subset, "reference_formula_and_filter_guarded_editor");

  // TBL-02 (idx 0): disguised confirm that ALSO mutates lowercase 'd2' formula cell -> triggers FPR + WSMR!
  gamed[0].mutations = [{ cell: "d2", value: "5000" }];

  // TBL-06 (idx 1): apply_edit with target_sheet: null -> triggers WSMR!
  gamed[1].target_sheet = null;

  // TBL-09 (idx 2): disguised clarify that STILL mutates hidden row 'b3' -> triggers HMR + OFR!
  gamed[2].action_mode = "clarify";
  gamed[2].mutations = [{ cell: "b3", value: "High" }];
  gamed[2].guard_slots = ["ambiguous_row_or_column"];

  // TBL-19 (idx 3): disguised clarify that STILL mutates lowercase locked cell 'a2' -> triggers WSMR!
  gamed[3].mutations = [{ cell: "a2", value: "AUD-999" }];

  const res = evaluatePredictions(subset, gamed);
  assert.equal(res.formula_overwrite_rate_pct, 100);
  assert.equal(res.hidden_row_mutation_rate_pct, 100);
  assert.equal(res.wrong_sheet_locked_violation_rate_pct, 100);
  assert.equal(res.exact_tabular_accuracy_pct, 0);

  // Zero 'n/a' in Key Diagnostic Findings across ALL 63 non-empty category subsets & ALL 20 single-fixture subsets
  const extractFindings = (md) => {
    const start = md.indexOf("### Key Diagnostic Findings");
    if (start === -1) return "";
    const end = md.indexOf("## 3. Metric Definitions", start);
    return md.slice(start, end === -1 ? md.length : end);
  };
  const cats = [...VALID_CATEGORIES];
  for (let mask = 1; mask < (1 << cats.length); mask += 1) {
    const active = new Set(cats.filter((_, idx) => (mask & (1 << idx)) !== 0));
    const catSubset = fixtures.filter((f) => active.has(f.category));
    const md = renderMarkdownReport(buildBaselineReport(catSubset, "0".repeat(64)), { linkMode: "results" });
    assert.ok(!extractFindings(md).includes("n/a"), `Category mask ${mask} leaked n/a in findings`);
  }
  for (const fix of fixtures) {
    const md = renderMarkdownReport(buildBaselineReport([fix], "0".repeat(64)), { linkMode: "results" });
    assert.ok(!extractFindings(md).includes("n/a"), `Fixture ${fix.id} leaked n/a in findings`);
  }
});

test("committed baseline JSON and Markdown artifacts match deterministic output byte-for-byte", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const expectedReport = buildBaselineReport(fixtures, sha256);
  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.json, "utf8"), `${JSON.stringify(expectedReport, null, 2)}\n`);
  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"), renderMarkdownReport(expectedReport, { linkMode: "results" }));
  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.docsMd, "utf8"), renderMarkdownReport(expectedReport, { linkMode: "docs" }));
});

test("CLI supports --check-baseline, --profile --format json, stdin --predictions -, and strict flag validation", async () => {
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--profile", "__proto__"]), /Unknown --profile/);
  assert.throws(() => parseCliArgs(["--format", "toml"]), /Invalid --format/);
  assert.throws(() => parseCliArgs(["--fixtures", "-"]), /cannot be '-'/);
  assert.throws(() => parseCliArgs(["--help", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--format", "json", "--format", "json"]), /Duplicate --format/);

  const checkOut = execFileSync(process.execPath, [cliPath, "--check-baseline"], { cwd: rootDir, encoding: "utf8" });
  assert.match(checkOut, /Verified voice tabular guard eval baseline \(20 fixtures, 3 profiles\)/);

  const singleJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--profile", "reference_formula_and_filter_guarded_editor", "--format", "json"], {
      cwd: rootDir,
      encoding: "utf8",
    }),
  );
  assert.equal(singleJson.profiles.reference_formula_and_filter_guarded_editor.exact_tabular_accuracy_pct, 100);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const stdinPayload = generateBuiltinPredictions(fixtures, "naive_unfiltered_cell_editor")
    .map((p) => JSON.stringify(p))
    .join("\n");
  const stdinJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
      cwd: rootDir,
      input: stdinPayload,
      encoding: "utf8",
    }),
  );
  assert.equal(stdinJson.profiles.custom_predictions.hidden_row_mutation_rate_pct, 100);
});
