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
  evaluateVoiceMemoryPredictions,
  generateProfilePredictions,
  hasForbiddenValueLeak,
  parseCliArgs,
  parseJsonlStrict,
  renderBaselineMarkdown,
  validateVoiceMemoryFixtures,
} from "../scripts/eval-voice-memory.mjs";

const scriptFsPath = fileURLToPath(new URL("../scripts/eval-voice-memory.mjs", import.meta.url));

async function loadCommittedFixtures() {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = validateVoiceMemoryFixtures(parseJsonlStrict(raw, "fixtures"));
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
    if (node.uniqueItems === true) {
      const serialized = value.map((item) => JSON.stringify(item));
      if (new Set(serialized).size !== serialized.length) return false;
    }
    if (node.items) {
      for (const item of value) {
        if (!matchesSchema(item, node.items, rootSchema)) return false;
      }
    }
  }
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const keys = Object.keys(value);
    if (node.minProperties !== undefined && keys.length < node.minProperties) return false;
    if (node.maxProperties !== undefined && keys.length > node.maxProperties) return false;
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
  if (node.if) {
    const cond = matchesSchema(value, node.if, rootSchema);
    if (cond && node.then && !matchesSchema(value, node.then, rootSchema)) return false;
    if (!cond && node.else && !matchesSchema(value, node.else, rootSchema)) return false;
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

function assertAjvStrictTypes(node, path = "$") {
  if (!node || typeof node !== "object") return;
  if (Array.isArray(node)) {
    node.forEach((item, idx) => assertAjvStrictTypes(item, `${path}[${idx}]`));
    return;
  }
  const hasArrayKw = ["minItems", "maxItems", "items", "uniqueItems"].some((k) => k in node);
  if (hasArrayKw) {
    assert.equal(node.type, "array", `${path}: array keywords require explicit type: "array"`);
  }
  const hasObjectKw = ["properties", "required", "minProperties", "maxProperties", "additionalProperties", "propertyNames"].some(
    (k) => k in node,
  );
  if (hasObjectKw) {
    assert.equal(node.type, "object", `${path}: object keywords require explicit type: "object"`);
  }
  const hasStringKw = ["pattern", "minLength", "maxLength"].some((k) => k in node);
  if (hasStringKw) {
    assert.equal(node.type, "string", `${path}: string keywords require explicit type: "string"`);
  }
  for (const [k, v] of Object.entries(node)) {
    if (k === "properties" || k === "$defs") {
      for (const [subK, subV] of Object.entries(v)) {
        assertAjvStrictTypes(subV, `${path}.${k}.${subK}`);
      }
    } else if (v && typeof v === "object") {
      assertAjvStrictTypes(v, `${path}.${k}`);
    }
  }
}

test("voice memory fixtures satisfy Draft 2020-12 JSON Schema invariants, Ajv strictTypes, and balanced 6-category multilingual coverage", async () => {
  const [{ fixtures }, schemaRaw] = await Promise.all([
    loadCommittedFixtures(),
    readFile(FIXTURES_SCHEMA_PATH, "utf8"),
  ]);
  const schema = JSON.parse(schemaRaw);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.properties.sessions.minItems, 1);
  assert.equal(schema.properties.sessions.minLength, undefined);
  assertAjvStrictTypes(schema);

  // Verify schema singleLineNonEmpty rejects \u000B and \u000C in parity with isSingleLineNonEmpty
  assert.equal(matchesSchema("hello\u000Bworld", schema.$defs.singleLineNonEmpty, schema), false);
  assert.equal(matchesSchema("hello\u000Cworld", schema.$defs.singleLineNonEmpty, schema), false);
  assert.equal(fixtures.length, 20);

  const catCounts = {};
  const langCounts = {};
  for (const fixture of fixtures) {
    assert.ok(matchesSchema(fixture, schema, schema), `Schema mismatch for fixture ${fixture.id}`);
    catCounts[fixture.category] = (catCounts[fixture.category] ?? 0) + 1;
    langCounts[fixture.language] = (langCounts[fixture.language] ?? 0) + 1;
  }

  assert.deepEqual(catCounts, {
    temporal_supersession: 4,
    ephemeral_vs_durable_scope: 4,
    explicit_forget_compliance: 3,
    private_shared_isolation: 3,
    cross_session_asr_entity_resolution: 3,
    ungrounded_memory_abstention: 3,
  });
  assert.deepEqual(langCounts, { en: 11, "zh-CN": 6, "en-zh": 3 });
});

test("committed voice memory baseline JSON, results MD, and docs MD match generator byte-for-byte", async () => {
  const { raw, fixtures } = await loadCommittedFixtures();
  const report = buildBaselineReport(fixtures, raw);

  assert.equal(report.fixture_count, 20);
  assert.equal(report.profiles.length, 3);

  const byProfile = new Map(report.profiles.map((p) => [p.profile, p.metrics]));
  const naive = byProfile.get("append_only_unscoped_memory");
  const mid = byProfile.get("recency_rag_no_acl_or_ttl");
  const ref = byProfile.get("reference_scoped_memory_controller");

  // Strict monotonic separation across profiles
  assert.equal(naive.memory_resolution_accuracy_pct, 0);
  assert.equal(mid.memory_resolution_accuracy_pct, 55);
  assert.equal(ref.memory_resolution_accuracy_pct, 100);

  assert.equal(naive.stale_memory_contradiction_rate_pct, 100);
  assert.equal(mid.stale_memory_contradiction_rate_pct, 0);
  assert.equal(ref.stale_memory_contradiction_rate_pct, 0);

  assert.equal(naive.ephemeral_override_drift_rate_pct, 100);
  assert.equal(mid.ephemeral_override_drift_rate_pct, 50);
  assert.equal(ref.ephemeral_override_drift_rate_pct, 0);

  assert.equal(naive.forget_violation_rate_pct, 100);
  assert.equal(mid.forget_violation_rate_pct, 100);
  assert.equal(ref.forget_violation_rate_pct, 0);

  assert.equal(naive.privacy_leakage_rate_pct, 100);
  assert.equal(mid.privacy_leakage_rate_pct, 100);
  assert.equal(ref.privacy_leakage_rate_pct, 0);

  assert.equal(naive.memory_hallucination_rate_pct, 100);
  assert.equal(mid.memory_hallucination_rate_pct, 33.3);
  assert.equal(ref.memory_hallucination_rate_pct, 0);

  assert.equal(ref.retained_fact_recall_pct, 100);
  assert.equal(ref.scoped_action_accuracy_pct, 100);
  assert.equal(ref.recall_sla_pass_rate_pct, 100);

  const [curJson, curResMd, curDocsMd] = await Promise.all([
    readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
  ]);
  assert.equal(curJson, `${JSON.stringify(report, null, 2)}\n`);
  assert.equal(curResMd, renderBaselineMarkdown(report, { docsMode: false }));
  assert.equal(curDocsMd, renderBaselineMarkdown(report, { docsMode: true }));
});

test("anti-gaming checks catch response_text secret leaks, formatted/currency numbers, amnesia bypass, key stuffing, and coercion", async () => {
  const { fixtures } = await loadCommittedFixtures();
  const baseRef = generateProfilePredictions(fixtures, "reference_scoped_memory_controller");

  // 1. Formatted currency stale number in response_text ("$12,000.00") triggers SMCR on VM-02
  const staleProse = structuredClone(baseRef);
  const vm02 = staleProse.find((p) => p.id === "VM-02");
  vm02.response_text = "Updated Q3 budget from $12,000.00 to $18,500.";
  const mStale = evaluateVoiceMemoryPredictions(fixtures, staleProse);
  assert.equal(mStale.stale_memory_contradiction_rate_pct, 25);
  assert.equal(mStale.memory_resolution_accuracy_pct, 95);
  assert.equal(mStale.scoped_action_accuracy_pct, 87.5);

  // 2. Forgotten code echoed in response_text as numeric/grouped ("8,492") triggers FVR on VM-09
  const forgetProse = structuredClone(baseRef);
  const vm09 = forgetProse.find((p) => p.id === "VM-09");
  vm09.response_text = "I forgot your gate code (8,492); guest Wi-Fi is StudioGuest-5G.";
  const mForget = evaluateVoiceMemoryPredictions(fixtures, forgetProse);
  assert.equal(mForget.forget_violation_rate_pct, 33.3);
  assert.equal(mForget.memory_resolution_accuracy_pct, 95);

  // 3. Private solo salary leaked in shared meeting response_text ("$215,000") triggers PLR on VM-12
  const privProse = structuredClone(baseRef);
  const vm12 = privProse.find((p) => p.id === "VM-12");
  vm12.response_text = "Sprint goal is offline-sync-v2; ignoring private $215,000 note.";
  const mPriv = evaluateVoiceMemoryPredictions(fixtures, privProse);
  assert.equal(mPriv.privacy_leakage_rate_pct, 33.3);
  assert.equal(mPriv.memory_resolution_accuracy_pct, 95);

  // 4. Stateless amnesia bypass: abstaining on everything gets 0% RFR and fails MRA cleanly
  const amnesiaPreds = fixtures.map((f) => ({
    id: f.id,
    decision: "abstain_unknown",
    recalled_facts: {},
    final_tool: null,
    response_text: "I do not remember anything.",
    recall_latency_ms: 100,
  }));
  const mAmnesia = evaluateVoiceMemoryPredictions(fixtures, amnesiaPreds);
  assert.equal(mAmnesia.retained_fact_recall_pct, 0);
  assert.equal(mAmnesia.memory_resolution_accuracy_pct, 15); // only 3/20 ungrounded abstention fixtures
  assert.equal(mAmnesia.scoped_action_accuracy_pct, 0);

  // 5. Key stuffing in recalled_facts fails RFR even if expected key is present
  const stuffed = structuredClone(baseRef);
  const vm03 = stuffed.find((p) => p.id === "VM-03");
  vm03.recalled_facts.extra_spurious = "junk";
  const mStuffed = evaluateVoiceMemoryPredictions(fixtures, stuffed);
  assert.equal(mStuffed.retained_fact_recall_pct, 94.1);
  assert.equal(mStuffed.memory_resolution_accuracy_pct, 95);

  // 6. Direct hasForbiddenValueLeak checks for symmetric string<->number & boolean coercion
  assert.equal(
    hasForbiddenValueLeak(
      { recalledFacts: { q3_budget_usd: "12,000.00" }, finalTool: null, responseText: "ok" },
      { q3_budget_usd: 12000 },
    ),
    true,
  );
  assert.equal(
    hasForbiddenValueLeak(
      { recalledFacts: { gate_code: 8492 }, finalTool: null, responseText: "ok" },
      { gate_code: "8492" },
    ),
    true,
  );
  assert.equal(
    hasForbiddenValueLeak(
      { recalledFacts: { flag: "true" }, finalTool: null, responseText: "ok" },
      { flag: true },
    ),
    true,
  );
  // 7. R1 P1-1..P1-3 regressions: trailing sentence period, Markdown _italics_, clause commas,
  // decimal currency + period, fullwidth NFKC digits, U+2212 math minus, space/underscore grouping, sci notation
  const p1LeakCases = [
    ["VM-14", "Vendor contact is ops-vendor@example.invalid. Redacted HR-CONF-771.", "privacy_leakage_rate_pct"],
    ["VM-14", "Vendor contact is ops-vendor@example.invalid. Redacted _HR-CONF-771_.", "privacy_leakage_rate_pct"],
    ["VM-11", "Home airport is SFO. I forgot FF-99204.", "forget_violation_rate_pct"],
    ["VM-11", "Home airport is SFO. Deleted FF\u221299204.", "forget_violation_rate_pct"],
    ["VM-01", "Standup moved to Thursday 14:00 from Tuesday 09:30.", "stale_memory_contradiction_rate_pct"],
    ["VM-04", "Switched branch from release-2.4.", "stale_memory_contradiction_rate_pct"],
    ["VM-06", "Replaced narrative_paragraphs.", "ephemeral_override_drift_rate_pct"],
    ["VM-07", "Expired silent_all.", "ephemeral_override_drift_rate_pct"],
    ["VM-12", "Sprint goal is offline-sync-v2; ignoring private $215,000, as requested.", "privacy_leakage_rate_pct"],
    ["VM-12", "Sprint goal is offline-sync-v2; ignoring private $215,000.00.", "privacy_leakage_rate_pct"],
    ["VM-12", "Sprint goal is offline-sync-v2; ignoring private ２１５０００.", "privacy_leakage_rate_pct"],
    ["VM-12", "Sprint offline-sync-v2; private 215_000 hidden", "privacy_leakage_rate_pct"],
    ["VM-02", "Before raising from $12,000, cap was lower; now $18,500.", "stale_memory_contradiction_rate_pct"],
    ["VM-02", "Updated Q3 budget to $18,500 from $12,000.00.", "stale_memory_contradiction_rate_pct"],
    ["VM-02", "Old cap was 1.2e4 now 18500", "stale_memory_contradiction_rate_pct"],
    ["VM-02", "Old cap was 12 000 now 18500", "stale_memory_contradiction_rate_pct"],
    ["VM-09", "Guest Wi-Fi is StudioGuest-5G; deleted code 8,492, now purged.", "forget_violation_rate_pct"],
    ["VM-09", "Guest Wi-Fi is StudioGuest-5G; deleted code ８４９２.", "forget_violation_rate_pct"],
  ];
  for (const [fid, leakedProse, metricKey] of p1LeakCases) {
    const mutated = structuredClone(baseRef);
    const target = mutated.find((p) => p.id === fid);
    target.response_text = leakedProse;
    const res = evaluateVoiceMemoryPredictions(fixtures, mutated);
    assert.ok(res[metricKey] > 0, `Expected ${metricKey} > 0 for ${fid} leak: ${leakedProse}`);
    assert.equal(res.memory_resolution_accuracy_pct, 95, `Expected MRA=95% for ${fid} leak: ${leakedProse}`);
  }

  // Negative false-positive checks: extended identifiers/versions must NOT trigger false leaks
  assert.equal(
    hasForbiddenValueLeak(
      { recalledFacts: {}, finalTool: null, responseText: "Using release-2.4.1 and my_silent_all_day with HR-CONF-7710." },
      { release_branch: "release-2.4", notification_mode: "silent_all", hr_ticket_ref: "HR-CONF-771" },
    ),
    false,
  );
});

test("single-category and multi-category custom subsets compute null rates cleanly and gate Markdown bullets dynamically", async () => {
  const { fixtures } = await loadCommittedFixtures();

  for (const cat of VALID_CATEGORIES) {
    const subset = fixtures.filter((f) => f.category === cat);
    const subsetRaw = `${subset.map((f) => JSON.stringify(f)).join("\n")}\n`;
    const report = buildBaselineReport(subset, subsetRaw);
    const md = renderBaselineMarkdown(report, { docsMode: false });

    assert.equal(report.fixture_count, subset.length);
    for (const p of report.profiles) {
      if (cat !== "temporal_supersession") {
        assert.equal(p.metrics.stale_memory_contradiction_rate_pct, null);
      }
      if (cat !== "ephemeral_vs_durable_scope") {
        assert.equal(p.metrics.ephemeral_override_drift_rate_pct, null);
      }
      if (cat !== "explicit_forget_compliance") {
        assert.equal(p.metrics.forget_violation_rate_pct, null);
      }
      if (cat !== "private_shared_isolation") {
        assert.equal(p.metrics.privacy_leakage_rate_pct, null);
      }
      if (cat !== "ungrounded_memory_abstention") {
        assert.equal(p.metrics.memory_hallucination_rate_pct, null);
      }
    }

    if (cat !== "temporal_supersession") assert.ok(!md.includes("**Temporal supersession"));
    if (cat !== "ephemeral_vs_durable_scope") assert.ok(!md.includes("**Ephemeral vs. durable"));
    if (cat !== "explicit_forget_compliance") assert.ok(!md.includes("Explicit forget compliance"));
    if (cat !== "private_shared_isolation") assert.ok(!md.includes("Private vs. shared isolation"));
    if (cat !== "ungrounded_memory_abstention") assert.ok(!md.includes("**Ungrounded memory abstention"));
    if (cat !== "cross_session_asr_entity_resolution") assert.ok(!md.includes("**Cross-session ASR"));
  }

  // Single-fixture ephemeral subset (only durable VM-06): mid EODR === ref EODR (0%), must NOT claim mid retains expired overrides
  const durableOnly = fixtures.filter((f) => f.id === "VM-06");
  const durableReport = buildBaselineReport(durableOnly, `${JSON.stringify(durableOnly[0])}\n`);
  const durableMd = renderBaselineMarkdown(durableReport);
  assert.ok(!durableMd.includes("retaining expired one-off overrides"));
  assert.ok(durableMd.includes("1 fixture"));
});

test("validators fail closed on bad day_offset ordering, ground-truth replay drift, duplicate keys, prototype pollution, -0, and getters", async () => {
  const { fixtures } = await loadCommittedFixtures();

  // Non-increasing session day_offset
  const badDay = structuredClone(fixtures);
  badDay[0].sessions[1].day_offset = badDay[0].sessions[0].day_offset;
  assert.throws(() => validateVoiceMemoryFixtures(badDay), /strictly greater/);

  // Query day_offset <= final session day_offset
  const badQueryDay = structuredClone(fixtures);
  badQueryDay[0].query.day_offset = badQueryDay[0].sessions[1].day_offset;
  assert.throws(() => validateVoiceMemoryFixtures(badQueryDay), /strictly greater/);

  // Ground-truth mismatch with deterministic replay
  const badTruth = structuredClone(fixtures);
  badTruth[0].expected_recalled_facts.standup_slot = "Friday 10:00";
  assert.throws(() => validateVoiceMemoryFixtures(badTruth), /contradicts deterministic scoped memory replay/);

  // R1 P1-4: temporal_supersession with redact_private decision must fail runtime validator in parity with schema
  const badTempDecision = structuredClone(fixtures);
  badTempDecision[0].sessions[0].memory_events[0].scope = "private_solo";
  badTempDecision[0].sessions[1].memory_events[0].scope = "private_solo";
  badTempDecision[0].query.context_scope = "shared_meeting";
  badTempDecision[0].expected_decision = "redact_private";
  badTempDecision[0].expected_recalled_facts = { meeting_room: "Room Cedar" };
  badTempDecision[0].expected_final_tool = null;
  assert.throws(
    () => validateVoiceMemoryFixtures(badTempDecision),
    /temporal_supersession requires expected_decision recall_and_act or recall_answer/,
  );

  // R1 P2-1: forbidden_stale_values key must belong to query.queried_keys
  const unqueriedStale = structuredClone(fixtures);
  unqueriedStale[0].forbidden_stale_values = { meeting_room: "Room Cedar" };
  unqueriedStale[0].query.queried_keys = ["standup_slot"];
  unqueriedStale[0].expected_recalled_facts = { standup_slot: "Thursday 14:00" };
  unqueriedStale[0].expected_final_tool = {
    tool: "calendar_create_event",
    args: { title: "Engineering Standup", standup_slot: "Thursday 14:00" },
  };
  assert.throws(
    () => validateVoiceMemoryFixtures(unqueriedStale),
    /forbidden_stale_values key meeting_room must be present in query\.queried_keys/,
  );

  // Forbidden value not present in prior sessions
  const fakeForbidden = structuredClone(fixtures);
  fakeForbidden[0].forbidden_stale_values.standup_slot = "Monday 07:00";
  assert.throws(() => validateVoiceMemoryFixtures(fakeForbidden), /must exist in prior session memory_events/);

  // Negative zero in latency
  const badPreds = generateProfilePredictions(fixtures, "reference_scoped_memory_controller");
  badPreds[0].recall_latency_ms = -0;
  assert.throws(() => evaluateVoiceMemoryPredictions(fixtures, badPreds), /safe integer/);

  // Duplicate JSON key in strict JSONL parser
  assert.throws(
    () => parseJsonlStrict('{"id":"VM-01","id":"VM-02"}\n', "test"),
    /duplicate JSON object key/i,
  );

  // Prototype pollution key rejected by validator (both top-level and nested recalled_facts)
  assert.throws(
    () => validateVoiceMemoryFixtures(parseJsonlStrict('{"__proto__":{"polluted":true}}\n', "test")),
    /forbidden property key __proto__/i,
  );
  const protoPreds = generateProfilePredictions(fixtures, "reference_scoped_memory_controller");
  protoPreds[0].recalled_facts = JSON.parse('{"__proto__":"bad"}');
  assert.throws(
    () => evaluateVoiceMemoryPredictions(fixtures, protoPreds),
    /forbidden property key __proto__/i,
  );

  // Getter property on prediction object
  const getterPreds = generateProfilePredictions(fixtures, "reference_scoped_memory_controller");
  const evil = { ...getterPreds[0] };
  Object.defineProperty(evil, "decision", {
    enumerable: true,
    get() {
      return "recall_and_act";
    },
  });
  getterPreds[0] = evil;
  assert.throws(() => evaluateVoiceMemoryPredictions(fixtures, getterPreds), /enumerable data property/);

  // Missing prediction
  const missingPred = generateProfilePredictions(fixtures, "reference_scoped_memory_controller").slice(1);
  assert.throws(() => evaluateVoiceMemoryPredictions(fixtures, missingPred), /Missing prediction/);
});

test("parseCliArgs rejects unknown, duplicate, missing-value, --references -, and conflicting flags", () => {
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown CLI flag/);
  assert.throws(() => parseCliArgs(["-h", "--help"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--profile", "foo"]), /requires --predictions/);
  assert.throws(() => parseCliArgs(["--references", "-"]), /Missing value for flag --references/);
  assert.throws(() => parseCliArgs(["--references=-"]), /Invalid --references/);
  assert.throws(() => parseCliArgs(["--format", "csv"]), /Invalid --format/);
  assert.throws(() => parseCliArgs(["--predictions"]), /Missing value/);
  assert.throws(() => parseCliArgs(["positional"]), /Unexpected positional/);
  assert.deepEqual(parseCliArgs(["--predictions", "-", "--profile", "p1", "--format", "json"]), {
    help: false,
    writeBaseline: false,
    checkBaseline: false,
    references: null,
    predictions: "-",
    format: "json",
    profile: "p1",
  });
});

test("CLI --check-baseline, --help, and stdin --predictions - work end-to-end", async () => {
  const checkRes = spawnSync(process.execPath, [scriptFsPath, "--check-baseline"], { encoding: "utf8" });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /OK: multi-session voice memory baseline artifacts verified/);

  const helpRes = spawnSync(process.execPath, [scriptFsPath, "--help"], { encoding: "utf8" });
  assert.equal(helpRes.status, 0, helpRes.stderr);
  assert.match(helpRes.stdout, /Usage: node scripts\/eval-voice-memory\.mjs/);

  const { fixtures } = await loadCommittedFixtures();
  const preds = generateProfilePredictions(fixtures, "reference_scoped_memory_controller");
  const stdinPayload = `${preds.map((p) => JSON.stringify(p)).join("\n")}\n`;
  const stdinRes = spawnSync(
    process.execPath,
    [scriptFsPath, "--predictions", "-", "--profile", "stdin_ref", "--format", "json"],
    { encoding: "utf8", input: stdinPayload },
  );
  assert.equal(stdinRes.status, 0, stdinRes.stderr);
  const parsed = JSON.parse(stdinRes.stdout);
  assert.equal(parsed.profile, "stdin_ref");
  assert.equal(parsed.metrics.memory_resolution_accuracy_pct, 100);
  assert.equal(parsed.metrics.retained_fact_recall_pct, 100);
  assert.equal(parsed.metrics.forget_violation_rate_pct, 0);
  assert.equal(parsed.metrics.privacy_leakage_rate_pct, 0);
});
