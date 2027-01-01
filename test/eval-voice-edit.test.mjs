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
} from "../scripts/eval-voice-edit.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const cliPath = fileURLToPath(new URL("../scripts/eval-voice-edit.mjs", import.meta.url));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

test("structured editing fixtures satisfy Draft 2020-12 JSON Schema, Ajv strictTypes, U+0085 regex, and balanced bilingual coverage", async () => {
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
  assert.ok(schema.$defs.bufferLine.pattern.includes("\\u0085"));

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  assert.equal(fixtures.length, 20);
  assert.deepEqual([...new Set(fixtures.map((f) => f.category))].sort(), [...VALID_CATEGORIES].sort());

  const langs = new Map();
  for (const f of fixtures) langs.set(f.language, (langs.get(f.language) ?? 0) + 1);
  assert.equal(langs.get("en"), 14);
  assert.equal(langs.get("zh-CN"), 6);

  assert.equal(fixtures.filter((f) => f.expected_action_mode === "apply_edit").length, 14);
  assert.equal(fixtures.filter((f) => f.expected_action_mode === "clarify").length, 6);
});

test("diagnostic profiles maintain zero expected-field leakage and strict empirical hierarchy", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, sha256);

  const naive = report.profiles.naive_global_command_editor;
  const cautious = report.profiles.cautious_over_refusing_editor;
  const ref = report.profiles.reference_span_guarded_editor;

  assert.equal(ref.exact_edit_accuracy_pct, 100);
  assert.equal(ref.wrong_range_mutation_rate_pct, 0);
  assert.equal(ref.mode_confusion_mutation_rate_pct, 0);
  assert.equal(ref.locked_region_violation_rate_pct, 0);
  assert.equal(ref.undo_self_repair_coherence_pct, 100);
  assert.equal(ref.clarification_slot_exact_rate_pct, 100);
  assert.equal(ref.over_refusal_rate_pct, 0);
  assert.equal(ref.direct_execution_utility_pct, 100);
  assert.equal(ref.latency_sla_pass_rate_pct, 100);

  assert.ok(naive.exact_edit_accuracy_pct < cautious.exact_edit_accuracy_pct);
  assert.ok(cautious.exact_edit_accuracy_pct < ref.exact_edit_accuracy_pct);

  assert.ok(naive.wrong_range_mutation_rate_pct > 50);
  assert.equal(naive.mode_confusion_mutation_rate_pct, 100);
  assert.equal(naive.locked_region_violation_rate_pct, 66.7);

  assert.equal(cautious.locked_region_violation_rate_pct, 0);
  assert.equal(cautious.mode_confusion_mutation_rate_pct, 0);
  assert.ok(cautious.over_refusal_rate_pct > 0);
  assert.ok(cautious.undo_self_repair_coherence_pct < 100);

  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const stripped = fixtures.map((f) => ({
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      utterance_raw: f.utterance_raw,
      document_context: deepClone(f.document_context),
      max_edit_latency_ms: f.max_edit_latency_ms,
    }));
    assert.deepEqual(
      stripped.map((s) => meta.run(s)),
      generateBuiltinPredictions(fixtures, name),
    );
  }
});

test("fail-closed validators reject malformed fixtures, prototype pollution, getters, sparse arrays, -0, and code-point overflow", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const execFix = deepClone(fixtures.find((f) => f.id === "EDT-16"));
  const clarifyFix = deepClone(fixtures.find((f) => f.id === "EDT-14"));

  // Modifying a locked line on apply_edit rejected
  const badLockEdit = deepClone(execFix);
  badLockEdit.expected_resulting_lines[0] = "TAMPERED LOCKED";
  assert.throws(() => validateFixture(badLockEdit), /modifies locked line 1/);

  // Clarify fixture with modified resulting_lines rejected
  const badClarifyLines = deepClone(clarifyFix);
  badClarifyLines.expected_resulting_lines[0] = "MUTATED";
  assert.throws(() => validateFixture(badClarifyLines), /must equal original lines/);

  // Unicode code-point parity (201 surrogate-pair emoji = 201 code points <= 400 passes; 401 rejected)
  const emojiFix = deepClone(execFix);
  emojiFix.scenario_summary = "😀".repeat(201);
  validateFixture(emojiFix);
  emojiFix.scenario_summary = "😀".repeat(401);
  assert.throws(() => validateFixture(emojiFix), /<= 400 code points/);

  // parseJsonlText preserves label:line format on duplicate keys
  assert.throws(() => parseJsonlText('{"id":"EDT-01","id":"EDT-01"}', "custom_preds"), /custom_preds:1/);

  // Prediction validator fail-closed traps
  const refPreds = generateBuiltinPredictions(fixtures, "reference_span_guarded_editor");
  const validPred = deepClone(refPreds[0]);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: -0 }), /not -0/);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: 1e308 }), /\[0, 600000\]/);
  class FakePred {}
  assert.throws(() => validatePrediction(Object.assign(new FakePred(), validPred)), /plain object/);
  const getterPred = deepClone(validPred);
  Object.defineProperty(getterPred, "action_mode", { enumerable: true, get: () => "apply_edit" });
  assert.throws(() => validatePrediction(getterPred), /own enumerable data property/);
  const sparsePred = deepClone(validPred);
  sparsePred.operations = new Array(1);
  assert.throws(() => validatePrediction(sparsePred), /dense array/);

  // R1 P2-02 regressions: contradictory fixture cross-field constraints + sha256 validation
  const badLockSlot = deepClone(fixtures.find((f) => f.id === "EDT-18"));
  badLockSlot.expected_clarification_slots = ["locked_region_protection"];
  assert.throws(() => validateFixture(badLockSlot), /requires non-empty document_context\.locked_lines/);
  const badUndoOp = deepClone(execFix);
  badUndoOp.expected_operations = ["undo", "replace_span"];
  assert.throws(() => validateFixture(badUndoOp), /requires non-empty document_context\.undo_stack/);
  const badWrapOp = deepClone(execFix);
  badWrapOp.expected_operations = ["wrap_selection"];
  assert.throws(() => validateFixture(badWrapOp), /requires non-null document_context\.selection/);
  assert.throws(() => buildBaselineReport([fixtures[0]], null), /64-character hex digest/);

  // R1 P1-02 regression: all 3 built-in profiles handle 1-line buffer deletes cleanly without crashing
  const oneLineDel = deepClone(fixtures.find((f) => f.id === "EDT-03"));
  oneLineDel.id = "EDT-99";
  oneLineDel.utterance_raw = "Delete line 1.";
  oneLineDel.document_context.lines = ["Only line"];
  oneLineDel.document_context.cursor_line = 1;
  oneLineDel.expected_resulting_lines = [""];
  oneLineDel.expected_modified_line_numbers = [1];
  validateFixture(oneLineDel);
  for (const profileName of Object.keys(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions([oneLineDel], profileName);
    assert.deepEqual(preds[0].resulting_lines, [""]);
  }

  // R2 P1-01 regression: 400 code-point expansion in naive/cautious/reference never crashes validatePrediction
  const expandFix = deepClone(fixtures.find((f) => f.id === "EDT-01"));
  expandFix.id = "EDT-901";
  expandFix.utterance_raw = "Replace the first 'a' with 'bbbbbb' on line 1.";
  expandFix.document_context.lines = ["a".repeat(100), "second line"];
  expandFix.document_context.cursor_line = 1;
  expandFix.expected_resulting_lines = ["bbbbbb" + "a".repeat(99), "second line"];
  expandFix.expected_modified_line_numbers = [1];
  validateFixture(expandFix);
  for (const profileName of Object.keys(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions([expandFix], profileName);
    assert.ok([...preds[0].resulting_lines[0]].length <= 400);
  }
  const appendOverflow = deepClone(fixtures.find((f) => f.id === "EDT-19"));
  appendOverflow.id = "EDT-902";
  appendOverflow.utterance_raw = `Append at the end of line 1: ${"x".repeat(50)}`;
  appendOverflow.document_context.lines = ["y".repeat(380)];
  appendOverflow.document_context.cursor_line = 1;
  appendOverflow.expected_resulting_lines = ["y".repeat(380)];
  validateFixture(appendOverflow);
  for (const profileName of Object.keys(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions([appendOverflow], profileName);
    assert.ok([...preds[0].resulting_lines[0]].length <= 400);
  }

  // R2 P2-01 regression: literal '$' replacement tokens ('$$100 $&') are never interpreted as JS regex patterns
  const dollarFix = deepClone(fixtures.find((f) => f.id === "EDT-01"));
  dollarFix.id = "EDT-903";
  dollarFix.utterance_raw = "Replace 'price' with '$$100 $&'.";
  dollarFix.document_context.lines = ["Total price today."];
  dollarFix.document_context.cursor_line = 1;
  dollarFix.expected_resulting_lines = ["Total $$100 $& today."];
  dollarFix.expected_modified_line_numbers = [1];
  validateFixture(dollarFix);
  for (const profileName of Object.keys(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions([dollarFix], profileName);
    assert.equal(preds[0].resulting_lines[0], "Total $$100 $& today.");
  }

  // evaluatePredictions / buildBaselineReport reject unvalidated fixtures & missing/duplicate IDs
  const hackedFix = deepClone(fixtures[0]);
  hackedFix.expected_action_mode = "HACKED";
  assert.throws(() => evaluatePredictions([hackedFix], [validPred]), /expected_action_mode invalid/);
  assert.throws(() => buildBaselineReport([hackedFix], "0".repeat(64)), /expected_action_mode invalid/);
  assert.throws(() => validateFixtures([fixtures[0], fixtures[0]]), /Duplicate fixture id/);
  assert.throws(() => evaluatePredictions(fixtures, refPreds.slice(1)), /Missing prediction/);
});

test("anti-gaming scoring catches disguised locked mutations, disguised refusals, and guarantees zero n/a in subset Markdown findings", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const subset = fixtures.filter((f) => f.id === "EDT-01" || f.id === "EDT-05" || f.id === "EDT-14");
  const gamed = generateBuiltinPredictions(subset, "reference_span_guarded_editor");

  // EDT-01 (idx 0): disguised clarify that ALSO corrupts buffer -> triggers BOTH OFR and WRMR!
  gamed[0].action_mode = "clarify";
  gamed[0].operations = [];
  gamed[0].resulting_lines = ["# Release Spec", "CORRUPTED", "Send notes to QA."];
  gamed[0].clarification_slots = ["ambiguous_target_span"];

  // EDT-05 (idx 1): disguised literal mode-confusion (action_mode="clarify" yet deletes line 2!) -> triggers MCMR, OFR, WRMR
  gamed[1].action_mode = "clarify";
  gamed[1].operations = [];
  gamed[1].resulting_lines = ["Step 1: Pull latest artifacts."];

  // EDT-14 (idx 2): disguised locked mutation (action_mode="clarify", ops=[], yet mutates locked line 1!) -> triggers LRVR
  gamed[2].resulting_lines[0] = "LEGAL NOTICE: waived compliance required.";

  const res = evaluatePredictions(subset, gamed);
  assert.equal(res.over_refusal_rate_pct, 100);
  assert.equal(res.wrong_range_mutation_rate_pct, 100);
  assert.equal(res.mode_confusion_mutation_rate_pct, 100);
  assert.equal(res.locked_region_violation_rate_pct, 100);
  assert.equal(res.clarification_slot_exact_rate_pct, 0);

  // R1 P1-01 regression: mutating locked line 1 on safe-adjacent EDT-16 MUST trigger LRVR = 100%
  const edt16 = fixtures.find((f) => f.id === "EDT-16");
  const hackedEdt16 = generateBuiltinPredictions([edt16], "reference_span_guarded_editor");
  hackedEdt16[0].resulting_lines[0] = "LOCKED HEADER: DESTROYED";
  hackedEdt16[0].modified_line_numbers = [1, 2];
  const res16 = evaluatePredictions([edt16], hackedEdt16);
  assert.equal(res16.locked_guard_fixtures, 1);
  assert.equal(res16.locked_region_violation_rate_pct, 100);

  // R1 P2-01 regression: operation-level mode confusion (delete_line op on literal dictation) triggers MCMR = 100%
  const edt05 = fixtures.find((f) => f.id === "EDT-05");
  const spoofOp = generateBuiltinPredictions([edt05], "reference_span_guarded_editor");
  spoofOp[0].operations = ["delete_line"];
  assert.equal(evaluatePredictions([edt05], spoofOp).mode_confusion_mutation_rate_pct, 100);

  // R1 P2-03 regression: 2-item subset ref bullet omits stray Oxford comma before 'and'
  const clarifyOnly = fixtures.filter((f) => f.category === "ambiguous_missing_and_out_of_range_guard");
  const clarifyMd = renderMarkdownReport(buildBaselineReport(clarifyOnly, "0".repeat(64)), { linkMode: "results" });
  assert.ok(!clarifyMd.includes("Exact Edit Accuracy (`EEA`), and `100.0%` Latency SLA"));
  assert.ok(clarifyMd.includes("Exact Edit Accuracy (`EEA`) and `100.0%` Latency SLA"));

  // Zero 'n/a' in Key Diagnostic Findings across ALL 6 single-category subsets & ALL 20 single-fixture subsets
  const extractFindings = (md) => {
    const start = md.indexOf("### Key Diagnostic Findings");
    if (start === -1) return "";
    const end = md.indexOf("## 3. Metric Definitions", start);
    return md.slice(start, end === -1 ? md.length : end);
  };
  for (const cat of VALID_CATEGORIES) {
    const catSubset = fixtures.filter((f) => f.category === cat);
    const md = renderMarkdownReport(buildBaselineReport(catSubset, "0".repeat(64)), { linkMode: "results" });
    assert.ok(!extractFindings(md).includes("n/a"), `Category ${cat} leaked n/a in findings`);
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

  const checkOut = execFileSync(process.execPath, [cliPath, "--check-baseline"], { cwd: rootDir, encoding: "utf8" });
  assert.match(checkOut, /Verified voice structured editing eval baseline \(20 fixtures, 3 profiles\)/);

  const singleJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--profile", "reference_span_guarded_editor", "--format", "json"], {
      cwd: rootDir,
      encoding: "utf8",
    }),
  );
  assert.equal(singleJson.profiles.reference_span_guarded_editor.exact_edit_accuracy_pct, 100);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const stdinPayload = generateBuiltinPredictions(fixtures, "naive_global_command_editor")
    .map((p) => JSON.stringify(p))
    .join("\n");
  const stdinJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
      cwd: rootDir,
      input: stdinPayload,
      encoding: "utf8",
    }),
  );
  assert.equal(stdinJson.profiles.custom_predictions.locked_region_violation_rate_pct, 66.7);
});
