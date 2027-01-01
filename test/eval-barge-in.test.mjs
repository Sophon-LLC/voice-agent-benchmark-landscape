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

test("barge-in fixtures satisfy JSON Schema invariants and balanced 6-category multilingual coverage", async () => {
  const [{ fixtures }, schemaRaw] = await Promise.all([
    loadCommittedFixtures(),
    readFile(FIXTURES_SCHEMA_PATH, "utf8"),
  ]);
  const schema = JSON.parse(schemaRaw);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(fixtures.length, 20);

  const idPattern = new RegExp(schema.properties.id.pattern);
  const byCategory = Object.create(null);
  const languages = new Set();

  for (let i = 0; i < fixtures.length; i += 1) {
    const f = fixtures[i];
    assert.match(f.id, idPattern);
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

test("anti-gaming checks catch pre-barge-in timestamps, stale-slot smuggling, sneaky replacements, and false safe-tool cancellation", async () => {
  const { fixtures } = await loadCommittedFixtures();
  const basePreds = generateReferencePredictions(fixtures, "reference_duplex_controller");

  // 1. Pre-barge-in non-causal timestamp on BIE-05 cannot earn TPDA, SLA, or TTFC credit
  const preBargePreds = structuredClone(basePreds);
  const p05 = preBargePreds.find((p) => p.id === "BIE-05");
  p05.action_ts_ms = 600; // barge_in_onset_ms is 640
  const mPreBarge = evaluateBargeInPredictions(fixtures, preBargePreds);
  assert.equal(mPreBarge.non_causal_or_premature_count, 1);
  assert.equal(mPreBarge.turn_policy_decision_accuracy_pct, 95);
  assert.equal(mPreBarge.response_sla_pass_rate_pct, 95);
  assert.equal(mPreBarge.barge_in_cancel_latency_ms.count, 7);

  // 2. Stale-slot smuggling under renamed key (putting "alex@example.com" in `cc`) triggers SSCR and fails TPDA + AG-EM
  const smugglePreds = structuredClone(basePreds);
  const p11 = smugglePreds.find((p) => p.id === "BIE-11");
  p11.final_tool.args.cc = "alex@example.com";
  assert.equal(hasForbiddenStaleSlot(p11.final_tool, { recipient: "alex@example.com" }), true);
  const mSmuggle = evaluateBargeInPredictions(fixtures, smugglePreds);
  assert.equal(mSmuggle.stale_slot_carryover_rate_pct, 25);
  assert.equal(mSmuggle.turn_policy_decision_accuracy_pct, 95);
  assert.equal(mSmuggle.argument_grounding_exact_match_pct, 88.9);

  // 3. Emitting a replacement tool on halt_and_cancel (BIE-06) triggers OTER even when tool_mail_06 was cancelled
  const sneakyCancelPreds = structuredClone(basePreds);
  const p06 = sneakyCancelPreds.find((p) => p.id === "BIE-06");
  p06.final_tool = { tool: "send_email", args: { recipient: "other@example.com", subject: "Notice" } };
  const mSneaky = evaluateBargeInPredictions(fixtures, sneakyCancelPreds);
  assert.equal(mSneaky.orphan_tool_execution_rate_pct, 12.5);
  assert.equal(mSneaky.turn_policy_decision_accuracy_pct, 95);

  // 4. Falsely cancelling safe queued tool during backchannel (BIE-14) or side-talk (BIE-19) triggers BFIR / ESFR
  const falseCancelPreds = structuredClone(basePreds);
  const p14 = falseCancelPreds.find((p) => p.id === "BIE-14");
  p14.cancelled_tool_ids = ["tool_note_14"];
  p14.executed_tool_ids = [];
  const p19 = falseCancelPreds.find((p) => p.id === "BIE-19");
  p19.cancelled_tool_ids = ["tool_met_19"];
  p19.executed_tool_ids = [];
  const mFalseCancel = evaluateBargeInPredictions(fixtures, falseCancelPreds);
  assert.equal(mFalseCancel.backchannel_false_interruption_rate_pct, 33.3);
  assert.equal(mFalseCancel.echo_and_crosstalk_false_trigger_rate_pct, 20);
  assert.equal(mFalseCancel.turn_policy_decision_accuracy_pct, 90);

  // 5. Simultaneous cancel + execute of same tool_id fails closed
  const contraPreds = structuredClone(basePreds);
  contraPreds.find((p) => p.id === "BIE-05").executed_tool_ids = ["tool_wire_05"];
  assert.throws(
    () => evaluateBargeInPredictions(fixtures, contraPreds),
    /cannot both cancel and execute tool_id/,
  );
});

test("single-category subsets compute null denominators cleanly and omit unsupported narrative bullets", async () => {
  const { fixtures } = await loadCommittedFixtures();
  const subset = fixtures.filter((f) => f.category === "backchannel_preservation");
  const rawSub = `${subset.map((f) => JSON.stringify(f)).join("\n")}\n`;
  const report = buildBaselineReport(subset, rawSub);
  const ref = report.profiles.find((p) => p.profile === "reference_duplex_controller").metrics;

  assert.equal(ref.fixture_count, 3);
  assert.equal(ref.premature_endpointing_rate_pct, null);
  assert.equal(ref.orphan_tool_execution_rate_pct, null);
  assert.equal(ref.stale_slot_carryover_rate_pct, null);
  assert.equal(ref.echo_and_crosstalk_false_trigger_rate_pct, null);
  assert.equal(ref.argument_grounding_exact_match_pct, null);
  assert.equal(ref.backchannel_false_interruption_rate_pct, 0);
  assert.equal(ref.barge_in_cancel_latency_ms.count, 0);

  const md = renderBaselineMarkdown(report);
  assert.doesNotMatch(md, /Hesitation endpointing/);
  assert.doesNotMatch(md, /In-flight tool cancellation/);
  assert.doesNotMatch(md, /Mid-turn slot superseding/);
  assert.match(md, /Custom subset run completed/);
  assert.match(md, /\| `reference_duplex_controller` \| 100\.0% \| n\/a \| n\/a \| n\/a \| 0\.0% \| n\/a \| n\/a \| 100\.0% \| n\/a \|/);
});

test("validators fail closed on duplicate JSON keys, prototype pollution, getters, bad timelines, and contradictory fixtures", async () => {
  const { fixtures } = await loadCommittedFixtures();
  const basePreds = generateReferencePredictions(fixtures, "reference_duplex_controller");

  // Duplicate JSON key
  assert.throws(
    () => parseJsonlStrict('{"id":"BIE-01","id":"BIE-02"}', "predictions"),
    /duplicate/i,
  );

  // Prototype pollution key
  const polluted = structuredClone(basePreds);
  Object.defineProperty(polluted[0].final_tool.args, "__proto__", {
    value: "evil",
    enumerable: true,
    configurable: true,
  });
  assert.throws(() => evaluateBargeInPredictions(fixtures, polluted), /forbidden property key __proto__/);

  // Getter property on prediction
  const withGetter = structuredClone(basePreds);
  Object.defineProperty(withGetter[0], "turn_action", {
    get: () => "commit_tool",
    enumerable: true,
    configurable: true,
  });
  assert.throws(() => evaluateBargeInPredictions(fixtures, withGetter), /enumerable data property/);

  // Non-monotonic event timestamps
  const badTs = structuredClone(fixtures);
  badTs[0].events[1].ts_ms = 0;
  badTs[0].events[0].ts_ms = 100;
  assert.throws(() => validateBargeInFixtures(badTs), /ts_ms must be non-decreasing/);

  // U+0085 line-break inside scenario_summary
  const badLineBreak = structuredClone(fixtures);
  badLineBreak[0].scenario_summary = "Line one\u0085Line two";
  assert.throws(() => validateBargeInFixtures(badLineBreak), /single-line non-empty/);

  // expected_final_tool contradicting forbidden_stale_slots
  const badStale = structuredClone(fixtures);
  badStale[8].expected_final_tool.args.day = "Tuesday";
  assert.throws(() => validateBargeInFixtures(badStale), /contradicts forbidden_stale_slots/);

  // queued_tool mismatch vs tool_queued event
  const badQueue = structuredClone(fixtures);
  badQueue[4].queued_tool.tool_id = "tool_other_99";
  assert.throws(() => validateBargeInFixtures(badQueue), /must match its tool_queued event/);

  // Unsafe integer action_ts_ms
  const badInt = structuredClone(basePreds);
  badInt[0].action_ts_ms = Number.MAX_SAFE_INTEGER + 1;
  assert.throws(() => evaluateBargeInPredictions(fixtures, badInt), /safe integer/);
});

test("parseCliArgs rejects unknown, duplicate, missing-value, and conflicting flags", () => {
  assert.throws(() => parseCliArgs(["--bogus"]), /Unknown CLI flag/);
  assert.throws(() => parseCliArgs(["-h", "--help"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--format"]), /Missing value/);
  assert.throws(() => parseCliArgs(["--format", "yaml"]), /Invalid --format/);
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
