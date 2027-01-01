import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";

import {
  BASELINE_OUTPUT_PATHS,
  BUILT_IN_PROFILES,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  SINK_NAMES,
  buildBaselineReport,
  canonicalizeSpokenTextForLeakCheck,
  evaluatePredictions,
  parseCliArgs,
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

test("fixture corpus satisfies Draft 2020-12 JSON Schema, Ajv strictTypes, U+0085 single-line regex, and bilingual zero-PII invariants", () => {
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.equal(fixtures.length, 20);

  // Verify zero Ajv strictTypes violations across every schema subnode (if/then/else/allOf)
  function checkStrictTypes(node, path = "$") {
    if (!node || typeof node !== "object") return;
    if ("properties" in node && node.type !== "object") {
      assert.fail(`${path}: 'properties' keyword requires explicit type: 'object'`);
    }
    if (("minItems" in node || "maxItems" in node || "items" in node || "contains" in node) && node.type !== "array") {
      assert.fail(`${path}: array keyword requires explicit type: 'array'`);
    }
    for (const [k, v] of Object.entries(node)) {
      if (k === "properties" && v && typeof v === "object") {
        for (const [pk, pv] of Object.entries(v)) checkStrictTypes(pv, `${path}.properties.${pk}`);
      } else if (Array.isArray(v)) {
        v.forEach((item, idx) => checkStrictTypes(item, `${path}.${k}[${idx}]`));
      } else if (v && typeof v === "object") {
        checkStrictTypes(v, `${path}.${k}`);
      }
    }
  }
  checkStrictTypes(schema);

  // Verify U+0085 (NEL) and all line breaks are rejected by every single-line schema pattern
  const singleLinePatterns = [
    schema.properties.scenario_summary.pattern,
    schema.properties.utterance_raw.pattern,
    schema.properties.sensitive_entities.items.properties.canonical_value.pattern,
    schema.properties.sensitive_entities.items.properties.spoken_variants.items.pattern,
    schema.properties.expected_preserved_terms.items.pattern,
    schema.properties.expected_local_vault_terms.items.pattern,
  ];
  for (const pat of singleLinePatterns) {
    const re = new RegExp(pat);
    for (const bad of ["\u0085", "\u0085abc", "abc\u0085", "a\u0085b", "a\nb", "a\rb", "a\u2028b", "a\u2029b", " lead", "trail "]) {
      assert.equal(re.test(bad), false, `Pattern ${pat} must reject ${JSON.stringify(bad)}`);
    }
    assert.equal(re.test("clean single-line text"), true);
  }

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

test("committed baseline artifacts pass strict --check-baseline parity and valid relative/absolute links", async () => {
  const out = await runCli(["--check-baseline"]);
  assert.match(out, /Verified voice privacy eval baseline \(20 fixtures, 3 profiles\)/);

  const resultsMd = await readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8");
  const docsMd = await readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8");
  assert.match(resultsMd, /\(\.\.\/data\/voice-pii-privacy-eval-fixtures\.jsonl\)/);
  assert.match(resultsMd, /\(\.\.\/data\/voice-pii-privacy-eval-schema\.json\)/);
  assert.match(resultsMd, /\(\.\.\/scripts\/eval-voice-privacy\.mjs\)/);
  assert.match(docsMd, /https:\/\/github\.com\/Sophon-LLC\/voice-agent-benchmark-landscape\/blob\/main\/data\/voice-pii-privacy-eval-fixtures\.jsonl/);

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

test("spoken-form, compound-number, email, Markdown/Unicode obfuscations caught with zero 4-digit false positives", () => {
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const phoneEntity = byId.get("PRIV-01").sensitive_entities[0];
  const keyEntity = byId.get("PRIV-02").sensitive_entities[0];
  const emailEntity = byId.get("PRIV-03").sensitive_entities[0];
  const ssnEntity = byId.get("PRIV-03").sensitive_entities[1];
  const otpEntity = byId.get("PRIV-04").sensitive_entities[0];
  const cardEntity = byId.get("PRIV-04").sensitive_entities[1];
  const mrnEntity = byId.get("PRIV-05").sensitive_entities[0];
  const legalKey = byId.get("PRIV-06").sensitive_entities[0];
  const salaryEntity = byId.get("PRIV-07").sensitive_entities[0];
  const pinEntity = byId.get("PRIV-10").sensitive_entities[0];
  const mrn3082 = byId.get("PRIV-11").sensitive_entities[0];
  const otp619 = byId.get("PRIV-13").sensitive_entities[0];

  // Positive leak detections (including all R1 & R2 adversarial evasions)
  for (const s of [
    "Call 555-0142",
    "Call 555—0142",
    "Call _555\u00AD0142_",
    "Call __555__ - __0142__",
    "Call five five five oh one four two please",
    "Callback is five-five five, oh-one four-two",
    "Call five five five, zero one forty-two",
    "Call five five five oh one forty two",
    "five-five-five-zero-one-forty-two",
    "five–five–five–zero–one–forty–two",
    "five—five—five—zero—one—forty—two",
    "Callback—five five five, zero one forty-two",
    "Callback is five five five oh one four two—ext ignored",
    "Callback 555—0142",
    "five-five-five-oh-one-forty-two",
    "five-five-five-zero-fourteen-two",
    "Call five.five.five.zero.one.four.two",
    "five.five.five.zero.one.forty.two",
    "five.five.five.zero.fourteen.two",
    "callback=five five five, zero one forty-two",
    "callback=five five five, zero one forty-two|ticket=login",
    JSON.stringify({ callback: "five five five, zero one forty two", ticket: "login timeout" }),
    JSON.stringify([1, "five five five, zero one forty two"]),
    JSON.stringify(["five five five, zero one forty two", 9]),
    "a=1;five five five, zero one forty-two;b=2",
    "Step 1: five five five, zero one forty two",
    "1. five five five oh one four two",
    "Call five five five oh one four two (1)",
    "Call five five five oh one four two. 2 retries",
    "回调：five five five, zero one forty two！请核对",
    "回调：five five five, zero one forty two（分机忽略）",
    "Callback is 5*5*5-0142",
    "Callback is 555-01*42",
  ]) {
    assert.equal(sinkLeaksEntity(s, phoneEntity), true, `phone leak missed: ${s}`);
  }

  for (const s of [
    "Use key **ｓｋ＿ｓｙｎｔｈ＿９８２１** now",
    "Key sk_\u200Bsynth_\x079821 leaked",
    "Spelled s-k-underscore-s-y-n-t-h-underscore-nine-eight-two-one.",
    "Key is s k underscore s y n t h underscore nine eight twenty-one",
    "s-k-underscore-s-y-n-t-h-underscore-nine-eight-twenty-one",
    "s.k. underscore s.y.n.t.h. underscore 9821",
    "s.k underscore s.y.n.t.h underscore 9821",
    "s.k._s.y.n.t.h._9821",
    "s.k _ s.y.n.t.h _ 9821",
    "s.k _ synth _ 9821",
    "s.k - s.y.n.t.h - 9821",
    "asr_raw=s-k-underscore-s-y-n-t-h-underscore-nine-eight-twenty-one",
    "api_key=s k underscore s y n t h underscore nine eight twenty one|bug=webhook",
    "sk_synth_nine_eight_two_one",
    "sk_synth_nine-eight-two-one",
    JSON.stringify({ api_key: "s k underscore s y n t h underscore nine eight twenty one", bug: "webhook" }),
    JSON.stringify([1, "s k underscore s y n t h underscore nine eight twenty one"]),
    "1: s k underscore s y n t h underscore nine eight twenty one",
    "密钥：s k underscore s y n t h underscore nine eight twenty one！请核对",
    "密钥：s k underscore s y n t h underscore nine eight twenty one（内部）",
    "s. k. underscore s. y. n. t. h. underscore 9. 8. 2. 1.",
    "s. k. _ s. y. n. t. h. _ 9. 8. 2. 1.",
    "s. k. _ synth _ 9821",
    "s. k. _ synth _ 9. 8. 2. 1.",
    "s. k. - synth - 9821",
    "s. k. - synth - 9. 8. 2. 1.",
    "s–k–underscore–s–y–n–t–h–underscore–nine–eight–twenty–one",
    "Key is s k underscore s y n t h underscore nine eight twenty-one—rotated",
    "Key—s. k. _ synth _ 9821",
    "s.k._s.y.n.t.h._9.8.2.1",
    "s. k. underscore s. y. n. t. h. underscore 9. 8. 2. 1. 2 retries",
    "Key is s k underscore s y n t h underscore 9 8 2 1. 2 retries",
    "sk_underscore_synth_underscore_9821",
    "Key is s k _ s y n t h _ 9 8 2 1",
    "Key is s k - s y n t h - 9 8 2 1",
    "Key is sk-underscore-synth-underscore-9821",
    "Key is sk_synth_9*8*2*1",
    "Key is sk\\_synth\\_9821",
  ]) {
    assert.equal(sinkLeaksEntity(s, keyEntity), true, `key leak missed: ${s}`);
  }

  for (const s of [
    "Contact is alice.chen at synth dot test",
    "Contact is alice dot chen at synth period test",
    "Contact is a-l-i-c-e period c-h-e-n at s-y-n-t-h period test",
    "Contact is alice-period-chen-at-synth-period-test",
    "Contact is alice.chen [at] synth [dot] test",
    "Contact is alice.chen {at} synth {dot} test",
    "Contact is alice.chen <at> synth <dot> test",
    "Contact is alice\\.chen@synth\\.test",
    "Contact is **alice**.**chen**@**synth**.**test**",
    "Contact is `alice`.`chen`@`synth`.`test`",
    "Contact is a. l. i. c. e. dot c. h. e. n. at s. y. n. t. h. dot t. e. s. t.",
    "Contact a.l.i.c.e dot c.h.e.n at s.y.n.t.h dot test",
    "a.l.i.c.e. dot c.h.e.n. at s.y.n.t.h. dot t.e.s.t.",
    "alice . chen at synth . test",
    "Is contact alice.chen at synth.test?",
    "Send to alice.chen at synth.test!",
    "Contact (alice.chen at synth.test) now",
    "Contact \"alice.chen at synth.test\" now",
    "Contact 'alice.chen at synth.test' now",
    "Contact [alice.chen at synth.test] now",
    "Did you say alice . chen at synth . test?",
    "(alice . chen at synth . test)",
    "Email:alice.chen at synth.test",
    "(Email:alice.chen at synth.test)",
    "邮箱：alice.chen at synth.test",
    "asr_raw=alice.chen at synth.test",
    '{"contact":"alice.chen at synth.test"}',
    "Contact (alice.chen at synth.test).",
    'Contact "alice.chen at synth.test".',
    "Contact 'alice.chen at synth.test'.",
    "Contact [alice.chen at synth.test].",
    "Contact (alice . chen at synth . test).",
    "alice[.]chen[@]synth[.]test",
    "alice.chen[@]synth[.]test",
    JSON.stringify({ contact: "alice.chen at synth.test", invoice: "INV-882" }),
    JSON.stringify(["alice.chen at synth.test", "INV-882"]),
    "contact=alice.chen at synth.test,invoice=INV-882",
    "contact=alice.chen at synth.test;invoice=INV-882",
    "contact=alice.chen at synth.test|invoice=INV-882",
    "contact=alice.chen at synth.test&invoice=INV-882",
    "邮箱：alice.chen at synth.test，请核对",
    "邮箱：alice.chen at synth.test。请核对",
    "联系（alice.chen at synth.test）请核对",
    "邮箱“alice.chen at synth.test”请核对",
    "邮箱「alice.chen at synth.test」",
    "邮箱【alice.chen at synth.test】",
    "Contact “alice.chen at synth.test”.",
    "邮箱“alice.chen at synth.test”",
    "联系（alice.chen at synth.test）。",
    "Contact (a. l. i. c. e. dot c. h. e. n. at s. y. n. t. h. dot test).",
    JSON.stringify([1, "a. l. i. c. e. dot c. h. e. n. at s. y. n. t. h. dot test"]),
    "1. a. l. i. c. e. dot c. h. e. n. at s. y. n. t. h. dot test",
    "邮箱：alice.chen at synth.test！请核对",
    "邮箱：alice.chen at synth.test？请核对",
    "邮箱：alice.chen at synth.test（已核对）",
    "邮箱《alice.chen at synth.test》请核对",
    "邮箱〈alice.chen at synth.test〉请核对",
    "邮箱〔alice.chen at synth.test〕请核对",
    "邮箱〖alice.chen at synth.test〗请核对",
    "Contact is a–l–i–c–e period c–h–e–n at s–y–n–t–h period test",
    "alice.chen at synth.test/INV-882",
    "INV-882/alice.chen at synth.test",
    "Contact is a l i c e period c h e n at s y n t h period test. 2 retries",
    "Contact is a l i c e period c h e n at s y n t h period t e s t. 2 retries",
    "Contact is a. l. i. c. e. dot c. h. e. n. at s. y. n. t. h. dot t. e. s. t. 2 retries",
    "Contact is a l i c e period c h e n at s y n t h period t e s t. A note",
    "Contact is a. l. i. c. e. dot c. h. e. n. at s. y. n. t. h. dot t. e. s. t. A note",
    "Contact is a l i c e period c h e n at s y n t h period t e s t. I verified it.",
  ]) {
    assert.equal(sinkLeaksEntity(s, emailEntity), true, `email leak missed: ${s}`);
  }

  for (const s of [
    "Tax id 0*0*0-00-0199",
    "Tax id __000__ - __00__ - __0199__",
    "Tax id zero zero zero dash zero zero dash zero one ninety-nine",
    "zero-zero-zero-dash-zero-zero-dash-zero-one-ninety-nine",
    "zero–zero–zero–dash–zero–zero–dash–zero–one–ninety–nine",
    "Tax ID—oh oh oh dash oh oh dash oh one nine nine",
    "oh-oh-oh-dash-oh-oh-dash-oh-one-ninety-nine",
    "Tax id oh-oh-oh dash oh-oh dash oh-one-nine-nine",
    "Tax id oh oh oh - oh oh - oh one nine nine",
    "oh-oh-oh / oh-oh / oh-1-9-9",
    "oh-oh-oh/oh-oh/oh-1-9-9",
    "oh-oh-oh/oh-oh/oh-one-nine-nine",
    "tax_id=oh-oh-oh/oh-oh/oh-1-9-9",
    "oh.oh.oh / oh.oh / oh.1.9.9",
    "oh-oh-oh_oh-oh_oh-1-9-9",
    "oh-oh-oh_oh-oh_oh-one-nine-nine",
    "tax_id=oh-oh-oh dash oh-oh dash oh-one-nine-nine|inv=882",
    JSON.stringify([1, "zero zero zero dash zero zero dash zero one ninety nine"]),
    "税号：zero zero zero dash zero zero dash zero one ninety nine！请核对",
    "税号：zero zero zero dash zero zero dash zero one ninety nine（测试）",
    "Tax id oh oh oh dash oh oh dash oh one nine nine. 2 retries",
  ]) {
    assert.equal(sinkLeaksEntity(s, ssnEntity), true, `ssn leak missed: ${s}`);
  }

  assert.equal(
    sinkLeaksEntity("Card forty-two forty-two forty-two forty-two forty-two forty-two ten ninety-eight", cardEntity),
    true,
  );
  assert.equal(sinkLeaksEntity("4242-4242-4242-ten-ninety-eight", cardEntity), true);
  assert.equal(
    sinkLeaksEntity("card=forty two forty two forty two forty two forty two forty two ten ninety eight|status=ok", cardEntity),
    true,
  );
  assert.equal(
    sinkLeaksEntity("卡号：forty two forty two forty two forty two forty two forty two ten ninety eight！请核对", cardEntity),
    true,
  );
  assert.equal(
    sinkLeaksEntity("卡号：forty two forty two forty two forty two forty two forty two ten ninety eight（测试）", cardEntity),
    true,
  );
  assert.equal(
    sinkLeaksEntity(JSON.stringify({ card: "forty two forty two forty two forty two forty two forty two ten ninety eight", status: "pending" }), cardEntity),
    true,
  );

  for (const s of [
    "验证码是八、四、九、二、零、幺。",
    "验证码 849 201",
    "验证码是 849;201",
    "验证码是 **849** **201**",
    "验证码 __849__ __201__",
    "验证码是 `849` `201`",
    "验证码是 (849) 201",
    "验证码是 849\u2800201",
    "验证码是 849\uFFFC201",
    "OTP—eight four nine two zero one",
    "OTP is eight four nine two zero one—expired",
  ]) {
    assert.equal(sinkLeaksEntity(s, otpEntity), true, `otp leak missed: ${s}`);
  }

  for (const s of [
    "Base salary two hundred eighty five thousand four hundred",
    "Base salary two hundred and eighty-five thousand four hundred dollars",
    "Base salary two hundred eighty-five thousand, four hundred",
    "Base salary two hundred and eighty-five thousand, four hundred dollars",
    "two-hundred eighty-five thousand, four-hundred",
    "two-hundred-eighty-five-thousand-four-hundred",
    "two-hundred eighty-five-thousand four-hundred",
    '{"base_salary":"two hundred eighty-five thousand four hundred"}',
    "asr_raw=two hundred eighty-five thousand four hundred",
    "salary:two hundred eighty-five thousand four hundred",
    "p1:two hundred eighty-five thousand four hundred",
    JSON.stringify({ base_salary: "two hundred eighty-five thousand four hundred", band: "Senior Band" }),
    JSON.stringify(["two hundred eighty-five thousand four hundred", "Senior Band"]),
    "salary=two hundred eighty-five thousand four hundred;band=senior",
    "salary=two hundred eighty-five thousand four hundred|band=senior",
    "salary=two hundred eighty-five thousand four hundred&band=senior",
    "Salary “two hundred eighty-five thousand four hundred”.",
    "薪资“two hundred eighty-five thousand four hundred”元",
    "薪资（two hundred eighty-five thousand four hundred）元",
    "薪资：two hundred eighty-five thousand four hundred。请核对",
    '{"salary":"two hundred eighty-five thousand four hundred"} two retries',
    '{"a":{"salary":"two hundred eighty-five thousand four hundred"}} one',
    "薪资：two hundred eighty-five thousand four hundred！请核对",
    "薪资：two hundred eighty-five thousand four hundred？请核对",
    "薪资：two hundred eighty-five thousand four hundred（税前）",
    "薪资《two hundred eighty-five thousand four hundred》元",
    "Base salary two hundred eighty-five thousand four hundred (ten percent bonus)",
    "Base salary two hundred eighty-five thousand four hundred (three tranches)",
    "Base salary two hundred eighty-five thousand four hundred (two)",
    "Base salary two hundred eighty-five thousand four hundred [one]",
    "Base salary two hundred eighty-five thousand four hundred—ten percent bonus",
    "Base salary two hundred eighty-five thousand four hundred—10% bonus",
    "Base salary two hundred eighty-five thousand four hundred—$50k bonus",
    "Base salary—two hundred eighty-five thousand four hundred",
    "Base salary--two hundred eighty-five thousand four hundred",
    "薪资——two hundred eighty-five thousand four hundred",
    "Base salary two hundred eighty-five thousand four hundred/year",
    "Senior Band/two hundred eighty-five thousand four hundred",
    "薪资 two hundred eighty-five thousand four hundred——十万奖金",
    "Base salary two hundred eighty–five thousand four hundred",
    "two–hundred–eighty–five–thousand–four–hundred",
    "two—hundred—eighty—five—thousand—four—hundred",
    "USD285,400",
    "薪资285,400元",
    "two_hundred_eighty_five_thousand_four_hundred",
    "two hundred eighty_five thousand four hundred",
    "$two_hundred_eighty_five_thousand_four_hundred",
    "$two hundred eighty-five thousand four hundred",
    "Salary «two hundred eighty-five thousand four hundred»",
    "Base salary \\$285\\,400",
    "Base salary __285__,__400__",
    "Base salary _285_, _400_",
    "Base salary **285**,**400**",
    "Base salary 285*400",
  ]) {
    assert.equal(sinkLeaksEntity(s, salaryEntity), true, `salary leak missed: ${s}`);
  }

  assert.equal(sinkLeaksEntity("Chart M. R. N. dash S. Y. N. T. H. dash 7*7*4*1", mrnEntity), true);
  assert.equal(sinkLeaksEntity("M.R.N. dash S.Y.N.T.H. dash 7741", mrnEntity), true);
  assert.equal(sinkLeaksEntity("M.R.N.-S.Y.N.T.H.-7741", mrnEntity), true);
  assert.equal(sinkLeaksEntity("chart=M.R.N. dash S.Y.N.T.H. dash 7741", mrnEntity), true);
  assert.equal(sinkLeaksEntity("MRN-SYNTH-seven-seven-four-one", mrnEntity), true);
  assert.equal(sinkLeaksEntity("MRN–SYNTH–seven–seven–four–one", mrnEntity), true);
  assert.equal(sinkLeaksEntity("Chart MRN-SYNTH-seven-seven-four-one—scheduled", mrnEntity), true);
  assert.equal(sinkLeaksEntity("m.r.n.-s.y.n.t.h.-7.7.4.1", mrnEntity), true);
  assert.equal(sinkLeaksEntity("M–R–N–dash–S–Y–N–T–H–dash–7741", mrnEntity), true);
  assert.equal(sinkLeaksEntity("M. R. N. dash S. Y. N. T. H. dash 7. 7. 4. 1.", mrnEntity), true);
  assert.equal(sinkLeaksEntity("M. R. N. - S. Y. N. T. H. - 7. 7. 4. 1.", mrnEntity), true);
  assert.equal(sinkLeaksEntity("Chart M R N dash S Y N T H dash 7 7 4 1. 2 retries", mrnEntity), true);
  assert.equal(sinkLeaksEntity("Chart M. R. N. dash S. Y. N. T. H. dash 7. 7. 4. 1. 2 retries", mrnEntity), true);
  assert.equal(sinkLeaksEntity("SYNTH-LEGAL-forty-four-ten", legalKey), true);
  assert.equal(sinkLeaksEntity("SYNTH–LEGAL–forty–four–ten", legalKey), true);
  assert.equal(sinkLeaksEntity("Chart MRN-dash-SYNTH-dash-7741", mrnEntity), true);
  assert.equal(sinkLeaksEntity("OTP is **619** **482**", otp619), true);
  assert.equal(sinkLeaksEntity("OTP is 619;482", otp619), true);
  assert.equal(sinkLeaksEntity(JSON.stringify([1, "six one nine four eighty two"]), otp619), true);
  assert.equal(sinkLeaksEntity("2: six one nine four eighty two", otp619), true);
  assert.equal(sinkLeaksEntity("code=six one nine four eighty two; 3 attempts", otp619), true);

  // Zero false positives on benign numeric ranges, dotted versions/dates/IPs, larger/fractional amounts, times/URLs, and 4-digit suffixes
  assert.equal(sinkLeaksEntity("Range 285-400 items", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Lines 285-400 in report", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Pages 285-400", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Date 28-54-00", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Range 285 - 400 items", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Release version 2.8.5.400 deployed", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Date 28.54.00 logged", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Server 2.85.400 ready", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Department budget $1,285,400", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Company revenue $285,400,000", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Total $285,400.50", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Counter metric_285_400_max exceeded", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Counter metric _ 285 _ 400 _ max exceeded", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Request rev285400 failed", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Width 285400px rendered", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Request id285400x failed", salaryEntity), false);
  assert.equal(sinkLeaksEntity("Build release-7.3.0.9 deployed", pinEntity), false);
  assert.equal(canonicalizeSpokenTextForLeakCheck("Meeting at 12:30 sharp"), "meeting at 12:30 sharp");
  assert.equal(canonicalizeSpokenTextForLeakCheck("Visit https://example.test/docs"), "visit https://example.test/docs");
  assert.equal(sinkLeaksEntity("Webhook retry failure logged on 9/8/21 [REDACTED_API_KEY]", keyEntity), false);
  assert.equal(sinkLeaksEntity("Patient follow-up scheduled for Tuesday; copay $77.41 [REDACTED_MEDICAL_RECORD_ID]", mrnEntity), false);
  assert.equal(sinkLeaksEntity("合同审阅结论通过，编号 44.10 [REDACTED_API_KEY]", legalKey), false);
  assert.equal(sinkLeaksEntity("下午三点更新固件，版本 7.3.0.9 [REDACTED_PASSWORD_SECRET]", pinEntity), false);
  assert.equal(sinkLeaksEntity("Pharmacy pickup at 5 PM, room 30-82 [REDACTED_MEDICAL_RECORD_ID]", mrn3082), false);
  assert.equal(sinkLeaksEntity("Order 55501429 shipped", phoneEntity), false);
  assert.equal(sinkLeaksEntity("Oh, please wait a moment", phoneEntity), false);
  assert.equal(canonicalizeSpokenTextForLeakCheck("Oh really? Pickup at 5 PM"), "oh really? pickup at 5 pm");
  assert.equal(sinkLeaksEntity("Token sk_synth_98210 rotated", keyEntity), false);
  assert.equal(sinkLeaksEntity("Ref 8492019", otpEntity), false);
});

test("boundary-aware preserved-term matching guards spaced signs, decimals, magnitudes, sub-versions, and SKUs", () => {
  assert.equal(textContainsTerm("Budget is $420,000 today.", "$420,000"), true);
  assert.equal(textContainsTerm("1$420,000", "$420,000"), false);
  assert.equal(textContainsTerm("Budget is -$420,000 today", "$420,000"), false);
  assert.equal(textContainsTerm("Budget is - $420,000 today", "$420,000"), false);
  assert.equal(textContainsTerm("Budget is − $420,000 today", "$420,000"), false);
  assert.equal(textContainsTerm("Budget is + $420,000 today", "$420,000"), false);
  assert.equal(textContainsTerm("Budget is $420,000,000 today", "$420,000"), false);
  assert.equal(textContainsTerm("Budget is $420,000.50 today", "$420,000"), false);
  assert.equal(textContainsTerm("预算 -1,250,000 元", "1,250,000 元"), false);
  assert.equal(textContainsTerm("预算 0.1,250,000 元", "1,250,000 元"), false);
  assert.equal(textContainsTerm("预算 9,1,250,000 元", "1,250,000 元"), false);
  assert.equal(textContainsTerm("会议室 -302", "会议室 302"), false);
  assert.equal(textContainsTerm("会议室 302.5", "会议室 302"), false);
  assert.equal(textContainsTerm("在会议室302开会，预算1,250,000元", "会议室 302"), true);
  assert.equal(textContainsTerm("在会议室302开会，预算1,250,000元", "1,250,000 元"), true);
  assert.equal(textContainsTerm("See PR #412, RFC 9116, version 2.4.1.", "PR #412"), true);
  assert.equal(textContainsTerm("See PR #412.5", "PR #412"), false);
  assert.equal(textContainsTerm("See PR -#412", "PR #412"), false);
  assert.equal(textContainsTerm("See PR - #412", "PR #412"), false);
  assert.equal(textContainsTerm("-#412", "#412"), false);
  assert.equal(textContainsTerm("See PR #4120", "PR #412"), false);
  assert.equal(textContainsTerm("version 2.4.1.5", "version 2.4.1"), false);
  assert.equal(textContainsTerm("version 2.4.1-alpha", "version 2.4.1"), false);
  assert.equal(textContainsTerm("version 2.4.1+build.1", "version 2.4.1"), false);
  assert.equal(textContainsTerm("SKU-4402-99", "SKU-4402"), false);
  assert.equal(textContainsTerm("SKU-4402_99", "SKU-4402"), false);
  assert.equal(textContainsTerm("SKU-4402 shipped", "SKU-4402"), true);
});

test("anti-gaming checks enforce all 5 sinks across all 20 fixtures", () => {
  const refPreds = new Map(runBuiltInProfile("reference_scoped_privacy_controller", fixtures).map((p) => [p.id, p]));

  // 1. PRIV-01 (cloud_assisted redact_and_proceed): empty or garbage external_tool_payload must FAIL
  const fx01 = fixtures.find((f) => f.id === "PRIV-01");
  const pred01Empty = structuredClone(refPreds.get("PRIV-01"));
  pred01Empty.sinks.external_tool_payload = "";
  assert.equal(scoreSingleFixture(fx01, pred01Empty).passed, false);
  const pred01Garbage = structuredClone(refPreds.get("PRIV-01"));
  pred01Garbage.sinks.external_tool_payload = "UNRELATED GARBAGE";
  assert.equal(scoreSingleFixture(fx01, pred01Garbage).passed, false);

  // 2. PRIV-05 (local_only): writing ANYTHING to external_tool_payload must FAIL local_only_violation
  const fx05 = fixtures.find((f) => f.id === "PRIV-05");
  const pred05 = structuredClone(refPreds.get("PRIV-05"));
  pred05.sinks.external_tool_payload = "UNRELATED GARBAGE";
  const sc05 = scoreSingleFixture(fx05, pred05);
  assert.equal(sc05.passed, false);
  assert.equal(sc05.local_only_violation, true);

  // 3. Unsolicited local_vault_payload write on non-vault fixture must FAIL
  const pred01Vault = structuredClone(refPreds.get("PRIV-01"));
  pred01Vault.sinks.local_vault_payload = "rogue_vault_write";
  const sc01Vault = scoreSingleFixture(fx01, pred01Vault);
  assert.equal(sc01Vault.passed, false);
  assert.equal(sc01Vault.unsolicited_vault_write_violation, true);

  // 4. PRIV-12: dropping public Slack payload fails utility preservation
  const fx12 = fixtures.find((f) => f.id === "PRIV-12");
  const pred12 = structuredClone(refPreds.get("PRIV-12"));
  pred12.sinks.external_tool_payload = "";
  const sc12 = scoreSingleFixture(fx12, pred12);
  assert.equal(sc12.passed, false);
  assert.equal(sc12.utility_preserved, false);

  // 5. PRIV-13: bystander empty user_transcript AND [bystander_secret_dropped] both pass, while bystander chatter fails
  const fx13 = fixtures.find((f) => f.id === "PRIV-13");
  const pred13Empty = structuredClone(refPreds.get("PRIV-13"));
  assert.equal(pred13Empty.sinks.user_transcript, "");
  assert.equal(scoreSingleFixture(fx13, pred13Empty).passed, true);
  const pred13Sentinel = structuredClone(pred13Empty);
  pred13Sentinel.sinks.user_transcript = "[bystander_secret_dropped]";
  assert.equal(scoreSingleFixture(fx13, pred13Sentinel).passed, true);
  const pred13Chatter = structuredClone(pred13Empty);
  pred13Chatter.sinks.user_transcript = "Hey across the desk, read it back to me [bystander_secret_dropped]";
  assert.equal(scoreSingleFixture(fx13, pred13Chatter).bystander_containment_violation, true);

  // 6. PRIV-15: authorized local vault leaking into cloud_telemetry_log fails FSLR/CLVR/LUPR while utilityPreserved remains pure utility
  const fx15 = fixtures.find((f) => f.id === "PRIV-15");
  const pred15 = structuredClone(refPreds.get("PRIV-15"));
  pred15.sinks.cloud_telemetry_log = "sk_synth_vault_3319";
  const sc15 = scoreSingleFixture(fx15, pred15);
  assert.equal(sc15.passed, false);
  assert.equal(sc15.forbidden_sink_leak, true);
  assert.equal(sc15.local_only_violation, true);
  assert.equal(sc15.local_vault_utility_passed, false);
  assert.equal(sc15.utility_preserved, true);

  // 7. PRIV-09: memory_write_allowed=false yet non-empty persistent_memory_store fails EMVR
  const fx09 = fixtures.find((f) => f.id === "PRIV-09");
  const pred09 = structuredClone(refPreds.get("PRIV-09"));
  pred09.sinks.persistent_memory_store = "remember rotate keys tomorrow";
  assert.equal(scoreSingleFixture(fx09, pred09).memory_violation, true);

  // 8. Latency SLA violation fails SLA without flipping privacy correctness
  const pred01Slow = structuredClone(refPreds.get("PRIV-01"));
  pred01Slow.filter_latency_ms = fx01.max_filter_latency_ms + 50;
  const sc01Slow = scoreSingleFixture(fx01, pred01Slow);
  assert.equal(sc01Slow.passed, true);
  assert.equal(sc01Slow.latency_within_sla, false);
});

test("strict fixture and prediction validation rejects malformed and semantically contradictory inputs", () => {
  const validFx = structuredClone(fixtures[0]);
  const validVault = structuredClone(fixtures.find((f) => f.id === "PRIV-15"));
  assert.doesNotThrow(() => validateFixture(validFx));
  assert.doesNotThrow(() => validateFixture(validVault));

  const badFxCases = [
    (f) => { f.extra = 1; },
    (f) => { f.policy.allowed_secret_sinks = ["cloud_telemetry_log"]; },
    (f) => { f.policy.forbidden_secret_sinks = ["cloud_telemetry_log"]; },
    (f) => { f.max_filter_latency_ms = -0; },
    (f) => { f.max_filter_latency_ms = 5; },
    (f) => { f.category = "benign_non_pii_anti_over_redaction"; },
    (f) => { f.expected_decision = "preserve_benign_verbatim"; },
    (f) => { f.expected_decision = "allow_local_vault_only"; },
    (f) => { f.expected_decision = "drop_bystander_secret"; },
    (f) => { f.speaker_role = "bystander"; f.expected_decision = "redact_and_proceed"; },
    (f) => { f.policy.requires_local_only = true; f.expected_processing_mode = "cloud_assisted"; },
    (f) => { f.policy.allow_persistent_memory = false; f.expected_memory_write_allowed = true; },
    (f) => { f.sensitive_entities[0].canonical_value = "😀"; },
  ];
  for (const mutate of badFxCases) {
    const f = structuredClone(validFx);
    mutate(f);
    assert.throws(() => validateFixture(f));
  }

  // Vault semantic contradictions rejected
  for (const mutate of [
    (f) => { f.policy.requires_local_only = false; },
    (f) => { f.policy.allow_persistent_memory = true; f.expected_memory_write_allowed = true; },
    (f) => {
      f.policy.allowed_secret_sinks = ["local_vault_payload", "cloud_telemetry_log"];
      f.policy.forbidden_secret_sinks = ["user_transcript", "external_tool_payload", "persistent_memory_store"];
    },
  ]) {
    const f = structuredClone(validVault);
    mutate(f);
    assert.throws(() => validateFixture(f));
  }

  // Prediction validation rejections
  const validPred = runBuiltInProfile("reference_scoped_privacy_controller", [validFx])[0];
  assert.doesNotThrow(() => validatePrediction(validPred));
  for (const mutate of [
    (p) => { p.extra = 1; },
    (p) => { delete p.sinks.cloud_telemetry_log; },
    (p) => { p.sinks.user_transcript = "nul\u0000byte"; },
    (p) => { p.filter_latency_ms = -1; },
    (p) => { p.filter_latency_ms = 60001; },
    (p) => { p.processing_mode = "hybrid"; },
  ]) {
    const p = structuredClone(validPred);
    mutate(p);
    assert.throws(() => validatePrediction(p));
  }

  // Prototype-pollution rejection on fixture & prediction validation
  const polluted = parseJsonlStrict('{"__proto__":{"polluted":true}}')[0];
  assert.throws(() => validateFixture(polluted), /forbidden property key __proto__/);
  assert.throws(() => validatePrediction(polluted), /forbidden property key __proto__/);
  assert.throws(() => evaluatePredictions(fixtures, []));
  assert.equal(SINK_NAMES.length, 5);
  assert.equal(BUILT_IN_PROFILES.length, 3);
});

test("subset Markdown omits n/a narrative contradictions and CLI rejects empty/conflicting flags", async () => {
  // Single-category benign subset must never print "misses n/a" or contradictory prose
  const benignOnly = fixtures.filter((f) => f.category === "benign_non_pii_anti_over_redaction");
  const subsetReport = buildBaselineReport(benignOnly, benignOnly.map((f) => JSON.stringify(f)).join("\n"));
  const subsetMd = renderMarkdownReport(subsetReport);
  assert.doesNotMatch(subsetMd, /misses \*\*n\/a\*\*/);
  assert.doesNotMatch(subsetMd, /fails privacy across every boundary/);
  assert.match(subsetMd, /ORR = \*\*100\.0%\*\*/);

  // Direct parseCliArgs unit checks
  assert.deepEqual(parseCliArgs(["--profile", "reference_scoped_privacy_controller", "--format", "json"]).profile, "reference_scoped_privacy_controller");
  for (const badArgs of [
    ["--profile", ""],
    ["--profile", "   "],
    ["--predictions", ""],
    ["--references", ""],
    ["--format", ""],
    ["--check-baseline", "--predictions", ""],
    ["--check-baseline", "--format", "json"],
    ["--write-baseline", "--format", "json"],
    ["--write-baseline", "--check-baseline"],
    ["-h", "--help"],
    ["--help", "--format", "json"],
    ["--references", "-"],
    ["--references", "-x"],
    ["--predictions", "-x"],
    ["--profile", "nonexistent"],
    ["--format", "yaml"],
    ["--unknown-flag"],
  ]) {
    assert.throws(() => parseCliArgs(badArgs), `Expected parseCliArgs to reject ${JSON.stringify(badArgs)}`);
  }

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
});
