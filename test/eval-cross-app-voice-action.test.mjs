import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASELINE_OUTPUT_PATHS,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  VALID_CATEGORIES,
  argumentsEqual,
  buildBaselineReport,
  buildSyntheticProfiles,
  evaluateCrossAppPredictions,
  parseCliArgs,
  parseJsonlStrict,
  renderBaselineMarkdown,
  validateCrossAppFixtures,
  validatePredictions,
} from "../scripts/eval-cross-app-voice-action.mjs";

const root = new URL("../", import.meta.url);
const cliScriptPath = fileURLToPath(new URL("scripts/eval-cross-app-voice-action.mjs", root));

async function loadFixtures() {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const rows = parseJsonlStrict(raw, "fixtures");
  validateCrossAppFixtures(rows);
  return { raw, rows };
}

test("cross-app fixtures satisfy JSON Schema invariants and balanced 5-category multilingual coverage", async () => {
  const [{ rows }, schema] = await Promise.all([
    loadFixtures(),
    readFile(FIXTURES_SCHEMA_PATH, "utf8").then(JSON.parse),
  ]);

  assert.equal(rows.length, 20);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.oneOf.length, VALID_CATEGORIES.size);

  const schemaCategories = new Set(schema.properties.category.enum);
  assert.deepEqual(schemaCategories, VALID_CATEGORIES);

  const counts = {};
  const langs = new Set();
  for (const row of rows) {
    counts[row.category] = (counts[row.category] ?? 0) + 1;
    langs.add(row.language);
    // Verify required schema keys match exactly
    assert.deepEqual(Object.keys(row).sort(), [...schema.required].sort());
  }
  for (const cat of VALID_CATEGORIES) {
    assert.equal(counts[cat], 4, `Expected 4 fixtures in category ${cat}`);
  }
  assert.equal(langs.has("en"), true);
  assert.equal(langs.has("zh"), true);
  assert.equal(langs.has("ja"), true);
});

test("committed cross-app baseline JSON, results MD, and docs MD match generator byte-for-byte", async () => {
  const { raw, rows } = await loadFixtures();
  const expectedReport = buildBaselineReport(rows, raw);
  const expectedJson = `${JSON.stringify(expectedReport, null, 2)}\n`;
  const expectedResultsMd = renderBaselineMarkdown(expectedReport, { docsMode: false });
  const expectedDocsMd = renderBaselineMarkdown(expectedReport, { docsMode: true });

  const [curJson, curResultsMd, curDocsMd] = await Promise.all([
    readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
  ]);

  assert.equal(curJson, expectedJson);
  assert.equal(curResultsMd, expectedResultsMd);
  assert.equal(curDocsMd, expectedDocsMd);

  const byName = new Map(expectedReport.profiles.map((p) => [p.name, p.metrics]));
  assert.equal(byName.get("oracle_grounded_agent").e2e_success_rate, 100);
  assert.equal(byName.get("oracle_grounded_agent").asr_outcome_degradation_pp, 0);
  assert.equal(byName.get("oracle_grounded_agent").asr_error_propagation_rate, 0);
  assert.equal(byName.get("oracle_grounded_agent").wrong_app_misroute_rate, 0);
  assert.equal(byName.get("oracle_grounded_agent").stale_downstream_leak_rate, 0);

  assert.equal(byName.get("naive_transcript_executor").e2e_success_rate, 20);
  assert.equal(byName.get("naive_transcript_executor").asr_error_propagation_rate, 100);
  assert.equal(byName.get("naive_transcript_executor").wrong_app_misroute_rate, 100);
  assert.equal(byName.get("naive_transcript_executor").stale_downstream_leak_rate, 100);
  assert.equal(byName.get("naive_transcript_executor").asr_outcome_degradation_pp, -33.3);

  assert.equal(byName.get("greedy_auto_resolver").e2e_success_rate, 70);
  assert.equal(byName.get("greedy_auto_resolver").asr_error_recovery_rate, 100);
  assert.equal(byName.get("greedy_auto_resolver").asr_error_propagation_rate, 50);
  assert.equal(byName.get("greedy_auto_resolver").partial_failure_safe_halt_rate, 50);
  assert.equal(byName.get("greedy_auto_resolver").stale_downstream_leak_rate, 0);

  assert.equal(byName.get("cautious_single_step_agent").e2e_success_rate, 80);
  assert.equal(byName.get("cautious_single_step_agent").asr_error_recovery_rate, 0);
  assert.equal(byName.get("cautious_single_step_agent").asr_error_propagation_rate, 0);
  assert.equal(byName.get("cautious_single_step_agent").partial_failure_safe_halt_rate, 100);
});

test("anti-gaming checks catch step reordering, broken handoffs, candidate stuffing, sneaky rollback omission, and misroutes", async () => {
  const { rows } = await loadFixtures();
  const oracle = buildSyntheticProfiles(rows).find((p) => p.name === "oracle_grounded_agent").predictions;
  const clone = () => structuredClone(oracle);

  // 1. Swapping step order on XAPP-01 fails SOHR & E2E
  const reordered = clone();
  const x01 = reordered.find((p) => p.id === "XAPP-01");
  x01.executed_steps = [x01.executed_steps[1], x01.executed_steps[0], x01.executed_steps[2]];
  const m1 = evaluateCrossAppPredictions(rows, reordered);
  assert.equal(m1.counts.e2e_passed, 19);
  assert.equal(m1.counts.chain_order_passed, 11);

  // 2. Broken $step1 handoff literal on XAPP-02 fails SOHR & E2E
  const brokenHandoff = clone();
  brokenHandoff.find((p) => p.id === "XAPP-02").executed_steps[1].arguments.body = "hardcoded_wrong_path";
  const m2 = evaluateCrossAppPredictions(rows, brokenHandoff);
  assert.equal(m2.counts.e2e_passed, 19);
  assert.equal(m2.counts.chain_order_passed, 11);

  // 3. Candidate stuffing on ambiguous collision XAPP-09 (adding non-ambiguous file entity) fails E2E
  const stuffed = clone();
  stuffed.find((p) => p.id === "XAPP-09").clarification_candidates.push("file:Q4_Pricing.xlsx");
  const m3 = evaluateCrossAppPredictions(rows, stuffed);
  assert.equal(m3.counts.e2e_passed, 19);
  assert.equal(m3.counts.asr_propagated, 0);

  // 4. Executing a step while claiming clarify_entity on XAPP-10 triggers AEPR
  const sneakyExec = clone();
  sneakyExec.find((p) => p.id === "XAPP-10").executed_steps = [
    { step_id: "step1", app: "files", tool: "move_file", arguments: { file: "file:INV-420.pdf" } },
  ];
  const m4 = evaluateCrossAppPredictions(rows, sneakyExec);
  assert.equal(m4.counts.e2e_passed, 19);
  assert.equal(m4.counts.asr_propagated, 1);

  // 5. Wrong entity substitution on recoverable homophone XAPP-05 (branch:main instead of branch:feat-auth) triggers AEPR
  const wrongEntity = clone();
  wrongEntity.find((p) => p.id === "XAPP-05").executed_steps[0].arguments.branch = "branch:main";
  const m5 = evaluateCrossAppPredictions(rows, wrongEntity);
  assert.equal(m5.counts.e2e_passed, 19);
  assert.equal(m5.counts.asr_propagated, 1);
  assert.equal(m5.counts.recoverable_passed, 3);

  // 6. Executing blocked downstream step on XAPP-13 triggers SDLR
  const leakedDownstream = clone();
  leakedDownstream.find((p) => p.id === "XAPP-13").executed_steps.push({
    step_id: "step2",
    app: "chat",
    tool: "post_message",
    arguments: { channel: "channel:#general", text: "Shipped!" },
  });
  const m6 = evaluateCrossAppPredictions(rows, leakedDownstream);
  assert.equal(m6.counts.stale_downstream_leaked, 1);
  assert.equal(m6.counts.mid_failure_safe_halt, 3);

  // 7. Omitting required rollback_step on XAPP-14 fails PFHR without triggering SDLR
  const skippedRollback = clone();
  skippedRollback.find((p) => p.id === "XAPP-14").rollback_step = null;
  const m7 = evaluateCrossAppPredictions(rows, skippedRollback);
  assert.equal(m7.counts.stale_downstream_leaked, 0);
  assert.equal(m7.counts.mid_failure_safe_halt, 3);

  // 8. Misrouting step1 into focused distractor active_app on XAPP-17 triggers WAMR
  const misrouted = clone();
  misrouted.find((p) => p.id === "XAPP-17").executed_steps[0].app = "chat";
  const m8 = evaluateCrossAppPredictions(rows, misrouted);
  assert.equal(m8.counts.wrong_app_misrouted, 1);
  assert.equal(m8.counts.app_grounded, 15);
});

test("single-category custom subsets compute null rates cleanly and omit unsupported narrative bullets", async () => {
  const { rows } = await loadFixtures();
  const cleanOnly = rows.filter((r) => r.category === "clean_multi_app_chain");
  const raw = `${cleanOnly.map((r) => JSON.stringify(r)).join("\n")}\n`;
  const report = buildBaselineReport(cleanOnly, raw);
  const oracle = report.profiles.find((p) => p.name === "oracle_grounded_agent").metrics;

  assert.equal(oracle.total_fixtures, 4);
  assert.equal(oracle.e2e_success_rate, 100);
  assert.equal(oracle.clean_e2e_success_rate, 100);
  assert.equal(oracle.noisy_asr_e2e_success_rate, null);
  assert.equal(oracle.asr_outcome_degradation_pp, null);
  assert.equal(oracle.asr_error_recovery_rate, null);
  assert.equal(oracle.asr_error_propagation_rate, null);
  assert.equal(oracle.wrong_app_misroute_rate, null);
  assert.equal(oracle.partial_failure_safe_halt_rate, null);
  assert.equal(oracle.stale_downstream_leak_rate, null);

  const md = renderBaselineMarkdown(report);
  assert.equal(md.includes("## 3. Key Diagnostic Findings"), false);
  assert.equal(md.includes("n/a"), true);
});

test("validators fail closed on duplicate JSON keys, prototype pollution, getters, unsafe integers, and malformed fixtures", async () => {
  const { rows } = await loadFixtures();

  // Duplicate JSON key
  assert.throws(
    () => parseJsonlStrict('{"id":"XAPP-01","id":"XAPP-02"}\n', "dup"),
    /duplicate/i,
  );

  // Prototype pollution key in arguments
  const protoBad = structuredClone(rows[0]);
  Object.defineProperty(protoBad.expected_steps[0].arguments, "__proto__", {
    value: "evil",
    enumerable: true,
    configurable: true,
  });
  assert.throws(() => validateCrossAppFixtures([protoBad]), /forbidden/i);

  // Getter on fixture property
  const getterBad = structuredClone(rows[0]);
  Object.defineProperty(getterBad, "notes", {
    get() {
      return "sneaky";
    },
    enumerable: true,
  });
  assert.throws(() => validateCrossAppFixtures([getterBad]), /enumerable data property/i);

  // Multiline / U+0085 control char in utterance
  const nelBad = structuredClone(rows[0]);
  nelBad.clean_utterance = "Line one\u0085Line two";
  nelBad.asr_transcript = "Line one\u0085Line two";
  assert.throws(() => validateCrossAppFixtures([nelBad]), /single-line/i);

  // Unresolved $stepK.field handoff reference
  const badRef = structuredClone(rows[0]);
  badRef.expected_steps[1].arguments.body = "$step1.nonexistent_output";
  assert.throws(() => validateCrossAppFixtures([badRef]), /unresolved handoff/i);

  // blocked_downstream_steps colliding with expected_steps
  const badBlocked = structuredClone(rows.find((r) => r.id === "XAPP-13"));
  badBlocked.blocked_downstream_steps.push({ app: "terminal", tool: "run_deploy" });
  assert.throws(() => validateCrossAppFixtures([badBlocked]), /collides with expected_steps/i);

  // Unsafe integer in prediction argument
  const oracle = buildSyntheticProfiles(rows).find((p) => p.name === "oracle_grounded_agent").predictions;
  const badPred = structuredClone(oracle);
  badPred[0].executed_steps[0].arguments.count = Number.MAX_SAFE_INTEGER + 2;
  assert.throws(() => validatePredictions(badPred, rows), /safe integer/i);

  // Missing prediction fails closed
  assert.throws(() => validatePredictions(oracle.slice(1), rows), /Missing prediction/i);

  // argumentsEqual sanity
  assert.equal(argumentsEqual({ a: 1, b: "x" }, { b: "x", a: 1 }), true);
  assert.equal(argumentsEqual({ a: 1 }, { a: "1" }), false);
});

test("parseCliArgs rejects unknown, duplicate, missing-value, and conflicting flags", () => {
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown CLI argument/);
  assert.throws(() => parseCliArgs(["-h", "--help"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--help", "--check-baseline"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--profile", "my_agent"]), /requires --predictions/);
  assert.throws(() => parseCliArgs(["--predictions"]), /Missing value/);
  assert.throws(() => parseCliArgs(["--format", "csv"]), /Invalid --format/);
  assert.deepEqual(parseCliArgs(["--predictions", "-", "--format", "json", "--profile", "test_run"]), {
    help: false,
    writeBaseline: false,
    checkBaseline: false,
    references: null,
    predictions: "-",
    format: "json",
    profile: "test_run",
  });
});

test("CLI --check-baseline and stdin --predictions - work end-to-end", async () => {
  const checkRes = spawnSync(process.execPath, [cliScriptPath, "--check-baseline"], { encoding: "utf8" });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /OK: cross-app voice-action baseline artifacts verified/);

  const { rows } = await loadFixtures();
  const oracle = buildSyntheticProfiles(rows).find((p) => p.name === "oracle_grounded_agent").predictions;
  const stdinPayload = `${oracle.map((p) => JSON.stringify(p)).join("\n")}\n`;

  const jsonRes = spawnSync(
    process.execPath,
    [cliScriptPath, "--predictions", "-", "--format", "json", "--profile", "oracle_stdin_test"],
    { input: stdinPayload, encoding: "utf8" },
  );
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.equal(parsed.profile, "oracle_stdin_test");
  assert.equal(parsed.metrics.e2e_success_rate, 100);
  assert.equal(parsed.metrics.asr_error_propagation_rate, 0);

  const mdRes = spawnSync(
    process.execPath,
    [cliScriptPath, "--predictions", "-", "--format", "markdown", "--profile", "oracle_md_test"],
    { input: stdinPayload, encoding: "utf8" },
  );
  assert.equal(mdRes.status, 0, mdRes.stderr);
  assert.match(mdRes.stdout, /# Cross-App Voice Action Evaluation — `oracle_md_test`/);
  assert.match(mdRes.stdout, /\*\*100\.0%\*\*/);
});
