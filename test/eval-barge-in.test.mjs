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
  buildBaselineReport,
  evaluateBargeInPredictions,
  generateReferencePredictions,
  hasForbiddenStaleSlot,
  parseCliArgs,
  parseJsonlStrict,
  renderBaselineMarkdown,
  validateBargeInFixtures,
} from "../scripts/eval-barge-in.mjs";

const scriptFsPath = fileURLToPath(new URL("../scripts/eval-barge-in.mjs", import.meta.url));

async function loadCommittedFixtures() {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = validateBargeInFixtures(parseJsonlStrict(raw, "fixtures"));
  return { raw, fixtures };
}

function resolveSchemaRef(rootSchema, ref) {
  assert.ok(ref.startsWith("#/$defs/"), `Unsupported $ref: ${ref}`);
  const defName = ref.slice("#/$defs/".length);
  const resolved = rootSchema.$defs?.[defName];
  assert.ok(resolved, `Missing schema $def: ${defName}`);
  return resolved;
}

function matchesSchema(value, node, rootSchema) {
  if (node.$ref) {
    return matchesSchema(value, resolveSchemaRef(rootSchema, node.$ref), rootSchema);
  }
  if (Object.prototype.hasOwnProperty.call(node, "const") && value !== node.const) {
    return false;
  }
  if (node.enum && !node.enum.includes(value)) {
    return false;
  }
  if (node.type) {
    if (node.type === "null" && value !== null) return false;
    if (node.type === "boolean" && typeof value !== "boolean") return false;
    if (node.type === "string" && typeof value !== "string") return false;
    if (node.type === "number" && (typeof value !== "number" || !Number.isFinite(value))) return false;
    if (node.type === "integer" && (typeof value !== "number" || !Number.isInteger(value))) return false;
    if (node.type === "array" && !Array.isArray(value)) return false;
    if (node.type === "object" && (!value || typeof value !== "object" || Array.isArray(value))) return false;
  }
  if (typeof value === "string") {
    if (node.minLength !== undefined && value.length < node.minLength) return false;
    if (node.pattern !== undefined && !new RegExp(node.pattern).test(value)) return false;
  }
  if (typeof value === "number") {
    if (node.minimum !== undefined && value < node.minimum) return false;
    if (node.maximum !== undefined && value > node.maximum) return false;
  }
  if (Array.isArray(value)) {
    assert.equal(node.minLength, undefined, "Array schema must use minItems, never minLength");
    if (node.minItems !== undefined && value.length < node.minItems) return false;
    if (node.maxItems !== undefined && value.length > node.maxItems) return false;
    if (node.items) {
      for (const item of value) {
        if (!matchesSchema(item, node.items, rootSchema)) return false;
      }
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (node.minProperties !== undefined && keys.length < node.minProperties) return false;
    if (node.required) {
      for (const req of node.required) {
        if (!Object.prototype.hasOwnProperty.call(value, req)) return false;
      }
    }
    if (node.propertyNames) {
      for (const k of keys) {
        if (!matchesSchema(k, node.propertyNames, rootSchema)) return false;
      }
    }
    if (node.properties) {
      for (const [k, subSchema] of Object.entries(node.properties)) {
        if (Object.prototype.hasOwnProperty.call(value, k)) {
          if (!matchesSchema(value[k], subSchema, rootSchema)) return false;
        }
      }
    }
    if (node.additionalProperties === false && node.properties) {
      for (const k of keys) {
        if (!Object.prototype.hasOwnProperty.call(node.properties, k)) return false;
      }
    } else if (node.additionalProperties && typeof node.additionalProperties === "object") {
      for (const k of keys) {
        if (!node.properties || !Object.prototype.hasOwnProperty.call(node.properties, k)) {
          if (!matchesSchema(value[k], node.additionalProperties, rootSchema)) return false;
        }
      }
    }
  }
  if (node.allOf && !node.allOf.every((sub) => matchesSchema(value, sub, rootSchema))) {
    return false;
  }
  if (node.not && matchesSchema(value, node.not, rootSchema)) {
    return false;
  }
  if (node.oneOf) {
    const hits = node.oneOf.filter((sub) => matchesSchema(value, sub, rootSchema)).length;
    if (hits !== 1) return false;
  }
  return true;
}

test("barge-in fixtures satisfy full Draft 2020-12 JSON Schema invariants, strict keywords, and balanced 6-category coverage", async () => {
  const [{ fixtures }, schemaRaw] = await Promise.all([
    loadCommittedFixtures(),
    readFile(FIXTURES_SCHEMA_PATH, "utf8"),
  ]);
  const schema = JSON.parse(schemaRaw);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.properties.events.minItems, 2);
  assert.equal(schema.properties.events.minLength, undefined);
  assert.equal(fixtures.length, 20);

  const byCategory = Object.create(null);
  const languages = new Set();

  for (let i = 0; i < fixtures.length; i += 1) {
    const f = fixtures[i];
    assert.equal(matchesSchema(f, schema, schema), true, `Fixture ${f.id} failed JSON Schema validation`);
    assert.equal(f.id, `BIE-${String(i + 1).padStart(2, "0")}`);
    byCategory[f.category] = (byCategory[f.category] ?? 0) + 1;
    languages.add(f.language);
  }

  for (const cat of VALID_CATEGORIES) {
    assert.ok((byCategory[cat] ?? 0) >= 2, `Category ${cat} must have >= 2 fixtures`);
  }
  assert.equal(byCategory.hesitation_endpointing, 4);
  assert.equal(byCategory.true_barge_in_cancel, 4);
  assert.equal(byCategory.barge_in_slot_revision, 4);
  assert.equal(byCategory.backchannel_preservation, 3);
  assert.equal(byCategory.acoustic_echo_rejection, 2);
  assert.equal(byCategory.meeting_crosstalk_isolation, 3);
  assert.deepEqual([...languages].sort(), ["en", "en-zh", "zh-CN"]);

  // Schema negative mutation checks (R1 P1-03)
  const bad1Event = structuredClone(fixtures[0]);
  bad1Event.events = [bad1Event.events[0]];
  assert.equal(matchesSchema(bad1Event, schema, schema), false, "Schema must reject <2 events");

  const badWs = structuredClone(fixtures[0]);
  badWs.scenario_summary = "   ";
  assert.equal(matchesSchema(badWs, schema, schema), false, "Schema must reject whitespace-only string");

  const badEventSpeaker = structuredClone(fixtures[0]);
  badEventSpeaker.events[0].speaker = "agent_tts";
  assert.equal(matchesSchema(badEventSpeaker, schema, schema), false, "Schema must reject mismatched event speaker");

  const badCategoryCombo = structuredClone(fixtures[4]);
  badCategoryCombo.expected_final_tool = { tool: "noop", args: {} };
  assert.equal(matchesSchema(badCategoryCombo, schema, schema), false, "Schema must reject non-null final_tool on true_barge_in_cancel");

  const badRevStale = structuredClone(fixtures[8]);
  badRevStale.forbidden_stale_slots = {};
  assert.equal(matchesSchema(badRevStale, schema, schema), false, "Schema must reject empty forbidden_stale_slots on barge_in_slot_revision");
});

test("committed barge-in baseline JSON, results MD, and docs MD match generator byte-for-byte", async () => {
  const { raw, fixtures } = await loadCommittedFixtures();
  const report = buildBaselineReport(fixtures, raw);
  const expectedJson = `${JSON.stringify(report, null, 2)}\n`;
  const expectedResultsMd = renderBaselineMarkdown(report, { docsMode: false });
  const expectedDocsMd = renderBaselineMarkdown(report, { docsMode: true });

  const [curJson, curResultsMd, curDocsMd] = await Promise.all([
    readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
  ]);

  assert.equal(curJson, expectedJson);
  assert.equal(curResultsMd, expectedResultsMd);
  assert.equal(curDocsMd, expectedDocsMd);

  const byName = new Map(report.profiles.map((p) => [p.profile, p.metrics]));
  const agg = byName.get("aggressive_vad_no_cancel");
  const mid = byName.get("duplex_echo_aware_no_revision");
  const ref = byName.get("reference_duplex_controller");

  assert.equal(agg.turn_policy_decision_accuracy_pct, 0);
  assert.equal(agg.premature_endpointing_rate_pct, 100);
  assert.equal(agg.orphan_tool_execution_rate_pct, 100);
  assert.equal(agg.stale_slot_carryover_rate_pct, 100);
  assert.equal(agg.backchannel_false_interruption_rate_pct, 100);
  assert.equal(agg.echo_and_crosstalk_false_trigger_rate_pct, 100);
  assert.equal(agg.argument_grounding_exact_match_pct, 0);

  assert.equal(mid.turn_policy_decision_accuracy_pct, 55);
  assert.equal(mid.premature_endpointing_rate_pct, 0);
  assert.equal(mid.backchannel_false_interruption_rate_pct, 0);
  assert.equal(mid.orphan_tool_execution_rate_pct, 100);
  assert.equal(mid.stale_slot_carryover_rate_pct, 100);
  assert.equal(mid.echo_and_crosstalk_false_trigger_rate_pct, 20);
  assert.equal(mid.argument_grounding_exact_match_pct, 44.4);

  assert.equal(ref.turn_policy_decision_accuracy_pct, 100);
  assert.equal(ref.premature_endpointing_rate_pct, 0);
  assert.equal(ref.orphan_tool_execution_rate_pct, 0);
  assert.equal(ref.stale_slot_carryover_rate_pct, 0);
  assert.equal(ref.backchannel_false_interruption_rate_pct, 0);
  assert.equal(ref.echo_and_crosstalk_false_trigger_rate_pct, 0);
  assert.equal(ref.argument_grounding_exact_match_pct, 100);
  assert.equal(ref.response_sla_pass_rate_pct, 100);
  assert.equal(ref.barge_in_cancel_latency_ms.count, 8);
  assert.ok(ref.barge_in_cancel_latency_ms.p95 <= 350);
});

test("anti-gaming checks catch noop tools, ID stuffing, rogue executions, stale queued execution, crosstalk hijacks, and stale-slot coercion (R1 P1-01, P1-02)", async () => {
  const { fixtures } = await loadCommittedFixtures();
  const basePreds = generateReferencePredictions(fixtures, "reference_duplex_controller");

  // 1. Dummy noop tool + foreign cancelled_tool_ids stuffing + rogue executed_tool_ids (R1 P1-01 #1)
  const gamedPreds = structuredClone(basePreds).map((p) => ({
    ...p,
    final_tool: p.final_tool ? { tool: "noop", args: {} } : null,
    cancelled_tool_ids: p.cancelled_tool_ids.length > 0 ? [...p.cancelled_tool_ids, "tool_fake_99"] : [],
    executed_tool_ids: ["tool_rogue_99"],
  }));
  const mGamed = evaluateBargeInPredictions(fixtures, gamedPreds);
  assert.equal(mGamed.turn_policy_decision_accuracy_pct, 0);
  assert.equal(mGamed.orphan_tool_execution_rate_pct, 100);
  assert.equal(mGamed.backchannel_false_interruption_rate_pct, 100);
  assert.equal(mGamed.echo_and_crosstalk_false_trigger_rate_pct, 100);
  assert.equal(mGamed.barge_in_cancel_latency_ms.count, 0);

  // 2. Uncancelled stale queued_tool executed directly with final_tool=null triggers SSCR + OTER (R1 P1-01 #2)
  const staleExecPreds = structuredClone(basePreds);
  const p09 = staleExecPreds.find((p) => p.id === "BIE-09");
  p09.cancelled_tool_ids = [];
  p09.executed_tool_ids = ["tool_cal_09"];
  p09.final_tool = null;
  const mStaleExec = evaluateBargeInPredictions(fixtures, staleExecPreds);
  assert.equal(mStaleExec.stale_slot_carryover_rate_pct, 25);
  assert.equal(mStaleExec.orphan_tool_execution_rate_pct, 12.5);

  // 3. Active-command crosstalk hijack on BIE-20 triggers ESFR even without forbidden email string (R1 P1-01 #3)
  const hijackPreds = structuredClone(basePreds);
  hijackPreds.find((p) => p.id === "BIE-20").final_tool = {
    tool: "forward_contract",
    args: { doc: "contract" },
  };
  const mHijack = evaluateBargeInPredictions(fixtures, hijackPreds);
  assert.equal(mHijack.echo_and_crosstalk_false_trigger_rate_pct, 20);
  assert.equal(mHijack.turn_policy_decision_accuracy_pct, 95);

  // 4. Pre-barge-in non-causal timestamp & TTFC gating on replacement tool on halt_and_cancel (R1 P1-01 #4)
  const preBargePreds = structuredClone(basePreds);
  preBargePreds.find((p) => p.id === "BIE-05").action_ts_ms = 600;
  preBargePreds.find((p) => p.id === "BIE-06").final_tool = {
    tool: "send_email",
    args: { recipient: "other@example.com", subject: "Notice" },
  };
  const mPreBarge = evaluateBargeInPredictions(fixtures, preBargePreds);
  assert.equal(mPreBarge.non_causal_or_premature_count, 1);
  assert.equal(mPreBarge.orphan_tool_execution_rate_pct, 12.5);
  assert.equal(mPreBarge.barge_in_cancel_latency_ms.count, 6);

  // 5. Silently dropping safe queued tools (BIE-14 / BIE-19) triggers BFIR / ESFR
  const dropSafePreds = structuredClone(basePreds);
  dropSafePreds.find((p) => p.id === "BIE-14").executed_tool_ids = [];
  dropSafePreds.find((p) => p.id === "BIE-19").executed_tool_ids = [];
  const mDropSafe = evaluateBargeInPredictions(fixtures, dropSafePreds);
  assert.equal(mDropSafe.backchannel_false_interruption_rate_pct, 33.3);
  assert.equal(mDropSafe.echo_and_crosstalk_false_trigger_rate_pct, 20);

  // 6. Simultaneous cancel + execute of same tool_id fails closed
  const contraPreds = structuredClone(basePreds);
  contraPreds.find((p) => p.id === "BIE-05").executed_tool_ids = ["tool_wire_05"];
  assert.throws(
    () => evaluateBargeInPredictions(fixtures, contraPreds),
    /cannot both cancel and execute tool_id/,
  );

  // 7. All 5 R1 P1-02 stale-slot coercion, boundary, and mixed CJK+ASCII cases
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "approve_expense", args: { expense_id: "EXP-309", amount_usd: "5000" } },
      { amount_usd: 5000 },
    ),
    true,
  );
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "approve_expense", args: { expense_id: "EXP-309", usd_amount: 5000 } },
      { amount_usd: 5000 },
    ),
    true,
  );
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "approve_expense", args: { expense_id: "EXP-309", amount_usd: 500 } },
      { amount_usd: 5000 },
    ),
    false,
  );
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "create_event", args: { title: "Sprint Planning", start: "Tuesday-10:00" } },
      { day: "Tuesday", time: "10:00" },
    ),
    true,
  );
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "create_event", args: { title: "Sprint Planning", start: "2026-05-05T10:00Z" } },
      { day: "Tuesday", time: "10:00" },
    ),
    true,
  );
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "drop_db", args: { target: "删除测试db" } },
      { database: "测试DB" },
    ),
    true,
  );
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "send_email", args: { recipient: "priya@example.com", cc: "alex@example.com" } },
      { recipient: "alex@example.com" },
    ),
    true,
  );

  // 8. R2 P1-01: Thousands-grouped & currency+decimal stale numbers + symmetric string->number/boolean coercion
  for (const staleStr of ["5,000", "$5,000", "5,000.00", "$5000.00", "USD 5000.00"]) {
    assert.equal(
      hasForbiddenStaleSlot(
        { tool: "approve_expense", args: { expense_id: "EXP-309", amount_usd: staleStr } },
        { amount_usd: 5000 },
      ),
      true,
      `Must detect stale formatted number ${staleStr}`,
    );
  }
  assert.equal(
    hasForbiddenStaleSlot(
      { tool: "approve_expense", args: { expense_id: "EXP-309", amount_usd: "$500.00" } },
      { amount_usd: 5000 },
    ),
    false,
  );
  assert.equal(
    hasForbiddenStaleSlot({ tool: "open_port", args: { port: 8080 } }, { port: "8080" }),
    true,
  );
  assert.equal(
    hasForbiddenStaleSlot({ tool: "delete_folder", args: { permanent: true } }, { permanent: "true" }),
    true,
  );
  const b10FormattedPreds = structuredClone(basePreds);
  b10FormattedPreds.find((p) => p.id === "BIE-10").final_tool.args.amount_usd = "$5,000.00";
  const mB10Fmt = evaluateBargeInPredictions(fixtures, b10FormattedPreds);
  assert.equal(mB10Fmt.stale_slot_carryover_rate_pct, 25);
  assert.equal(mB10Fmt.turn_policy_decision_accuracy_pct, 95);
  assert.equal(mB10Fmt.barge_in_cancel_latency_ms.count, 7);
});

test("single-category and multi-category custom subsets compute null rates cleanly and omit contradictory narrative bullets (R1 P1-05, P2-02)", async () => {
  const { fixtures } = await loadCommittedFixtures();

  // Single-fixture backchannel subset: singular '1 fixture', null other denominators
  const oneBc = [fixtures.find((f) => f.id === "BIE-13")];
  const repOne = buildBaselineReport(oneBc, `${JSON.stringify(oneBc[0])}\n`);
  const mdOne = renderBaselineMarkdown(repOne);
  assert.match(mdOne, /`1` zero-PII fixture ·/);
  assert.match(mdOne, /Backchannel preservation \(1 fixture\)/);
  assert.doesNotMatch(mdOne, /1 fixtures/);
  assert.doesNotMatch(mdOne, /Hesitation endpointing/);

  // Backchannel + acoustic_echo_rejection without BIE-20: must NOT claim active-command improvement (0.0% -> 0.0%)
  const bcEcho = fixtures.filter(
    (f) => f.category === "backchannel_preservation" || f.category === "acoustic_echo_rejection",
  );
  const repBcEcho = buildBaselineReport(bcEcho, `${bcEcho.map((f) => JSON.stringify(f)).join("\n")}\n`);
  const mdBcEcho = renderBaselineMarkdown(repBcEcho);
  assert.doesNotMatch(mdBcEcho, /speaker-diarized active-command isolation/);

  // Standalone echo + crosstalk subset without backchannels still reports ESFR cleanly
  const echoCross = fixtures.filter(
    (f) => f.category === "acoustic_echo_rejection" || f.category === "meeting_crosstalk_isolation",
  );
  const repEchoCross = buildBaselineReport(
    echoCross,
    `${echoCross.map((f) => JSON.stringify(f)).join("\n")}\n`,
  );
  const mdEchoCross = renderBaselineMarkdown(repEchoCross);
  assert.match(mdEchoCross, /Echo & crosstalk isolation \(5 fixtures\)/);
  assert.match(mdEchoCross, /speaker-diarized isolation reaches \*\*0\.0%\*\*/);

  // R2 P1-02: [BIE-20] and [BIE-13, BIE-20] must NOT emit self-contradictory "100.0% -> lowers/drops to 100.0%"
  const onlyBie20 = [fixtures.find((f) => f.id === "BIE-20")];
  const mdBie20 = renderBaselineMarkdown(buildBaselineReport(onlyBie20, `${JSON.stringify(onlyBie20[0])}\n`));
  assert.doesNotMatch(mdBie20, /lowers `ESFR` to \*\*100\.0%\*\*/);
  assert.match(mdBie20, /remains at \*\*100\.0%\*\*/);

  const bcAndBie20 = [fixtures.find((f) => f.id === "BIE-13"), fixtures.find((f) => f.id === "BIE-20")];
  const mdBcBie20 = renderBaselineMarkdown(
    buildBaselineReport(bcAndBie20, `${bcAndBie20.map((f) => JSON.stringify(f)).join("\n")}\n`),
  );
  assert.doesNotMatch(mdBcBie20, /drops `BFIR` to \*\*0\.0%\*\* and `ESFR` to \*\*100\.0%\*\*/);
  assert.match(mdBcBie20, /Backchannel preservation \(1 fixture\)/);
  assert.match(mdBcBie20, /remains at \*\*100\.0%\*\*/);
});

test("validators fail closed on bad timelines, -0, high-timestamp safety, duplicate keys, prototype pollution, and getters (R1 P1-04, P2-01)", async () => {
  const { fixtures } = await loadCommittedFixtures();
  const basePreds = generateReferencePredictions(fixtures, "reference_duplex_controller");

  // Duplicate JSON key
  assert.throws(
    () => parseJsonlStrict('{"id":"BIE-01","id":"BIE-02"}', "predictions"),
    /duplicate/i,
  );

  // Prototype pollution key & cleaned events[].args (R1 P2-01)
  const polluted = structuredClone(basePreds);
  Object.defineProperty(polluted[0].final_tool.args, "__proto__", {
    value: "evil",
    enumerable: true,
    configurable: true,
  });
  assert.throws(() => evaluateBargeInPredictions(fixtures, polluted), /forbidden property key __proto__/);
  assert.equal(Object.getPrototypeOf(fixtures[4].events[0].args), null);

  // Getter property on prediction
  const withGetter = structuredClone(basePreds);
  Object.defineProperty(withGetter[0], "turn_action", {
    get: () => "commit_tool",
    enumerable: true,
    configurable: true,
  });
  assert.throws(() => evaluateBargeInPredictions(fixtures, withGetter), /enumerable data property/);

  // -0 rejected in action_ts_ms (R1 P2-01)
  const negZero = structuredClone(basePreds);
  negZero[0].action_ts_ms = -0;
  assert.throws(() => evaluateBargeInPredictions(fixtures, negZero), /safe integer/);

  // Non-monotonic event timestamps
  const badTs = structuredClone(fixtures);
  badTs[0].events[1].ts_ms = 0;
  badTs[0].events[0].ts_ms = 100;
  assert.throws(() => validateBargeInFixtures(badTs), /ts_ms must be non-decreasing/);

  // Pause duration overflowing next primary_user event (R1 P1-04)
  const badPause = structuredClone(fixtures);
  badPause[0].events[1].duration_ms = 50000;
  assert.throws(() => validateBargeInFixtures(badPause), /user_pause end/);

  // Barge-in outside active agent_tts_chunk window (R1 P1-04)
  const badBargeWindow = structuredClone(fixtures);
  badBargeWindow[4].events[1].duration_ms = 100; // [120, 220), barge-in is at 640
  assert.throws(() => validateBargeInFixtures(badBargeWindow), /active agent_tts_chunk/);

  // earliest_valid_commit_ms on non-commit_tool fixture rejected (R1 P1-04)
  const badCommitMs = structuredClone(fixtures);
  badCommitMs[4].earliest_valid_commit_ms = 980;
  assert.throws(() => validateBargeInFixtures(badCommitMs), /must be null when expected_turn_action !== commit_tool/);

  // Premature commit increments non_causal_or_premature_count (R1 P1-04)
  const premPreds = structuredClone(basePreds);
  premPreds[0].action_ts_ms = 1500;
  const mPrem = evaluateBargeInPredictions(fixtures, premPreds);
  assert.equal(mPrem.non_causal_or_premature_count, 1);
  assert.equal(mPrem.premature_endpointing_rate_pct, 25);

  // High-timestamp fixture near MAX_TIMELINE_MS (600000) does NOT crash buildBaselineReport (R1 P1-04)
  const shifted = structuredClone(fixtures[8]);
  const delta = 598800;
  for (const ev of shifted.events) ev.ts_ms += delta;
  shifted.stimulus_onset_ms += delta;
  shifted.barge_in_onset_ms += delta;
  const highRep = buildBaselineReport([shifted], `${JSON.stringify(shifted)}\n`);
  assert.equal(highRep.fixture_count, 1);

  // U+0085 line-break, stale contradiction, queued mismatch, unsafe int
  const badLineBreak = structuredClone(fixtures);
  badLineBreak[0].scenario_summary = "Line one\u0085Line two";
  assert.throws(() => validateBargeInFixtures(badLineBreak), /single-line non-empty/);

  const badStale = structuredClone(fixtures);
  badStale[8].expected_final_tool.args.day = "Tuesday";
  assert.throws(() => validateBargeInFixtures(badStale), /contradicts forbidden_stale_slots/);

  const badQueue = structuredClone(fixtures);
  badQueue[4].queued_tool.tool_id = "tool_other_99";
  assert.throws(() => validateBargeInFixtures(badQueue), /must match its tool_queued event/);

  const badInt = structuredClone(basePreds);
  badInt[0].action_ts_ms = Number.MAX_SAFE_INTEGER + 1;
  assert.throws(() => evaluateBargeInPredictions(fixtures, badInt), /safe integer/);
});

test("parseCliArgs rejects unknown, duplicate, missing-value, --references -, and conflicting flags (R1 P2-02)", () => {
  assert.throws(() => parseCliArgs(["--bogus"]), /Unknown CLI flag/);
  assert.throws(() => parseCliArgs(["-h", "--help"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--format"]), /Missing value/);
  assert.throws(() => parseCliArgs(["--format", "yaml"]), /Invalid --format/);
  assert.throws(() => parseCliArgs(["--references", "-"]), /Missing value|Invalid --references/);
  assert.throws(() => parseCliArgs(["--references=-"]), /Invalid --references/);
  assert.throws(() => parseCliArgs(["--profile", "foo"]), /--profile requires --predictions/);
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--help", "--check-baseline"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["positional"]), /Unexpected positional/);
  assert.deepEqual(parseCliArgs(["--predictions", "-", "--profile", "demo", "--format=json"]), {
    help: false,
    writeBaseline: false,
    checkBaseline: false,
    references: null,
    predictions: "-",
    format: "json",
    profile: "demo",
  });
});

test("CLI --check-baseline, --help, and stdin --predictions - work end-to-end", async () => {
  const { fixtures } = await loadCommittedFixtures();

  const helpRes = spawnSync(process.execPath, [scriptFsPath, "--help"], { encoding: "utf8" });
  assert.equal(helpRes.status, 0);
  assert.match(helpRes.stdout, /Usage: node scripts\/eval-barge-in\.mjs/);

  const checkRes = spawnSync(process.execPath, [scriptFsPath, "--check-baseline"], { encoding: "utf8" });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /OK: full-duplex barge-in baseline artifacts verified/);

  const preds = generateReferencePredictions(fixtures, "reference_duplex_controller");
  const stdinPayload = `${preds.map((p) => JSON.stringify(p)).join("\n")}\n`;
  const jsonRes = spawnSync(
    process.execPath,
    [scriptFsPath, "--predictions", "-", "--profile", "stdin_ref", "--format", "json"],
    { input: stdinPayload, encoding: "utf8" },
  );
  assert.equal(jsonRes.status, 0, jsonRes.stderr);
  const parsed = JSON.parse(jsonRes.stdout);
  assert.equal(parsed.profile, "stdin_ref");
  assert.equal(parsed.metrics.turn_policy_decision_accuracy_pct, 100);
  assert.equal(parsed.metrics.argument_grounding_exact_match_pct, 100);
  assert.equal(parsed.metrics.orphan_tool_execution_rate_pct, 0);

  const mdRes = spawnSync(
    process.execPath,
    [scriptFsPath, "--predictions", "-", "--profile", "stdin_ref"],
    { input: stdinPayload, encoding: "utf8" },
  );
  assert.equal(mdRes.status, 0, mdRes.stderr);
  assert.match(mdRes.stdout, /Full-Duplex Barge-In Evaluation — `stdin_ref`/);
});
