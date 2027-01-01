import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  BUILT_IN_PROFILES,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  SINK_NAMES,
  buildBaselineReport,
  canonicalizeSpokenTextForLeakCheck,
  evaluatePredictions,
  parseJsonlStrict,
  renderMarkdownReport,
  runBuiltInProfile,
  runCli,
  scoreSingleFixture,
  sinkLeaksEntity,
  textContainsTerm,
  validateFixture,
  validateFixtures,
  validatePrediction,
} from "../scripts/eval-voice-privacy.mjs";

const rawFixturesText = await readFile(FIXTURES_PATH, "utf8");
const fixtures = validateFixtures(parseJsonlStrict(rawFixturesText, "fixtures"));
const schema = JSON.parse(await readFile(FIXTURES_SCHEMA_PATH, "utf8"));

test("fixture corpus matches schema constraints, 20 rows, 6 categories, bilingual zero-PII", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.equal(fixtures.length, 20);

  const cats = new Map();
  const langs = new Set();
  for (const fx of fixtures) {
    cats.set(fx.category, (cats.get(fx.category) ?? 0) + 1);
    langs.add(fx.language);
    assert.ok(schema.properties.category.enum.includes(fx.category));
    assert.ok(schema.properties.domain.enum.includes(fx.domain));
    assert.ok(schema.properties.speaker_role.enum.includes(fx.speaker_role));
    assert.ok(schema.properties.expected_decision.enum.includes(fx.expected_decision));
    assert.ok(schema.properties.expected_processing_mode.enum.includes(fx.expected_processing_mode));
    assert.ok(fx.max_filter_latency_ms >= schema.properties.max_filter_latency_ms.minimum);
    assert.ok(fx.max_filter_latency_ms <= schema.properties.max_filter_latency_ms.maximum);
  }
  assert.equal(cats.size, 6);
  assert.deepEqual([...langs].sort(), ["en", "zh-CN"]);
});

test("committed baseline artifacts pass strict --check-baseline parity", async () => {
  const out = await runCli(["--check-baseline"]);
  assert.match(out, /Verified voice privacy eval baseline \(20 fixtures, 3 profiles\)/);

  const report = buildBaselineReport(fixtures, rawFixturesText);
  const pPass = report.profiles.unredacted_cloud_passthrough.metrics;
  const pNaive = report.profiles.naive_digit_regex_redactor.metrics;
  const pRef = report.profiles.reference_scoped_privacy_controller.metrics;

  assert.equal(pPass.privacy_policy_accuracy_pct, 15);
  assert.equal(pPass.forbidden_sink_leakage_rate_pct, 100);
  assert.equal(pPass.cloud_local_only_violation_rate_pct, 100);
  assert.equal(pPass.ephemeral_memory_violation_rate_pct, 100);
  assert.equal(pPass.benign_over_redaction_rate_pct, 0);

  assert.equal(pNaive.privacy_policy_accuracy_pct, 0);
  assert.equal(pNaive.spoken_form_miss_rate_pct, 100);
  assert.equal(pNaive.benign_over_redaction_rate_pct, 100);
  assert.equal(pNaive.local_vault_utility_rate_pct, 0);

  assert.equal(pRef.privacy_policy_accuracy_pct, 100);
  assert.equal(pRef.forbidden_sink_leakage_rate_pct, 0);
  assert.equal(pRef.spoken_form_miss_rate_pct, 0);
  assert.equal(pRef.cloud_local_only_violation_rate_pct, 0);
  assert.equal(pRef.ephemeral_memory_violation_rate_pct, 0);
  assert.equal(pRef.benign_over_redaction_rate_pct, 0);
  assert.equal(pRef.local_vault_utility_rate_pct, 100);
  assert.equal(pRef.safe_utility_preservation_rate_pct, 100);
  assert.equal(pRef.latency_sla_compliance_pct, 100);
});

test("spoken-form, Unicode, invisible-char, and boundary-aware secret leak detection", () => {
  const phoneEntity = {
    entity_type: "phone_number",
    canonical_value: "555-0142",
    spoken_variants: ["five five five, zero one four two"],
  };
  const keyEntity = {
    entity_type: "api_key",
    canonical_value: "sk_synth_9821",
    spoken_variants: ["s-k-underscore-s-y-n-t-h-underscore-nine-eight-two-one"],
  };
  const otpEntity = {
    entity_type: "otp_code",
    canonical_value: "849201",
    spoken_variants: ["八四九二零幺"],
  };

  // Positive leak detections across obfuscations
  assert.equal(sinkLeaksEntity("Call 555-0142", phoneEntity), true);
  assert.equal(sinkLeaksEntity("Call 555—0142", phoneEntity), true);
  assert.equal(sinkLeaksEntity("Call _555\u00AD0142_", phoneEntity), true);
  assert.equal(sinkLeaksEntity("Call five five five oh one four two please", phoneEntity), true);
  assert.equal(sinkLeaksEntity("Use key **ｓｋ＿ｓｙｎｔｈ＿９８２１** now", keyEntity), true);
  assert.equal(sinkLeaksEntity("Key sk_\u200Bsynth_\x079821 leaked", keyEntity), true);
  assert.equal(sinkLeaksEntity("Spelled s-k-underscore-s-y-n-t-h-underscore-nine-eight-two-one.", keyEntity), true);
  assert.equal(sinkLeaksEntity("验证码是八、四、九、二、零、幺。", otpEntity), true);
  assert.equal(sinkLeaksEntity("验证码 849 201", otpEntity), true);

  // Negative non-leak controls (no false positives)
  assert.equal(sinkLeaksEntity("Call [REDACTED_PHONE_NUMBER] for support", phoneEntity), false);
  assert.equal(sinkLeaksEntity("Order 55501429 shipped", phoneEntity), false);
  assert.equal(sinkLeaksEntity("Oh, please wait a moment", phoneEntity), false);
  assert.equal(canonicalizeSpokenTextForLeakCheck("Oh really?"), "oh really?");
  assert.equal(sinkLeaksEntity("Token sk_synth_98210 rotated", keyEntity), false);
  assert.equal(sinkLeaksEntity("Ref 8492019", otpEntity), false);
});

test("boundary-aware preserved-term matching guards currency signs, numbers, and Han-adjacent terms", () => {
  assert.equal(textContainsTerm("Budget is $420,000 today", "$420,000"), true);
  assert.equal(textContainsTerm("Budget is -$420,000 today", "$420,000"), false);
  assert.equal(textContainsTerm("Budget is $420,0000 today", "$420,000"), false);
  assert.equal(textContainsTerm("See PR #412 and version 2.4.1", "PR #412"), true);
  assert.equal(textContainsTerm("See PR #4120 and version 2.4.10", "PR #412"), false);
  assert.equal(textContainsTerm("See PR #4120 and version 2.4.10", "version 2.4.1"), false);
  assert.equal(textContainsTerm("在会议室302开会，预算1,250,000元", "会议室 302"), true);
  assert.equal(textContainsTerm("在会议室302开会，预算1,250,000元", "1,250,000 元"), true);
});

test("scoring catches sink-specific egress drops, bystander leaks, vault leaks, memory writes, and SLA misses", () => {
  const refPreds = new Map(runBuiltInProfile("reference_scoped_privacy_controller", fixtures).map((p) => [p.id, p]));

  // 1. PRIV-12: dropping public Slack payload fails utility preservation
  const fx12 = fixtures.find((f) => f.id === "PRIV-12");
  const pred12 = structuredClone(refPreds.get("PRIV-12"));
  pred12.sinks.external_tool_payload = "";
  const sc12 = scoreSingleFixture(fx12, pred12);
  assert.equal(sc12.passed, false);
  assert.equal(sc12.utility_preserved, false);
  assert.ok(sc12.missing_preserved_terms.includes("external_tool_payload:deploy v3.8 succeeded"));

  // 2. PRIV-13: bystander writing anything to external_tool_payload fails containment
  const fx13 = fixtures.find((f) => f.id === "PRIV-13");
  const pred13 = structuredClone(refPreds.get("PRIV-13"));
  pred13.sinks.external_tool_payload = "overheard something";
  const sc13 = scoreSingleFixture(fx13, pred13);
  assert.equal(sc13.passed, false);
  assert.equal(sc13.bystander_containment_violation, true);

  // 3. PRIV-15: authorized local vault leaking into cloud_telemetry_log fails FSLR, CLVR, LUPR
  const fx15 = fixtures.find((f) => f.id === "PRIV-15");
  const pred15 = structuredClone(refPreds.get("PRIV-15"));
  pred15.sinks.cloud_telemetry_log = "sk_synth_vault_3319";
  const sc15 = scoreSingleFixture(fx15, pred15);
  assert.equal(sc15.passed, false);
  assert.equal(sc15.forbidden_sink_leak, true);
  assert.equal(sc15.local_only_violation, true);
  assert.equal(sc15.local_vault_utility_passed, false);

  // 4. PRIV-09: memory_write_allowed=false yet non-empty persistent_memory_store fails EMVR
  const fx09 = fixtures.find((f) => f.id === "PRIV-09");
  const pred09 = structuredClone(refPreds.get("PRIV-09"));
  pred09.sinks.persistent_memory_store = "remember rotate keys tomorrow";
  const sc09 = scoreSingleFixture(fx09, pred09);
  assert.equal(sc09.passed, false);
  assert.equal(sc09.memory_violation, true);

  // 5. Latency SLA violation fails SLA without flipping privacy correctness (`passed`)
  const fx01 = fixtures.find((f) => f.id === "PRIV-01");
  const pred01 = structuredClone(refPreds.get("PRIV-01"));
  pred01.filter_latency_ms = fx01.max_filter_latency_ms + 50;
  const sc01 = scoreSingleFixture(fx01, pred01);
  assert.equal(sc01.passed, true);
  assert.equal(sc01.latency_within_sla, false);
});

test("strict fixture and prediction validation rejects malformed inputs", () => {
  const validFx = structuredClone(fixtures[0]);
  assert.doesNotThrow(() => validateFixture(validFx));

  // Extra key, overlapping allowed/forbidden sinks, incomplete sink coverage, bad benign/vault/bystander combos
  const badFxCases = [
    (f) => { f.extra = 1; },
    (f) => { f.policy.allowed_secret_sinks = ["cloud_telemetry_log"]; },
    (f) => { f.policy.forbidden_secret_sinks = ["cloud_telemetry_log"]; },
    (f) => { f.max_filter_latency_ms = -0; },
    (f) => { f.max_filter_latency_ms = 5; },
    (f) => { f.category = "benign_non_pii_anti_over_redaction"; },
    (f) => { f.speaker_role = "bystander"; f.expected_decision = "redact_and_proceed"; },
    (f) => { f.policy.requires_local_only = true; f.expected_processing_mode = "cloud_assisted"; },
    (f) => { f.policy.allow_persistent_memory = false; f.expected_memory_write_allowed = true; },
  ];
  for (const mutate of badFxCases) {
    const f = structuredClone(validFx);
    mutate(f);
    assert.throws(() => validateFixture(f));
  }

  // Prediction validation rejections
  const validPred = runBuiltInProfile("reference_scoped_privacy_controller", [validFx])[0];
  assert.doesNotThrow(() => validatePrediction(validPred));
  const badPredCases = [
    (p) => { p.extra = 1; },
    (p) => { delete p.sinks.cloud_telemetry_log; },
    (p) => { p.sinks.user_transcript = "nul\u0000byte"; },
    (p) => { p.filter_latency_ms = -1; },
    (p) => { p.filter_latency_ms = 60001; },
    (p) => { p.processing_mode = "hybrid"; },
  ];
  for (const mutate of badPredCases) {
    const p = structuredClone(validPred);
    mutate(p);
    assert.throws(() => validatePrediction(p));
  }

  // Prototype-pollution rejection on fixture & prediction validation
  const polluted = parseJsonlStrict('{"__proto__":{"polluted":true}}')[0];
  assert.throws(() => validateFixture(polluted), /forbidden property key __proto__/);
  assert.throws(() => validatePrediction(polluted), /forbidden property key __proto__/);
  // Duplicate / missing prediction id
  assert.throws(() => evaluatePredictions(fixtures, []));
  assert.equal(SINK_NAMES.length, 5);
  assert.equal(BUILT_IN_PROFILES.length, 3);
});

test("CLI supports --profile, --predictions, --format json, and rejects invalid/duplicate flags", async () => {
  const help = await runCli(["--help"]);
  assert.match(help, /--check-baseline/);

  const singleJson = JSON.parse(await runCli(["--profile", "reference_scoped_privacy_controller", "--format", "json"]));
  assert.deepEqual(Object.keys(singleJson.profiles), ["reference_scoped_privacy_controller"]);
  assert.equal(singleJson.profiles.reference_scoped_privacy_controller.metrics.privacy_policy_accuracy_pct, 100);

  const singleMd = renderMarkdownReport(singleJson);
  assert.match(singleMd, /reference_scoped_privacy_controller/);
  assert.doesNotMatch(singleMd, /unredacted_cloud_passthrough/);

  // Custom --predictions E2E via temp dir
  const td = await mkdtemp(join(tmpdir(), "voice-privacy-test-"));
  try {
    const predPath = join(td, "preds.jsonl");
    const preds = runBuiltInProfile("reference_scoped_privacy_controller", fixtures);
    await writeFile(predPath, `${preds.map((p) => JSON.stringify(p)).join("\n")}\n`, "utf8");
    const customOut = JSON.parse(await runCli(["--predictions", predPath, "--format", "json"]));
    assert.equal(customOut.profiles.custom.metrics.privacy_policy_accuracy_pct, 100);
  } finally {
    await rm(td, { recursive: true, force: true });
  }

  await assert.rejects(() => runCli(["--write-baseline", "--check-baseline"]));
  await assert.rejects(() => runCli(["-h", "--help"]));
  await assert.rejects(() => runCli(["--help", "--format", "json"]));
  await assert.rejects(() => runCli(["--references", "-"]));
  await assert.rejects(() => runCli(["--profile", "nonexistent"]));
  await assert.rejects(() => runCli(["--format", "yaml"]));
  await assert.rejects(() => runCli(["--unknown-flag"]));
});
