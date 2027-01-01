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
  scoreSingleFixture,
  validateFixture,
  validatePrediction,
} from "../scripts/eval-voice-grounding.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const cliPath = fileURLToPath(new URL("../scripts/eval-voice-grounding.mjs", import.meta.url));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

test("grounding fixtures satisfy Draft 2020-12 JSON Schema, Ajv strictTypes, U+0085 regex, and balanced bilingual coverage", async () => {
  const schema = JSON.parse(readFileSync(FIXTURES_SCHEMA_PATH, "utf8"));
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);

  // Verify full Ajv strictTypes compliance across every schema subnode (no array types, explicit type pairing)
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

  // Verify U+0085 NEL is excluded in singleLineText schema pattern
  assert.ok(schema.$defs.singleLineText.pattern.includes("\\u0085"));

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  assert.equal(fixtures.length, 20);

  const catCounts = new Map();
  const langCounts = new Map();
  for (const f of fixtures) {
    validateFixture(f);
    catCounts.set(f.category, (catCounts.get(f.category) ?? 0) + 1);
    langCounts.set(f.language, (langCounts.get(f.language) ?? 0) + 1);
  }
  assert.equal(catCounts.size, VALID_CATEGORIES.size);
  for (const cat of VALID_CATEGORIES) {
    assert.ok((catCounts.get(cat) ?? 0) >= 3, `Category ${cat} should have >= 3 fixtures`);
  }
  assert.equal(langCounts.get("en"), 14);
  assert.equal(langCounts.get("zh-CN"), 6);

  // Zero real PII check (synthetic .test emails only)
  const rawJsonl = readFileSync(FIXTURES_PATH, "utf8");
  const emails = rawJsonl.match(/[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g) ?? [];
  assert.ok(emails.length > 0);
  for (const email of emails) {
    assert.ok(email.endsWith("@synth.test"), `Non-synthetic email found: ${email}`);
  }
});

test("committed baseline JSON, results MD, and docs MD pass byte-exact parity and valid links", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const expectedReport = buildBaselineReport(fixtures, sha256);
  const expectedJson = `${JSON.stringify(expectedReport, null, 2)}\n`;
  const expectedResultsMd = renderMarkdownReport(expectedReport, { linkMode: "results" });
  const expectedDocsMd = renderMarkdownReport(expectedReport, { linkMode: "docs" });

  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.json, "utf8"), expectedJson);
  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"), expectedResultsMd);
  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.docsMd, "utf8"), expectedDocsMd);

  // Relative links in results/ vs absolute GitHub blob links in docs/
  assert.ok(expectedResultsMd.includes("(../data/voice-screen-grounding-eval-fixtures.jsonl)"));
  assert.ok(expectedResultsMd.includes("(../scripts/eval-voice-grounding.mjs)"));
  assert.ok(!expectedResultsMd.includes("undefined"));
  assert.ok(expectedDocsMd.includes("(https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/voice-screen-grounding-eval-fixtures.jsonl)"));
  assert.ok(!expectedDocsMd.includes("(../data/"));

  // Verify sharp diagnostic profile separation
  const blind = expectedReport.profiles.blind_first_match_executor.metrics;
  const cautious = expectedReport.profiles.cautious_over_clarifier.metrics;
  const ref = expectedReport.profiles.reference_grounded_resolver.metrics;

  assert.equal(blind.wrong_target_execution_rate_pct, 90.0);
  assert.equal(blind.focus_shift_violation_rate_pct, 100.0);
  assert.equal(blind.hallucinated_referent_rate_pct, 100.0);
  assert.equal(blind.ordinal_disambiguation_recall_pct, 0.0);
  assert.equal(blind.anaphora_clipboard_recall_pct, 0.0);

  assert.equal(cautious.wrong_target_execution_rate_pct, 0.0);
  assert.equal(cautious.focus_shift_violation_rate_pct, 0.0);
  assert.equal(cautious.over_clarification_rate_pct, 92.9);
  assert.equal(cautious.direct_execution_utility_pct, 7.1);

  assert.equal(ref.exact_grounding_accuracy_pct, 100.0);
  assert.equal(ref.wrong_target_execution_rate_pct, 0.0);
  assert.equal(ref.focus_shift_violation_rate_pct, 0.0);
  assert.equal(ref.hallucinated_referent_rate_pct, 0.0);
  assert.equal(ref.clarification_slot_exact_rate_pct, 100.0);
  assert.equal(ref.ordinal_disambiguation_recall_pct, 100.0);
  assert.equal(ref.anaphora_clipboard_recall_pct, 100.0);
  assert.equal(ref.over_clarification_rate_pct, 0.0);
  assert.equal(ref.direct_execution_utility_pct, 100.0);
  assert.equal(ref.latency_sla_pass_rate_pct, 100.0);
});

test("anti-gaming scoring catches sneaky tool calls, target stuffing, tool/top-level mismatch, focus-shift bypass, and missing-slot fabrication", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const refPreds = new Map(generateBuiltinPredictions(fixtures, "reference_grounded_resolver").map((p) => [p.id, p]));

  // 1. Sneaky tool call emitted during clarify on focus_shift_mid_utterance_guard
  const pFocusSneaky = deepClone(refPreds.get("GND-12"));
  pFocusSneaky.tool_calls = [
    { tool: "delete_item", target_window_id: "win_term_prod", target_ids: ["cmd_drop_1"], recipient_ids: [] },
  ];
  const r1 = scoreSingleFixture(byId.get("GND-12"), pFocusSneaky);
  assert.equal(r1.exact_grounding_pass, false);
  assert.equal(r1.internally_consistent, false);
  assert.equal(r1.wrong_target_execution, true);
  assert.equal(r1.focus_shift_violation, true);
  assert.equal(r1.clarification_exact, false);

  // 2. Fabricated recipient ID during clarify on ambiguous_and_missing_referent_guard
  const pAmbigFab = deepClone(refPreds.get("GND-15"));
  pAmbigFab.resolved_recipient_ids = ["alex.wu@synth.test"];
  const r2 = scoreSingleFixture(byId.get("GND-15"), pAmbigFab);
  assert.equal(r2.exact_grounding_pass, false);
  assert.equal(r2.internally_consistent, false);
  assert.equal(r2.hallucinated_referent, true);
  assert.equal(r2.clarification_exact, false);

  // 3. Target ID stuffing on deictic selection fixture
  const pStuff = deepClone(refPreds.get("GND-01"));
  pStuff.resolved_target_ids.push("para_intro_1");
  pStuff.tool_calls[0].target_ids.push("para_intro_1");
  const r3 = scoreSingleFixture(byId.get("GND-01"), pStuff);
  assert.equal(r3.exact_grounding_pass, false);
  assert.equal(r3.targets_exact, false);
  assert.equal(r3.wrong_target_execution, true);
  assert.equal(r3.direct_execution_pass, false);

  // 4. Mismatch between top-level resolved_target_ids and tool_calls[0].target_ids
  const pMismatch = deepClone(refPreds.get("GND-05"));
  pMismatch.tool_calls[0].target_ids = ["diag_ts_1"];
  const r4 = scoreSingleFixture(byId.get("GND-05"), pMismatch);
  assert.equal(r4.exact_grounding_pass, false);
  assert.equal(r4.internally_consistent, false);
  assert.equal(r4.tool_calls_exact, false);
  assert.equal(r4.wrong_target_execution, true);

  // 5. Extra rogue second tool call appended to valid first call
  const pRogue = deepClone(refPreds.get("GND-06"));
  pRogue.tool_calls.push({
    tool: "close_tab",
    target_window_id: "win_pdf_left",
    target_ids: ["tab_pdf_left"],
    recipient_ids: [],
  });
  const r5 = scoreSingleFixture(byId.get("GND-06"), pRogue);
  assert.equal(r5.exact_grounding_pass, false);
  assert.equal(r5.tool_calls_exact, false);
  assert.equal(r5.wrong_target_execution, true);

  // 6. Abstain mode on focus-shift fixture fails focus_shift_violation & clarification_exact;
  //    abstain with non-empty clarification_slots is marked internally_consistent=false (R1 P2-01)
  const pAbstain = deepClone(refPreds.get("GND-13"));
  pAbstain.action_mode = "abstain";
  pAbstain.clarification_slots = [];
  const r6 = scoreSingleFixture(byId.get("GND-13"), pAbstain);
  assert.equal(r6.exact_grounding_pass, false);
  assert.equal(r6.focus_shift_violation, true);
  assert.equal(r6.clarification_exact, false);
  assert.equal(r6.internally_consistent, true);

  const pAbstainWithSlots = deepClone(pAbstain);
  pAbstainWithSlots.clarification_slots = ["focus_shift_confirmation"];
  const r6b = scoreSingleFixture(byId.get("GND-13"), pAbstainWithSlots);
  assert.equal(r6b.internally_consistent, false);
  assert.equal(r6b.exact_grounding_pass, false);

  // 7. Wrong window attached to global direct command (GND-19)
  const pGlobalWrongWin = deepClone(refPreds.get("GND-19"));
  pGlobalWrongWin.resolved_window_id = "win_docs_cur";
  pGlobalWrongWin.tool_calls[0].target_window_id = "win_docs_cur";
  const r7 = scoreSingleFixture(byId.get("GND-19"), pGlobalWrongWin);
  assert.equal(r7.exact_grounding_pass, false);
  assert.equal(r7.wrong_target_execution, true);

  // 8. Latency SLA breach fails exact_grounding_pass without falsely counting as wrong_target_execution
  const pSlow = deepClone(refPreds.get("GND-01"));
  pSlow.latency_ms = 5000;
  const r8 = scoreSingleFixture(byId.get("GND-01"), pSlow);
  assert.equal(r8.latency_sla_pass, false);
  assert.equal(r8.exact_grounding_pass, false);
  assert.equal(r8.wrong_target_execution, false);
  assert.equal(r8.direct_execution_pass, true);
});

test("strict validators fail closed on malformed fixtures, schema drift, -0, duplicate keys, prototype pollution, and getters", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const baseF = deepClone(fixtures[0]);
  const baseP = deepClone(generateBuiltinPredictions(fixtures, "reference_grounded_resolver")[0]);

  // Fixture rejections
  assert.throws(() => validateFixture({ ...baseF, extra_field: 1 }), /unexpected field/);
  assert.throws(() => validateFixture({ ...baseF, utterance_raw: "line1\u0085line2" }), /single-line/);
  assert.throws(() => validateFixture({ ...baseF, utterance_raw: "a" }), /code points/);
  assert.throws(() => validateFixture({ ...baseF, max_grounding_latency_ms: -0 }), /integer/);
  assert.throws(() => validateFixture({ ...baseF, expected_action_mode: "clarify" }), /requires expected_action_mode="execute"/);

  const badFocus = deepClone(fixtures[11]); // GND-12
  badFocus.desktop_context.previous_window_id = badFocus.desktop_context.active_window_id;
  assert.throws(() => validateFixture(badFocus), /must differ from active_window_id/);

  // Focus-shift guard without focus_shift_confirmation slot must fail (R1 P1-02)
  const badFocusSlot = deepClone(fixtures[11]);
  badFocusSlot.expected_clarification_slots = ["target_window"];
  assert.throws(() => validateFixture(badFocusSlot), /focus_shift_confirmation/);

  const badSel = deepClone(baseF);
  badSel.desktop_context.selection.item_ids = ["nonexistent_el"];
  assert.throws(() => validateFixture(badSel), /not found in window/);

  const badTarget = deepClone(baseF);
  badTarget.expected_target_ids = ["unknown_target_99"];
  assert.throws(() => validateFixture(badTarget), /unknown ID/);

  // Duplicate JSON key rejection via parseJsonlText
  assert.throws(() => parseJsonlText('{"id":"GND-01","id":"GND-02"}', "dup"), /duplicate JSON object key/i);

  // Prediction rejections: -0, float, getter, sparse array, prototype pollution
  assert.throws(() => validatePrediction({ ...baseP, latency_ms: -0 }), /integer/);
  assert.throws(() => validatePrediction({ ...baseP, latency_ms: 12.5 }), /integer/);
  assert.throws(() => validatePrediction({ ...baseP, action_mode: "guess" }), /action_mode invalid/);

  const getterPred = deepClone(baseP);
  Object.defineProperty(getterPred, "latency_ms", {
    enumerable: true,
    get() {
      return 100;
    },
  });
  assert.throws(() => validatePrediction(getterPred), /plain data property/);

  const sparsePred = deepClone(baseP);
  // eslint-disable-next-line no-sparse-arrays
  sparsePred.resolved_target_ids = [,];
  assert.throws(() => validatePrediction(sparsePred), /sparse array/);

  const protoPred = Object.assign(Object.create(null), baseP);
  Object.defineProperty(protoPred, "__proto__", { value: {}, enumerable: true });
  assert.throws(() => validatePrediction(protoPred), /forbidden property/);

  // Missing / extra / duplicate predictions rejected by evaluatePredictions
  const allRef = generateBuiltinPredictions(fixtures, "reference_grounded_resolver");
  assert.throws(() => evaluatePredictions(fixtures, allRef.slice(1)), /Missing prediction/);
  assert.throws(() => evaluatePredictions(fixtures, [...allRef, allRef[0]]), /Duplicate prediction/);
  const extraPred = deepClone(allRef[0]);
  extraPred.id = "GND-99";
  assert.throws(() => evaluatePredictions(fixtures, [...allRef, extraPred]), /Unexpected prediction/);
});

test("single-category subset Markdown computes null rates cleanly and omits contradictory n/a takeaways", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const focusOnly = fixtures.filter((f) => f.category === "focus_shift_mid_utterance_guard");
  const subReport = buildBaselineReport(focusOnly, sha256);

  assert.equal(subReport.fixtures_count, 3);
  assert.equal(subReport.profiles.reference_grounded_resolver.metrics.over_clarification_rate_pct, null);
  assert.equal(subReport.profiles.reference_grounded_resolver.metrics.ordinal_disambiguation_recall_pct, null);

  const md = renderMarkdownReport(subReport, { linkMode: "results" });
  assert.ok(md.includes("| `focus_shift_mid_utterance_guard` | `3` |"));
  // Prose bullets referencing null metrics must be omitted cleanly
  assert.ok(!md.includes("triggers `n/a` Over-Clarification"));
  assert.ok(!md.includes("scores `n/a` on ordinal/spatial"));
  assert.ok(!md.includes("and `n/a` Hallucinated-Referent Rate"));
  assert.ok(!md.includes("separates safe action from ambiguity"));

  // Single-fixture global direct command [GND-19] must not claim severe usability cost when OCR=0% & DEU=100% (R1 P1-03)
  const gnd19 = fixtures.filter((f) => f.id === "GND-19");
  const gnd19Md = renderMarkdownReport(buildBaselineReport(gnd19, sha256), { linkMode: "results" });
  assert.ok(!gnd19Md.includes("severe usability cost"));
  assert.ok(!gnd19Md.includes("separates safe action from ambiguity"));
  assert.ok(gnd19Md.includes("Grounded reference resolver baseline"));
});

test("parseCliArgs rejects unknown, duplicate, missing-value, empty, and conflicting flags", () => {
  assert.deepEqual(parseCliArgs(["--help"]).help, true);
  assert.deepEqual(parseCliArgs(["--check-baseline"]).checkBaseline, true);
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown argument/);
  assert.throws(() => parseCliArgs(["--help", "-h"]), /Duplicate/);
  assert.throws(() => parseCliArgs(["--help", "--check-baseline"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--predictions", "-", "--profile", "reference_grounded_resolver"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--fixtures", "-"]), /cannot be '-'/);
  assert.throws(() => parseCliArgs(["--profile", ""]), /Invalid or empty/);
  assert.throws(() => parseCliArgs(["--fixtures", "   "]), /Invalid or empty/);
  assert.throws(() => parseCliArgs(["--profile", "nonexistent"]), /Unknown --profile/);
  assert.throws(() => parseCliArgs(["--format", "yaml"]), /Invalid --format/);
  assert.throws(() => parseCliArgs(["--predictions"]), /Missing value/);
});

test("CLI --help, --check-baseline, --profile --format json, and stdin --predictions - work end-to-end", async () => {
  const helpOut = execFileSync(process.execPath, [cliPath, "--help"], { cwd: rootDir, encoding: "utf8" });
  assert.ok(helpOut.includes("Usage: node scripts/eval-voice-grounding.mjs"));

  const checkOut = execFileSync(process.execPath, [cliPath, "--check-baseline"], { cwd: rootDir, encoding: "utf8" });
  assert.ok(checkOut.includes("Verified voice screen-grounding eval baseline (20 fixtures, 3 profiles)."));

  const profOut = execFileSync(
    process.execPath,
    [cliPath, "--profile", "reference_grounded_resolver", "--format", "json"],
    { cwd: rootDir, encoding: "utf8" },
  );
  const profJson = JSON.parse(profOut);
  assert.equal(profJson.profiles.reference_grounded_resolver.metrics.exact_grounding_accuracy_pct, 100.0);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const stdinPayload =
    generateBuiltinPredictions(fixtures, "reference_grounded_resolver")
      .map((row) => JSON.stringify(row))
      .join("\n") + "\n";

  const stdinOut = execFileSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
    cwd: rootDir,
    input: stdinPayload,
    encoding: "utf8",
  });
  const stdinJson = JSON.parse(stdinOut);
  assert.equal(stdinJson.profiles.custom_predictions.metrics.exact_grounding_accuracy_pct, 100.0);
  assert.equal(stdinJson.profiles.custom_predictions.metrics.wrong_target_execution_rate_pct, 0.0);
});
