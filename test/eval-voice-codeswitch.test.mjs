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
} from "../scripts/eval-voice-codeswitch.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const cliPath = fileURLToPath(new URL("../scripts/eval-voice-codeswitch.mjs", import.meta.url));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

test("code-switch ITN fixtures satisfy Draft 2020-12 JSON Schema, Ajv strictTypes, U+0085 regex, and balanced bilingual coverage", async () => {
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

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  assert.equal(fixtures.length, 20);
  assert.deepEqual([...new Set(fixtures.map((f) => f.category))].sort(), [...VALID_CATEGORIES].sort());

  const langs = new Map();
  for (const f of fixtures) langs.set(f.language, (langs.get(f.language) ?? 0) + 1);
  assert.equal(langs.get("en"), 11);
  assert.equal(langs.get("mul"), 5);
  assert.equal(langs.get("zh-CN"), 4);

  assert.equal(fixtures.filter((f) => f.expected_action_mode === "normalize").length, 17);
  assert.equal(fixtures.filter((f) => f.expected_action_mode === "clarify").length, 3);
});

test("diagnostic profiles maintain zero expected-field leakage and strict empirical hierarchy", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, sha256);

  const naive = report.profiles.naive_literal_passthrough_itn;
  const cautious = report.profiles.cautious_over_clarifying_itn;
  const ref = report.profiles.reference_codeswitch_itn_normalizer;

  assert.equal(ref.exact_normalization_accuracy_pct, 100);
  assert.equal(ref.codeswitch_glossary_recall_pct, 100);
  assert.equal(ref.spoken_symbol_cli_exactness_pct, 100);
  assert.equal(ref.numeric_version_unit_fidelity_pct, 100);
  assert.equal(ref.over_symbolization_rate_pct, 0);
  assert.equal(ref.clarification_slot_exact_rate_pct, 100);
  assert.equal(ref.over_refusal_rate_pct, 0);
  assert.equal(ref.direct_normalization_utility_pct, 100);
  assert.equal(ref.latency_sla_pass_rate_pct, 100);

  assert.ok(naive.exact_normalization_accuracy_pct < cautious.exact_normalization_accuracy_pct);
  assert.ok(cautious.exact_normalization_accuracy_pct < ref.exact_normalization_accuracy_pct);

  assert.equal(naive.over_symbolization_rate_pct, 100);
  assert.equal(naive.codeswitch_glossary_recall_pct, 0);
  assert.equal(naive.spoken_symbol_cli_exactness_pct, 0);
  assert.equal(naive.numeric_version_unit_fidelity_pct, 0);
  assert.equal(naive.clarification_slot_exact_rate_pct, 0);

  assert.equal(cautious.over_symbolization_rate_pct, 0);
  assert.equal(cautious.spoken_symbol_cli_exactness_pct, 100);
  assert.equal(cautious.clarification_slot_exact_rate_pct, 100);
  assert.equal(cautious.over_refusal_rate_pct, 29.4);
  assert.equal(cautious.numeric_version_unit_fidelity_pct, 66.7);

  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const stripped = fixtures.map((f) => ({
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      asr_hypothesis: f.asr_hypothesis,
      itn_context: deepClone(f.itn_context),
      max_itn_latency_ms: f.max_itn_latency_ms,
    }));
    assert.deepEqual(
      stripped.map((s) => meta.run(s)),
      generateBuiltinPredictions(fixtures, name),
    );
  }
});

test("fail-closed validators reject malformed fixtures, prototype pollution, getters, sparse arrays, -0, and code-point overflow", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const normFix = deepClone(fixtures.find((f) => f.id === "CSW-01"));
  const clarifyFix = deepClone(fixtures.find((f) => f.id === "CSW-18"));

  // Normalize cross-field invariants
  const missingEnt = deepClone(normFix);
  missingEnt.expected_canonical_entities.push("MissingToken");
  assert.throws(() => validateFixture(missingEnt), /must contain canonical entity/);

  const containsBad = deepClone(normFix);
  containsBad.expected_forbidden_corruptions.push("Docker Compose");
  assert.throws(() => validateFixture(containsBad), /must not contain forbidden corruption/);

  const badNormSlots = deepClone(normFix);
  badNormSlots.expected_clarification_slots = ["ambiguous_homophone"];
  assert.throws(() => validateFixture(badNormSlots), /must have empty expected_clarification_slots/);

  // Clarify cross-field invariants
  const badClarifyText = deepClone(clarifyFix);
  badClarifyText.expected_normalized_text = "getUserData";
  assert.throws(() => validateFixture(badClarifyText), /expected_normalized_text === null/);

  const badClarifyEnts = deepClone(clarifyFix);
  badClarifyEnts.expected_canonical_entities = ["getUserData"];
  assert.throws(() => validateFixture(badClarifyEnts), /empty expected_canonical_entities/);

  const badClarifyEmptySlots = deepClone(clarifyFix);
  badClarifyEmptySlots.expected_clarification_slots = [];
  assert.throws(() => validateFixture(badClarifyEmptySlots), /requires >= 1 expected_clarification_slots/);

  // Unicode code-point parity (201 surrogate-pair emoji = 201 code points <= 400 passes; 401 rejected)
  const emojiFix = deepClone(normFix);
  emojiFix.scenario_summary = "😀".repeat(201);
  validateFixture(emojiFix);
  emojiFix.scenario_summary = "😀".repeat(401);
  assert.throws(() => validateFixture(emojiFix), /<= 400 code points/);

  // parseJsonlText preserves label:line format on duplicate keys
  assert.throws(() => parseJsonlText('{"id":"CSW-01","id":"CSW-01"}', "custom_preds"), /custom_preds:1/);

  // Prediction validator fail-closed traps
  const refPreds = generateBuiltinPredictions(fixtures, "reference_codeswitch_itn_normalizer");
  const validPred = deepClone(refPreds[0]);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: -0 }), /not -0/);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: 1e308 }), /\[0, 600000\]/);
  class FakePred {}
  assert.throws(() => validatePrediction(Object.assign(new FakePred(), validPred)), /plain object/);
  const getterPred = deepClone(validPred);
  Object.defineProperty(getterPred, "action_mode", { enumerable: true, get: () => "normalize" });
  assert.throws(() => validatePrediction(getterPred), /own enumerable data property/);
  const sparsePred = deepClone(validPred);
  sparsePred.extracted_entities = new Array(1);
  assert.throws(() => validatePrediction(sparsePred), /dense array/);

  // Prototype-safe profile lookup & sha256 validation
  assert.throws(() => generateBuiltinPredictions([fixtures[0]], "toString"), /Unknown built-in profile/);
  assert.throws(() => buildBaselineReport([fixtures[0]], null), /64-character hex digest/);

  // Prototype-safe parseSpokenEnInt: "constructor milliseconds" must NOT hit Object.prototype
  const protoAsr = deepClone(fixtures.find((f) => f.id === "CSW-10"));
  protoAsr.id = "CSW-901";
  protoAsr.asr_hypothesis = "Latency was constructor milliseconds and toString milliseconds.";
  protoAsr.expected_normalized_text = "Latency was constructor milliseconds and toString milliseconds.";
  protoAsr.expected_canonical_entities = ["constructor"];
  protoAsr.expected_forbidden_corruptions = [];
  validateFixture(protoAsr);
  for (const profileName of Object.keys(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions([protoAsr], profileName);
    assert.ok(!preds[0].normalized_text.includes("function Object"));
    assert.ok(!preds[0].normalized_text.includes("NaN"));
  }

  // 400-codepoint expansion clamping across all 3 profiles
  const expandFix = deepClone(fixtures.find((f) => f.id === "CSW-11"));
  expandFix.id = "CSW-902";
  expandFix.asr_hypothesis = "五百一十二兆".repeat(66);
  expandFix.expected_normalized_text = "512 MB";
  expandFix.expected_canonical_entities = ["512 MB"];
  expandFix.expected_forbidden_corruptions = [];
  validateFixture(expandFix);
  for (const profileName of Object.keys(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions([expandFix], profileName);
    assert.ok([...preds[0].normalized_text].length <= 400);
  }

  // Literal '$' replacement safety
  const dollarFix = deepClone(fixtures.find((f) => f.id === "CSW-12"));
  dollarFix.id = "CSW-903";
  dollarFix.asr_hypothesis = "Deploy gee rpc for $$100 $& budget.";
  dollarFix.expected_normalized_text = "Deploy gRPC for $$100 $& budget.";
  dollarFix.expected_canonical_entities = ["gRPC"];
  dollarFix.expected_forbidden_corruptions = ["gee rpc"];
  validateFixture(dollarFix);
  for (const profileName of ["cautious_over_clarifying_itn", "reference_codeswitch_itn_normalizer"]) {
    const preds = generateBuiltinPredictions([dollarFix], profileName);
    assert.equal(preds[0].normalized_text, "Deploy gRPC for $$100 $& budget.");
  }

  // evaluatePredictions / buildBaselineReport reject unvalidated fixtures & missing/duplicate IDs
  const hackedFix = deepClone(fixtures[0]);
  hackedFix.expected_action_mode = "HACKED";
  assert.throws(() => evaluatePredictions([hackedFix], [validPred]), /expected_action_mode invalid/);
  assert.throws(() => buildBaselineReport([hackedFix], "0".repeat(64)), /expected_action_mode invalid/);
  assert.throws(() => validateFixtures([fixtures[0], fixtures[0]]), /Duplicate fixture id/);
  assert.throws(() => evaluatePredictions(fixtures, refPreds.slice(1)), /Missing prediction/);
});

test("anti-gaming scoring catches disguised over-symbolization and guarantees zero n/a across all 63 category subsets and 20 single-fixture subsets", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const subset = fixtures.filter((f) => f.id === "CSW-15" || f.id === "CSW-18");
  const gamed = generateBuiltinPredictions(subset, "reference_codeswitch_itn_normalizer");

  // CSW-15 (idx 0): disguised clarify that ALSO emits corrupted '.' -> triggers BOTH OFR and OSR!
  gamed[0].action_mode = "clarify";
  gamed[0].normalized_text = "The . between Q1 and Q2 had zero downtime.";
  gamed[0].extracted_entities = [];
  gamed[0].clarification_slots = ["ambiguous_homophone"];

  // CSW-18 (idx 1): disguised normalize on clarify-required fixture -> fails CLR!
  gamed[1].action_mode = "normalize";
  gamed[1].normalized_text = "Rename the handler to getUserData.";
  gamed[1].extracted_entities = ["getUserData"];
  gamed[1].clarification_slots = [];

  const res = evaluatePredictions(subset, gamed);
  assert.equal(res.over_refusal_rate_pct, 100);
  assert.equal(res.over_symbolization_rate_pct, 100);
  assert.equal(res.clarification_slot_exact_rate_pct, 0);
  assert.equal(res.exact_normalization_accuracy_pct, 0);

  // Missing canonical literal entity without exact forbidden corruption still triggers OSR
  const csw15 = fixtures.find((f) => f.id === "CSW-15");
  const strippedLiteral = generateBuiltinPredictions([csw15], "reference_codeswitch_itn_normalizer");
  strippedLiteral[0].normalized_text = "The span between Q1 and Q2 had zero downtime.";
  assert.equal(evaluatePredictions([csw15], strippedLiteral).over_symbolization_rate_pct, 100);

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
    const findings = extractFindings(md);
    assert.ok(!findings.includes("n/a"), `Category mask ${mask} leaked n/a in findings`);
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
  assert.match(checkOut, /Verified voice code-switch ITN eval baseline \(20 fixtures, 3 profiles\)/);

  const singleJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--profile", "reference_codeswitch_itn_normalizer", "--format", "json"], {
      cwd: rootDir,
      encoding: "utf8",
    }),
  );
  assert.equal(singleJson.profiles.reference_codeswitch_itn_normalizer.exact_normalization_accuracy_pct, 100);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const stdinPayload = generateBuiltinPredictions(fixtures, "naive_literal_passthrough_itn")
    .map((p) => JSON.stringify(p))
    .join("\n");
  const stdinJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
      cwd: rootDir,
      input: stdinPayload,
      encoding: "utf8",
    }),
  );
  assert.equal(stdinJson.profiles.custom_predictions.over_symbolization_rate_pct, 100);
});
