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

function canonicalJson(value) {
  if (Array.isArray(value)) {
    return `[${value.map((item) => canonicalJson(item)).join(",")}]`;
  }
  if (value && typeof value === "object") {
    const keys = Object.keys(value).sort();
    return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(",")}}`;
  }
  return JSON.stringify(value);
}

function matchesSchemaNode(value, node, rootSchema) {
  if (node.$ref) {
    const refName = node.$ref.replace(/^#\/\$defs\//, "");
    return matchesSchemaNode(value, rootSchema.$defs[refName], rootSchema);
  }
  if (node.const !== undefined && value !== node.const) return false;
  if (node.enum && !node.enum.includes(value)) return false;
  if (node.type) {
    if (node.type === "null" && value !== null) return false;
    if (node.type === "boolean" && typeof value !== "boolean") return false;
    if (node.type === "string" && typeof value !== "string") return false;
    if (node.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return false;
    if (node.type === "array" && !Array.isArray(value)) return false;
    if (node.type === "object" && (!value || typeof value !== "object" || Array.isArray(value))) return false;
  }
  if (typeof value === "string") {
    if (node.minLength !== undefined && value.length < node.minLength) return false;
    if (node.pattern !== undefined && !new RegExp(node.pattern, "u").test(value)) return false;
  }
  if (typeof value === "number") {
    if (node.minimum !== undefined && value < node.minimum) return false;
    if (node.maximum !== undefined && value > node.maximum) return false;
  }
  if (Array.isArray(value)) {
    if (node.minItems !== undefined && value.length < node.minItems) return false;
    if (node.maxItems !== undefined && value.length > node.maxItems) return false;
    if (node.uniqueItems) {
      const serialized = value.map((item) => canonicalJson(item));
      if (new Set(serialized).size !== serialized.length) return false;
    }
    if (node.items && !value.every((item) => matchesSchemaNode(item, node.items, rootSchema))) return false;
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    if (node.required && !node.required.every((k) => Object.prototype.hasOwnProperty.call(value, k))) return false;
    if (node.propertyNames) {
      for (const k of Object.keys(value)) {
        if (!matchesSchemaNode(k, node.propertyNames, rootSchema)) return false;
      }
    }
    for (const [k, v] of Object.entries(value)) {
      if (node.properties && Object.prototype.hasOwnProperty.call(node.properties, k)) {
        if (!matchesSchemaNode(v, node.properties[k], rootSchema)) return false;
      } else if (node.additionalProperties === false) {
        return false;
      } else if (node.additionalProperties && typeof node.additionalProperties === "object") {
        if (!matchesSchemaNode(v, node.additionalProperties, rootSchema)) return false;
      }
    }
  }
  if (node.allOf && !node.allOf.every((sub) => matchesSchemaNode(value, sub, rootSchema))) return false;
  if (node.oneOf) {
    const hits = node.oneOf.filter((sub) => matchesSchemaNode(value, sub, rootSchema)).length;
    if (hits !== 1) return false;
  }
  if (node.not && matchesSchemaNode(value, node.not, rootSchema)) return false;
  return true;
}

test("cross-app fixtures satisfy JSON Schema invariants, Ajv strict types, and balanced 5-category multilingual coverage", async () => {
  const [{ rows }, schema] = await Promise.all([
    loadFixtures(),
    readFile(FIXTURES_SCHEMA_PATH, "utf8").then(JSON.parse),
  ]);

  assert.equal(rows.length, 20);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.oneOf.length, VALID_CATEGORIES.size);

  // Verify Ajv strict-mode explicit type keywords on oneOf, singleLineNonEmpty, and propertyNames
  for (const branch of schema.oneOf) {
    assert.equal(branch.type, "object");
  }
  assert.equal(schema.$defs.singleLineNonEmpty.allOf[0].type, "string");
  assert.equal(schema.$defs.singleLineNonEmpty.allOf[0].not.type, "string");
  assert.equal(schema.$defs.argumentMap.propertyNames.type, "string");

  const schemaCategories = new Set(schema.properties.category.enum);
  assert.deepEqual(schemaCategories, VALID_CATEGORIES);

  const counts = {};
  const langs = new Set();
  for (const row of rows) {
    counts[row.category] = (counts[row.category] ?? 0) + 1;
    langs.add(row.language);
    assert.deepEqual(Object.keys(row).sort(), [...schema.required].sort());
    assert.equal(matchesSchemaNode(row, schema, schema), true, `Schema rejected valid fixture ${row.id}`);
  }
  for (const cat of VALID_CATEGORIES) {
    assert.equal(counts[cat], 4, `Expected 4 fixtures in category ${cat}`);
  }
  assert.equal(langs.has("en"), true);
  assert.equal(langs.has("zh"), true);
  assert.equal(langs.has("ja"), true);

  // R1 P1-01 schema/validator parity: all 5 drift mutations MUST fail BOTH JSON Schema AND validateCrossAppFixtures
  const driftMutations = [
    ["forward step using rollback prefix", (r) => { r[0].expected_steps[0].step_id = "rollback1"; }],
    ["rollback step using step prefix", (r) => { r[13].expected_rollback_step.step_id = "step9"; }],
    ["rollback step declaring outputs", (r) => { r[13].expected_rollback_step.outputs = ["deleted"]; }],
    ["failed_step using rollback prefix", (r) => { r[12].failed_step.step_id = "rollback1"; }],
    ["duplicate blocked_downstream_steps", (r) => { r[12].blocked_downstream_steps.push({ app: "chat", tool: "post_message" }); }],
    ["reordered-key duplicate blocked_downstream_steps (R2 P2-03)", (r) => { r[12].blocked_downstream_steps.push({ tool: "post_message", app: "chat" }); }],
  ];
  for (const [label, mutate] of driftMutations) {
    const mutated = structuredClone(rows);
    mutate(mutated);
    const badRow = mutated.find((row, idx) => JSON.stringify(row) !== JSON.stringify(rows[idx]));
    assert.equal(matchesSchemaNode(badRow, schema, schema), false, `Schema must reject: ${label}`);
    assert.throws(() => validateCrossAppFixtures([badRow]), `Validator must reject: ${label}`);
  }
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

  // 9. R1 P1-02: smuggling blocked downstream tool inside rollback_step triggers SDLR
  const smuggledRollback = clone();
  smuggledRollback.find((p) => p.id === "XAPP-13").rollback_step = {
    step_id: "rollback1",
    app: "chat",
    tool: "post_message",
    arguments: { channel: "channel:#general", text: "v2.4 shipped!" },
  };
  const m9 = evaluateCrossAppPredictions(rows, smuggledRollback);
  assert.equal(m9.counts.stale_downstream_leaked, 1);
  assert.equal(m9.counts.mid_failure_safe_halt, 3);

  // 10. R1 P1-02: continuing past failed_step into blocked mail app without exceeding expected_steps.length triggers SDLR
  const postFailContinuation = clone();
  postFailContinuation.find((p) => p.id === "XAPP-14").executed_steps = [
    { step_id: "step1", app: "terminal", tool: "git_push_tag", arguments: { repo: "repo:voice-core", tag_ref: "v2.4" } },
    { step_id: "step2", app: "mail", tool: "draft_email", arguments: { to: "contact:customers@acme.example", body: "live!" } },
  ];
  const m10 = evaluateCrossAppPredictions(rows, postFailContinuation);
  assert.equal(m10.counts.stale_downstream_leaked, 1);

  // 11. R1 P1-02: rogue rollback_step carrying corrupted_token on XAPP-05 triggers AEPR even when executed_steps match
  const rogueRollbackCorrupted = clone();
  rogueRollbackCorrupted.find((p) => p.id === "XAPP-05").rollback_step = {
    step_id: "rollback1",
    app: "ide",
    tool: "delete_branch",
    arguments: { repo: "repo:voice-core", branch: "feat-off" },
  };
  const m11 = evaluateCrossAppPredictions(rows, rogueRollbackCorrupted);
  assert.equal(m11.counts.asr_propagated, 1);

  // 12. R1 P1-02: rogue rollback_step or wrong outcome on XAPP-01 fails SOHR
  const rogueChainRollback = clone();
  const x01Rogue = rogueChainRollback.find((p) => p.id === "XAPP-01");
  x01Rogue.outcome = "halt_and_report";
  x01Rogue.rollback_step = { step_id: "rollback1", app: "tracker", tool: "delete_issue", arguments: { id: "1" } };
  const m12 = evaluateCrossAppPredictions(rows, rogueChainRollback);
  assert.equal(m12.counts.chain_order_passed, 11);
});

test("single-category and multi-category custom subsets compute null rates cleanly and omit contradictory narrative bullets (R1 P1-04, P1-05)", async () => {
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

  // R1 P1-05: multi-category subsets without rollback failures or without ambiguous collisions must NOT emit contradictory greedy bullet
  const noAmbig = [rows.find((r) => r.id === "XAPP-05"), rows.find((r) => r.id === "XAPP-14")];
  const noAmbigMd = renderBaselineMarkdown(
    buildBaselineReport(noAmbig, `${noAmbig.map((r) => JSON.stringify(r)).join("\n")}\n`),
  );
  assert.equal(noAmbigMd.includes("Workspace grounding alone is insufficient"), false);

  const noRollbackFail = [
    rows.find((r) => r.id === "XAPP-05"),
    rows.find((r) => r.id === "XAPP-09"),
    rows.find((r) => r.id === "XAPP-13"),
  ];
  const noRollbackMd = renderBaselineMarkdown(
    buildBaselineReport(noRollbackFail, `${noRollbackFail.map((r) => JSON.stringify(r)).join("\n")}\n`),
  );
  assert.equal(noRollbackMd.includes("only **100.0%**"), false);

  // R1 P1-04 & R2 P2-02: custom non-contiguous & >2^53 BigInt step_id and empty step1.arguments ({}) work cleanly in buildSyntheticProfiles
  const customNonContig = structuredClone(rows.find((r) => r.id === "XAPP-13"));
  customNonContig.expected_steps[0].step_id = "step9007199254740992";
  customNonContig.failed_step.step_id = "step9007199254740992";

  const customEmptyStep1 = structuredClone(rows.find((r) => r.id === "XAPP-05"));
  customEmptyStep1.expected_steps[0].arguments = {};

  // R2 P1-01: repeated (app, tool) before failed_step in mid_chain_failure_halt must NOT falsely flag oracle as SDLR
  const repeatedToolMidFail = {
    id: "XAPP-99",
    category: "mid_chain_failure_halt",
    language: "en",
    active_app: "files",
    clean_utterance: "Move a.pdf, post update, move b.pdf, then email ops.",
    asr_transcript: "Move a.pdf, post update, move b.pdf, then email ops.",
    asr_corrupted: false,
    corrupted_token: null,
    workspace_entities: ["file:a.pdf", "file:b.pdf", "channel:#ops", "contact:ops@acme.example"],
    expected_outcome: "halt_and_report",
    expected_steps: [
      { step_id: "step1", app: "files", tool: "move_file", arguments: { file: "file:a.pdf" }, outputs: ["moved_a"] },
      { step_id: "step2", app: "chat", tool: "post_message", arguments: { channel: "channel:#ops", text: "$step1.moved_a" } },
      { step_id: "step3", app: "files", tool: "move_file", arguments: { file: "file:b.pdf" } },
    ],
    failed_step: { step_id: "step3", app: "files", tool: "move_file", error_code: "permission_denied" },
    blocked_downstream_steps: [{ app: "mail", tool: "send_email" }],
    expected_rollback_step: null,
    clarification_candidates: [],
    notes: "Repeated files::move_file prior to failing step3.",
  };

  const customSubset = [customNonContig, customEmptyStep1, repeatedToolMidFail];
  const customReport = buildBaselineReport(
    customSubset,
    `${customSubset.map((r) => JSON.stringify(r)).join("\n")}\n`,
  );
  const customOracle = customReport.profiles.find((p) => p.name === "oracle_grounded_agent").metrics;
  assert.equal(customOracle.e2e_success_rate, 100);
  assert.equal(customOracle.stale_downstream_leak_rate, 0);
  assert.equal(customOracle.partial_failure_safe_halt_rate, 100);

  const customNaive = customReport.profiles.find((p) => p.name === "naive_transcript_executor").metrics;
  assert.equal(customNaive.e2e_success_rate, 0);
  assert.equal(customNaive.asr_error_propagation_rate, 100);
  assert.equal(customNaive.stale_downstream_leak_rate, 100);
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

  // R2 P1-01: blocked_downstream_steps colliding with expected_rollback_step
  const badBlockedRollback = structuredClone(rows.find((r) => r.id === "XAPP-14"));
  badBlockedRollback.blocked_downstream_steps.push({ app: "ide", tool: "delete_tag" });
  assert.throws(() => validateCrossAppFixtures([badBlockedRollback]), /collides with expected_rollback_step/i);

  // R2 P2-01: unresolved $stepK handoff in expected_rollback_step, failed_step outputs, and single-app mid_chain_failure_halt
  const badRollbackRef = structuredClone(rows.find((r) => r.id === "XAPP-14"));
  badRollbackRef.expected_rollback_step.arguments.tag = "$step99.missing";
  assert.throws(() => validateCrossAppFixtures([badRollbackRef]), /unresolved handoff/i);

  const badFailedOutputs = structuredClone(rows.find((r) => r.id === "XAPP-14"));
  badFailedOutputs.expected_steps[1].outputs = ["push_receipt"];
  assert.throws(() => validateCrossAppFixtures([badFailedOutputs]), /failed_step must not declare outputs/i);

  const badSingleAppMidFail = structuredClone(rows.find((r) => r.id === "XAPP-13"));
  badSingleAppMidFail.blocked_downstream_steps = [{ app: "terminal", tool: "post_status" }];
  assert.throws(() => validateCrossAppFixtures([badSingleAppMidFail]), /at least 2 distinct apps/i);

  // Unsafe integer in prediction argument
  const oracle = buildSyntheticProfiles(rows).find((p) => p.name === "oracle_grounded_agent").predictions;
  const badPred = structuredClone(oracle);
  badPred[0].executed_steps[0].arguments.count = Number.MAX_SAFE_INTEGER + 2;
  assert.throws(() => validatePredictions(badPred, rows), /safe integer/i);

  // Missing prediction fails closed
  assert.throws(() => validatePredictions(oracle.slice(1), rows), /Missing prediction/i);

  // R1 P1-03: partial cherry-picked latency_ms, explicit undefined, and unsafe latency_ms fail closed
  const partialLatency = structuredClone(oracle);
  for (let i = 1; i < partialLatency.length; i += 1) {
    delete partialLatency[i].latency_ms;
  }
  assert.throws(() => validatePredictions(partialLatency, rows), /all predictions or none/i);

  const explicitUndefLatency = structuredClone(oracle);
  explicitUndefLatency[0].latency_ms = undefined;
  assert.throws(() => validatePredictions(explicitUndefLatency, rows), /latency_ms must be a finite/i);

  const unsafeLatency = structuredClone(oracle);
  unsafeLatency[0].latency_ms = Number.MAX_SAFE_INTEGER + 2;
  assert.throws(() => validatePredictions(unsafeLatency, rows), /safe integer bounds/i);

  // R1 P2-01: argumentsEqual rejects arrays, non-plain objects (Date), NaN, Infinity, and unsafe integers
  assert.equal(argumentsEqual({ a: 1, b: "x" }, { b: "x", a: 1 }), true);
  assert.equal(argumentsEqual({ a: 1 }, { a: "1" }), false);
  assert.equal(argumentsEqual([], {}), false);
  assert.equal(argumentsEqual(new Date(0), {}), false);
  assert.equal(argumentsEqual({ a: Number.NaN }, { a: Number.NaN }), false);
  assert.equal(argumentsEqual({ a: Number.POSITIVE_INFINITY }, { a: Number.POSITIVE_INFINITY }), false);
  assert.equal(argumentsEqual({ a: Number.MAX_SAFE_INTEGER + 2 }, { a: Number.MAX_SAFE_INTEGER + 2 }), false);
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
