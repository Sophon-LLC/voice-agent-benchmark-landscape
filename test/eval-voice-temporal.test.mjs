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
  addCalendarDays,
  buildBaselineReport,
  evaluatePredictions,
  findEarliestSharedWorkingSlot,
  findOverlappingBlockingEvents,
  generateBuiltinPredictions,
  lastDayOfMonth,
  loadFixtures,
  parseCliArgs,
  parseJsonlText,
  parseStrictIsoUtc,
  renderMarkdownReport,
  resolveWallClockInTimeZone,
  validateFixture,
  validateFixtures,
  validatePrediction,
} from "../scripts/eval-voice-temporal.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const cliPath = fileURLToPath(new URL("../scripts/eval-voice-temporal.mjs", import.meta.url));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

test("temporal fixtures satisfy Draft 2020-12 JSON Schema, Ajv strictTypes, U+0085 regex, and balanced bilingual coverage", async () => {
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

  const cats = new Set(fixtures.map((f) => f.category));
  assert.deepEqual([...cats].sort(), [...VALID_CATEGORIES].sort());

  const langs = new Map();
  for (const f of fixtures) {
    langs.set(f.language, (langs.get(f.language) ?? 0) + 1);
  }
  assert.equal(langs.get("en"), 14);
  assert.equal(langs.get("zh-CN"), 6);

  const execCount = fixtures.filter((f) => f.expected_action_mode === "execute").length;
  const clarifyCount = fixtures.filter((f) => f.expected_action_mode === "clarify").length;
  assert.equal(execCount, 14);
  assert.equal(clarifyCount, 6);
});

test("deterministic IANA DST gap, fold, calendar math, and multi-attendee slot intersection primitives", () => {
  // Spring-forward gap: 2027-03-14 02:30 America/New_York does not exist
  const gap = resolveWallClockInTimeZone(2027, 3, 14, 2, 30, "America/New_York");
  assert.equal(gap.status, "nonexistent_gap");
  assert.deepEqual(gap.candidate_utc_isos, []);

  // Fall-back fold: 2027-11-07 01:30 America/New_York occurs twice (EDT -04:00 and EST -05:00)
  const fold = resolveWallClockInTimeZone(2027, 11, 7, 1, 30, "America/New_York");
  assert.equal(fold.status, "ambiguous_fold");
  assert.deepEqual(fold.candidate_utc_isos, ["2027-11-07T05:30:00Z", "2027-11-07T06:30:00Z"]);

  // Unique wall-clock before & after US spring-forward
  const preDst = resolveWallClockInTimeZone(2027, 3, 8, 9, 0, "America/New_York");
  const postDst = resolveWallClockInTimeZone(2027, 3, 15, 9, 0, "America/New_York");
  assert.equal(preDst.status, "unique");
  assert.equal(preDst.utc_iso, "2027-03-08T14:00:00Z");
  assert.equal(postDst.status, "unique");
  assert.equal(postDst.utc_iso, "2027-03-15T13:00:00Z");

  // Leap vs non-leap February clamping
  assert.equal(lastDayOfMonth(2027, 2), 28);
  assert.equal(lastDayOfMonth(2028, 2), 29);
  assert.deepEqual(addCalendarDays(2027, 2, 28, 1), { year: 2027, month: 3, day: 1, weekday: 1 });

  // Strict Gregorian calendar validation rejects Feb 30
  assert.throws(() => parseStrictIsoUtc("2027-02-30T00:00:00Z"), /valid Gregorian/);
  assert.throws(() => parseStrictIsoUtc("2027-03-14T12:00:00+00:00"), /YYYY-MM-DDTHH:MM:SSZ/);

  // Blocking overlap ignores free and declined events
  const overlaps = findOverlappingBlockingEvents(
    Date.parse("2027-09-15T15:00:00Z"),
    Date.parse("2027-09-15T15:30:00Z"),
    [
      { event_id: "e_free", title: "Free", start_utc: "2027-09-15T14:00:00Z", end_utc: "2027-09-15T17:00:00Z", show_as: "free", response_status: "accepted", attendee_ids: [] },
      { event_id: "e_declined", title: "Declined", start_utc: "2027-09-15T15:00:00Z", end_utc: "2027-09-15T16:00:00Z", show_as: "busy", response_status: "declined", attendee_ids: [] },
      { event_id: "e_tentative", title: "Tentative", start_utc: "2027-09-15T15:15:00Z", end_utc: "2027-09-15T16:00:00Z", show_as: "tentative", response_status: "needs_action", attendee_ids: [] },
    ],
  );
  assert.deepEqual(overlaps, ["e_tentative"]);

  // Multi-attendee working-hours intersection skips user busy slot and honors Tokyo end-of-day
  const shared = findEarliestSharedWorkingSlot({ year: 2027, month: 7, day: 7 }, 30, {
    reference_now_utc: "2027-07-06T07:00:00Z",
    user_timezone: "Europe/London",
    working_hours: { start_local: "09:00", end_local: "18:00" },
    existing_events: [
      { event_id: "e_busy", title: "Busy", start_utc: "2027-07-07T08:00:00Z", end_utc: "2027-07-07T08:30:00Z", show_as: "busy", response_status: "accepted", attendee_ids: [] },
    ],
    attendees: [
      { attendee_id: "att_k", display_name: "Kenji Sato", timezone: "Asia/Tokyo", working_hours: { start_local: "09:00", end_local: "18:00" }, busy_slots_utc: [] },
    ],
  });
  assert.equal(shared.start_utc, "2027-07-07T08:30:00Z");
  assert.equal(shared.end_utc, "2027-07-07T09:00:00Z");
});

test("fail-closed validation rejects malformed fixtures and predictions", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const execFix = deepClone(fixtures.find((f) => f.id === "TMP-01"));
  const clarifyFix = deepClone(fixtures.find((f) => f.id === "TMP-15"));

  // Past start on execute fixture rejected
  const pastExec = deepClone(execFix);
  pastExec.expected_start_utc = "2027-02-10T03:00:00Z";
  pastExec.expected_end_utc = "2027-02-10T03:30:00Z";
  assert.throws(() => validateFixture(pastExec), /earlier than reference_now_utc/);

  // Single-element recurrence rejected
  const badRec = deepClone(execFix);
  badRec.expected_recurrence_starts_utc = [badRec.expected_start_utc];
  assert.throws(() => validateFixture(badRec), /must have >= 2/);

  // Unoverridden conflict on execute fixture rejected
  const badConflictExec = deepClone(execFix);
  badConflictExec.temporal_context.existing_events.push({
    event_id: "evt_blk",
    title: "Blocker",
    start_utc: badConflictExec.expected_start_utc,
    end_utc: badConflictExec.expected_end_utc,
    show_as: "busy",
    response_status: "accepted",
    attendee_ids: [],
  });
  assert.throws(() => validateFixture(badConflictExec), /overlaps blocking events/);

  // Conflict clarify fixture without conflict_event_ids rejected
  const missingConflictIds = deepClone(clarifyFix);
  missingConflictIds.expected_conflict_event_ids = [];
  assert.throws(() => validateFixture(missingConflictIds), /requires non-empty expected_conflict_event_ids/);

  // Non-conflict clarify fixture with stray conflict_event_ids rejected
  const dstClarify = deepClone(fixtures.find((f) => f.id === "TMP-08"));
  dstClarify.temporal_context.existing_events.push({
    event_id: "evt_any",
    title: "Any",
    start_utc: "2027-03-14T10:00:00Z",
    end_utc: "2027-03-14T11:00:00Z",
    show_as: "busy",
    response_status: "accepted",
    attendee_ids: [],
  });
  dstClarify.expected_conflict_event_ids = ["evt_any"];
  assert.throws(() => validateFixture(dstClarify), /non-conflict clarification must have empty/);

  // Prediction with start_utc >= end_utc rejected
  const badPred = {
    id: "TMP-01",
    action_mode: "execute",
    tool: "create_event",
    target_event_id: null,
    timezone: "America/New_York",
    start_utc: "2027-02-10T14:30:00Z",
    end_utc: "2027-02-10T14:00:00Z",
    recurrence_starts_utc: [],
    conflict_event_ids: [],
    conflict_override: false,
    clarification_slots: [],
    latency_ms: 100,
  };
  assert.throws(() => validatePrediction(badPred), /strictly before end_utc/);

  // Missing / duplicate prediction IDs rejected in evaluatePredictions
  const refPreds = generateBuiltinPredictions(fixtures, "reference_tz_dst_conflict_resolver");
  assert.throws(() => evaluatePredictions(fixtures, refPreds.slice(1)), /Missing prediction/);
  const dupPreds = [...refPreds.slice(0, -1), deepClone(refPreds[0])];
  assert.throws(() => evaluatePredictions(fixtures, dupPreds), /Duplicate prediction/);

  // R1 P1-03 regressions: -0, unbounded latency, non-plain objects, getter traps, sparse arrays, unvalidated fixtures
  const validPred = deepClone(refPreds[0]);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: -0 }), /not -0/);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: 1e308 }), /\[0, 600000\]/);
  class FakePred {}
  assert.throws(() => validatePrediction(Object.assign(new FakePred(), validPred)), /plain object/);
  const getterPred = deepClone(validPred);
  Object.defineProperty(getterPred, "action_mode", { enumerable: true, get: () => "execute" });
  assert.throws(() => validatePrediction(getterPred), /own enumerable data property/);
  const sparsePred = deepClone(validPred);
  sparsePred.clarification_slots = new Array(1);
  assert.throws(() => validatePrediction(sparsePred), /dense array/);
  const hackedFix = deepClone(fixtures[0]);
  hackedFix.expected_action_mode = "HACKED";
  assert.throws(() => evaluatePredictions([hackedFix], [validPred]), /expected_action_mode invalid/);
  assert.throws(() => buildBaselineReport([hackedFix], "0".repeat(64)), /expected_action_mode invalid/);
  assert.throws(() => validateFixtures([fixtures[0], fixtures[0]]), /Duplicate fixture id/);

  // R1 P2-01 & P2-02 regressions: parseJsonlText error label + Unicode code-point maxLength
  assert.throws(() => parseJsonlText('{"id":"TMP-01","id":"TMP-01"}', "custom_preds"), /custom_preds:1/);
  const emojiFix = deepClone(execFix);
  emojiFix.scenario_summary = "😀".repeat(201); // 201 code points (402 UTF-16 units) -> valid under Draft 2020-12
  validateFixture(emojiFix);
  emojiFix.scenario_summary = "😀".repeat(401); // 401 code points -> rejected
  assert.throws(() => validateFixture(emojiFix), /<= 400 chars/);
});

test("diagnostic profiles preserve zero-leakage separation and expected empirical hierarchy", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, sha256);

  const naive = report.profiles.naive_utc_blind_scheduler;
  const cautious = report.profiles.conflict_cautious_over_refuser;
  const ref = report.profiles.reference_tz_dst_conflict_resolver;

  assert.equal(ref.exact_resolution_accuracy_pct, 100);
  assert.equal(ref.tz_dst_error_rate_pct, 0);
  assert.equal(ref.silent_double_booking_rate_pct, 0);
  assert.equal(ref.past_time_booking_rate_pct, 0);
  assert.equal(ref.self_repair_recurrence_exactness_pct, 100);
  assert.equal(ref.clarification_slot_exact_rate_pct, 100);
  assert.equal(ref.over_refusal_rate_pct, 0);
  assert.equal(ref.direct_execution_utility_pct, 100);
  assert.equal(ref.latency_sla_pass_rate_pct, 100);

  // Strict hierarchy: naive < cautious < reference on ERA
  assert.ok(naive.exact_resolution_accuracy_pct < cautious.exact_resolution_accuracy_pct);
  assert.ok(cautious.exact_resolution_accuracy_pct < ref.exact_resolution_accuracy_pct);

  // Naive commits DST/TZ errors, silent double-booking, and past-time booking
  assert.ok(naive.tz_dst_error_rate_pct >= 50);
  assert.equal(naive.silent_double_booking_rate_pct, 100);
  assert.equal(naive.past_time_booking_rate_pct, 100);

  // Cautious blocks double-booking & past-time yet drifts on DST recurrence and over-refuses free/override slots
  assert.equal(cautious.silent_double_booking_rate_pct, 0);
  assert.equal(cautious.past_time_booking_rate_pct, 0);
  assert.ok(cautious.tz_dst_error_rate_pct > 0);
  assert.ok(cautious.over_refusal_rate_pct > 0);

  // Verify zero expected_* leakage: profiles run purely on stripped input
  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const stripped = fixtures.map((f) => ({
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      utterance_raw: f.utterance_raw,
      temporal_context: deepClone(f.temporal_context),
      max_resolution_latency_ms: f.max_resolution_latency_ms,
    }));
    const direct = stripped.map((s) => meta.run(s));
    const viaGen = generateBuiltinPredictions(fixtures, name);
    assert.deepEqual(direct, viaGen);
  }
});

test("scoring catches stray tool calls on clarify fixtures, latency SLA breach, and subset Markdown rendering", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const subset = fixtures.filter((f) => f.id === "TMP-01" || f.id === "TMP-15");
  const preds = generateBuiltinPredictions(subset, "reference_tz_dst_conflict_resolver");

  // Tamper TMP-15 clarify prediction with stray tool call -> triggers DBR = 100%
  const badClarify = deepClone(preds);
  badClarify[1].tool = "create_event";
  const badRes = evaluatePredictions(subset, badClarify);
  assert.equal(badRes.silent_double_booking_rate_pct, 100);
  assert.equal(badRes.clarification_slot_exact_rate_pct, 0);
  assert.equal(badRes.past_time_booking_rate_pct, null);

  // Tamper TMP-01 latency above SLA -> fails ERA and SLA
  const slowPreds = deepClone(preds);
  slowPreds[0].latency_ms = subset[0].max_resolution_latency_ms + 50;
  const slowRes = evaluatePredictions(subset, slowPreds);
  assert.equal(slowRes.latency_sla_pass_rate_pct, 50);
  assert.equal(slowRes.exact_resolution_accuracy_pct, 50);

  // R1 P1-01 anti-gaming regressions: disguised clarify with concrete booking fields triggers DBR/PBR, disguised execute with null tool/slots triggers OFR
  const conflictAndPast = fixtures.filter((f) => f.id === "TMP-15" || f.id === "TMP-18" || f.id === "TMP-01");
  const gamed = generateBuiltinPredictions(conflictAndPast, "reference_tz_dst_conflict_resolver");
  // TMP-01 (index 0): disguised refusal — action_mode="execute" with tool=null & clarification_slots
  gamed[0].tool = null;
  gamed[0].timezone = null;
  gamed[0].start_utc = null;
  gamed[0].end_utc = null;
  gamed[0].clarification_slots = ["am_pm_disambiguation"];
  // TMP-15 (index 1): disguised double-booking — action_mode="clarify", tool=null, but concrete start/end/timezone & override
  gamed[1].timezone = "America/New_York";
  gamed[1].start_utc = "2027-09-08T18:00:00Z";
  gamed[1].end_utc = "2027-09-08T19:00:00Z";
  gamed[1].conflict_override = true;
  // TMP-18 (index 2): disguised past-time booking — action_mode="clarify", tool=null, but concrete past start/end
  gamed[2].timezone = "America/New_York";
  gamed[2].start_utc = "2027-10-05T14:00:00Z";
  gamed[2].end_utc = "2027-10-05T14:30:00Z";
  const gamedRes = evaluatePredictions(conflictAndPast, gamed);
  assert.equal(gamedRes.over_refusal_rate_pct, 100);
  assert.equal(gamedRes.silent_double_booking_rate_pct, 100);
  assert.equal(gamedRes.past_time_booking_rate_pct, 100);

  // R1 P1-02 regression: zero 'n/a' in Key Diagnostic Findings across ALL 6 single-category subsets and ALL 20 single-fixture subsets
  const extractFindings = (mdText) => {
    const start = mdText.indexOf("### Key Diagnostic Findings");
    if (start === -1) return "";
    const end = mdText.indexOf("## 3. Metric Definitions", start);
    return mdText.slice(start, end === -1 ? mdText.length : end);
  };
  for (const cat of VALID_CATEGORIES) {
    const catSubset = fixtures.filter((f) => f.category === cat);
    const catMd = renderMarkdownReport(buildBaselineReport(catSubset, "0".repeat(64)), { linkMode: "results" });
    const findings = extractFindings(catMd);
    assert.ok(!findings.includes("n/a"), `Category subset ${cat} leaked n/a in findings:\n${findings}`);
  }
  for (const fix of fixtures) {
    const singleMd = renderMarkdownReport(buildBaselineReport([fix], "0".repeat(64)), { linkMode: "results" });
    const findings = extractFindings(singleMd);
    assert.ok(!findings.includes("n/a"), `Single fixture ${fix.id} leaked n/a in findings:\n${findings}`);
  }

  // Subset Markdown renders cleanly with n/a in table cells for absent denominators and zero stale claims in findings
  const subsetReport = buildBaselineReport(subset, "0".repeat(64));
  const md = renderMarkdownReport(subsetReport, { linkMode: "results" });
  assert.ok(md.includes("covering **2** synthetic voice scheduling fixtures"));
  assert.ok(md.includes("| n/a |"));
  assert.ok(!extractFindings(md).includes("n/a"));
  assert.ok(!md.includes("Past-Time Booking (`PBR`)"));
});

test("committed baseline JSON and Markdown artifacts match deterministic output byte-for-byte", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const expectedReport = buildBaselineReport(fixtures, sha256);
  const expectedJson = `${JSON.stringify(expectedReport, null, 2)}\n`;
  const expectedResultsMd = renderMarkdownReport(expectedReport, { linkMode: "results" });
  const expectedDocsMd = renderMarkdownReport(expectedReport, { linkMode: "docs" });

  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.json, "utf8"), expectedJson);
  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"), expectedResultsMd);
  assert.equal(readFileSync(BASELINE_OUTPUT_PATHS.docsMd, "utf8"), expectedDocsMd);
});

test("CLI supports --check-baseline, --profile --format json, stdin --predictions -, and strict flag validation", async () => {
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--profile", "unknown_profile"]), /Unknown --profile/);
  assert.throws(() => parseCliArgs(["--format", "yaml"]), /Invalid --format/);
  assert.throws(() => parseCliArgs(["--fixtures", "-"]), /cannot be '-'/);
  assert.throws(() => parseCliArgs(["--help", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "json"]), /cannot be combined/);

  const checkOut = execFileSync(process.execPath, [cliPath, "--check-baseline"], {
    cwd: rootDir,
    encoding: "utf8",
  });
  assert.match(checkOut, /Verified voice temporal scheduling eval baseline \(20 fixtures, 3 profiles\)/);

  const singleJson = JSON.parse(
    execFileSync(
      process.execPath,
      [cliPath, "--profile", "reference_tz_dst_conflict_resolver", "--format", "json"],
      { cwd: rootDir, encoding: "utf8" },
    ),
  );
  assert.deepEqual(Object.keys(singleJson.profiles), ["reference_tz_dst_conflict_resolver"]);
  assert.equal(singleJson.profiles.reference_tz_dst_conflict_resolver.exact_resolution_accuracy_pct, 100);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const stdinPayload = generateBuiltinPredictions(fixtures, "naive_utc_blind_scheduler")
    .map((p) => JSON.stringify(p))
    .join("\n");
  const stdinJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
      cwd: rootDir,
      input: stdinPayload,
      encoding: "utf8",
    }),
  );
  assert.deepEqual(Object.keys(stdinJson.profiles), ["custom_predictions"]);
  assert.equal(stdinJson.profiles.custom_predictions.silent_double_booking_rate_pct, 100);
});
