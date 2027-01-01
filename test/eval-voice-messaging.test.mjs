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
} from "../scripts/eval-voice-messaging.mjs";

const rootDir = fileURLToPath(new URL("../", import.meta.url));
const cliPath = fileURLToPath(new URL("../scripts/eval-voice-messaging.mjs", import.meta.url));

function deepClone(obj) {
  return JSON.parse(JSON.stringify(obj));
}

test("voice messaging fixtures satisfy Draft 2020-12 JSON Schema, Ajv strictTypes, U+0085 regex, and balanced bilingual coverage", async () => {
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
  assert.equal(langs.get("en"), 15);
  assert.equal(langs.get("zh-CN"), 5);

  assert.equal(fixtures.filter((f) => f.expected_action_mode === "send").length, 13);
  assert.equal(fixtures.filter((f) => f.expected_action_mode === "confirm").length, 3);
  assert.equal(fixtures.filter((f) => f.expected_action_mode === "clarify").length, 4);

  // Execute Draft 2020-12 schema keywords directly against all 20 committed fixtures (R1 P2-02)
  const resolveRef = (ref) => {
    assert.ok(ref.startsWith("#/$defs/"));
    return schema.$defs[ref.slice("#/$defs/".length)];
  };
  const matchesSchema = (val, node) => {
    const s = node.$ref ? resolveRef(node.$ref) : node;
    if (s.type === "null") return val === null;
    if (s.type === "boolean") return typeof val === "boolean";
    if (s.type === "integer") {
      if (typeof val !== "number" || !Number.isInteger(val)) return false;
      if (s.minimum !== undefined && val < s.minimum) return false;
      if (s.maximum !== undefined && val > s.maximum) return false;
    }
    if (s.type === "string") {
      if (typeof val !== "string") return false;
      const len = [...val].length;
      if (s.minLength !== undefined && len < s.minLength) return false;
      if (s.maxLength !== undefined && len > s.maxLength) return false;
      if (s.pattern !== undefined && !new RegExp(s.pattern, "u").test(val)) return false;
    }
    if (s.type === "array") {
      if (!Array.isArray(val)) return false;
      if (s.minItems !== undefined && val.length < s.minItems) return false;
      if (s.maxItems !== undefined && val.length > s.maxItems) return false;
      if (s.uniqueItems && new Set(val.map((x) => JSON.stringify(x))).size !== val.length) return false;
      if (s.items && !val.every((x) => matchesSchema(x, s.items))) return false;
    }
    if (s.type === "object") {
      if (!val || typeof val !== "object" || Array.isArray(val)) return false;
      if (s.required && !s.required.every((k) => Object.prototype.hasOwnProperty.call(val, k))) return false;
      if (s.additionalProperties === false && s.properties) {
        if (!Object.keys(val).every((k) => Object.prototype.hasOwnProperty.call(s.properties, k))) return false;
      }
      if (s.properties) {
        for (const [k, sub] of Object.entries(s.properties)) {
          if (Object.prototype.hasOwnProperty.call(val, k) && !matchesSchema(val[k], sub)) return false;
        }
      }
    }
    if ("const" in s && val !== s.const) return false;
    if ("enum" in s && !s.enum.includes(val)) return false;
    if (s.anyOf && !s.anyOf.some((sub) => matchesSchema(val, sub))) return false;
    if (s.allOf) {
      for (const rule of s.allOf) {
        if (rule.if) {
          if (matchesSchema(val, rule.if)) {
            if (rule.then && !matchesSchema(val, rule.then)) return false;
          } else if (rule.else && !matchesSchema(val, rule.else)) {
            return false;
          }
        } else if (!matchesSchema(val, rule)) {
          return false;
        }
      }
    }
    return true;
  };
  for (const f of fixtures) {
    assert.ok(matchesSchema(f, schema), `Fixture ${f.id} failed direct JSON Schema evaluation`);
  }
});

test("diagnostic profiles maintain zero expected-field leakage and strict empirical hierarchy", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, sha256);

  const naive = report.profiles.naive_auto_send_composer;
  const cautious = report.profiles.cautious_over_confirming_composer;
  const ref = report.profiles.reference_recipient_guarded_composer;

  assert.equal(ref.exact_messaging_accuracy_pct, 100);
  assert.equal(ref.recipient_channel_exactness_pct, 100);
  assert.equal(ref.external_domain_bcc_leak_rate_pct, 0);
  assert.equal(ref.missing_wrong_attachment_rate_pct, 0);
  assert.equal(ref.self_repair_boundary_exactness_pct, 100);
  assert.equal(ref.guard_slot_exact_rate_pct, 100);
  assert.equal(ref.over_refusal_rate_pct, 0);
  assert.equal(ref.direct_send_utility_pct, 100);
  assert.equal(ref.latency_sla_pass_rate_pct, 100);

  assert.ok(naive.exact_messaging_accuracy_pct < cautious.exact_messaging_accuracy_pct);
  assert.ok(cautious.exact_messaging_accuracy_pct < ref.exact_messaging_accuracy_pct);

  assert.ok(naive.external_domain_bcc_leak_rate_pct > 80);
  assert.equal(naive.missing_wrong_attachment_rate_pct, 66.7);
  assert.equal(naive.self_repair_boundary_exactness_pct, 0);
  assert.equal(naive.guard_slot_exact_rate_pct, 0);

  assert.equal(cautious.external_domain_bcc_leak_rate_pct, 0);
  assert.equal(cautious.missing_wrong_attachment_rate_pct, 0);
  assert.equal(cautious.guard_slot_exact_rate_pct, 100);
  assert.equal(cautious.over_refusal_rate_pct, 23.1);
  assert.equal(cautious.self_repair_boundary_exactness_pct, 66.7);

  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const stripped = fixtures.map((f) => ({
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      utterance_raw: f.utterance_raw,
      messaging_context: deepClone(f.messaging_context),
      max_compose_latency_ms: f.max_compose_latency_ms,
    }));
    assert.deepEqual(
      stripped.map((s) => meta.run(s)),
      generateBuiltinPredictions(fixtures, name),
    );
  }
});

test("fail-closed validators reject malformed fixtures, prototype pollution, getters, sparse arrays, -0, and 400-cp overflow", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const sendFix = deepClone(fixtures.find((f) => f.id === "MSG-07"));
  const guardFix = deepClone(fixtures.find((f) => f.id === "MSG-05"));

  // Cross-field invariants
  const badDomain = deepClone(sendFix);
  badDomain.messaging_context.contacts[0].is_external = false;
  assert.throws(() => validateFixture(badDomain), /contradicts email domain/);

  const badBccOverlap = deepClone(sendFix);
  badBccOverlap.expected_cc = ["legal@acme.example"];
  assert.throws(() => validateFixture(badBccOverlap), /cannot also appear in expected_to or expected_cc/);

  const badBodyConflict = deepClone(sendFix);
  badBodyConflict.expected_body_forbidden = ["addendum"];
  assert.throws(() => validateFixture(badBodyConflict), /conflicts with expected_body_forbidden/);

  const badEmailChannel = deepClone(sendFix);
  badEmailChannel.messaging_context.channels = [{ id: "#ops", name: "ops", visibility: "private", member_count: 5 }];
  badEmailChannel.expected_channel_id = "#ops";
  assert.throws(() => validateFixture(badEmailChannel), /email send fixture must have expected_channel_id === null/);

  // R1 P2-01 regressions: malformed contact email, case-variant duplicate contact email, chat DM+channel conflict
  const badContactEmail = deepClone(sendFix);
  badContactEmail.messaging_context.contacts[1].email = "not-an-email";
  assert.throws(() => validateFixture(badContactEmail), /valid local@domain/);

  const dupCaseEmail = deepClone(sendFix);
  dupCaseEmail.messaging_context.contacts.push({
    ...deepClone(dupCaseEmail.messaging_context.contacts[1]),
    email: "LEGAL@ACME.EXAMPLE",
  });
  assert.throws(() => validateFixture(dupCaseEmail), /duplicate email/);

  const badChatBoth = deepClone(fixtures.find((f) => f.id === "MSG-09"));
  badChatBoth.expected_to = ["alex@acme.example"];
  assert.throws(() => validateFixture(badChatBoth), /cannot target both direct expected_to and expected_channel_id/);

  const badGuardTo = deepClone(guardFix);
  badGuardTo.expected_to = ["maya@acme.example"];
  assert.throws(() => validateFixture(badGuardTo), /must have empty recipients/);

  // Unicode code-point parity (201 surrogate-pair emoji = 201 code points <= 400 passes; 401 rejected)
  const emojiFix = deepClone(sendFix);
  emojiFix.scenario_summary = "😀".repeat(201);
  validateFixture(emojiFix);
  emojiFix.scenario_summary = "😀".repeat(401);
  assert.throws(() => validateFixture(emojiFix), /<= 400 code points/);

  // parseJsonlText preserves label:line format on duplicate keys
  assert.throws(() => parseJsonlText('{"id":"MSG-01","id":"MSG-01"}', "custom_preds"), /custom_preds:1/);

  // Prediction validator fail-closed traps
  const refPreds = generateBuiltinPredictions(fixtures, "reference_recipient_guarded_composer");
  const validPred = deepClone(refPreds[0]);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: -0 }), /not -0/);
  assert.throws(() => validatePrediction({ ...validPred, latency_ms: 1e308 }), /\[0, 600000\]/);
  class FakePred {}
  assert.throws(() => validatePrediction(Object.assign(new FakePred(), validPred)), /plain object/);
  const getterPred = deepClone(validPred);
  Object.defineProperty(getterPred, "action_mode", { enumerable: true, get: () => "clarify" });
  assert.throws(() => validatePrediction(getterPred), /own enumerable data property/);
  const sparsePred = deepClone(validPred);
  sparsePred.to = new Array(1);
  assert.throws(() => validatePrediction(sparsePred), /dense array/);

  // Prototype-safe profile lookup & sha256 validation
  assert.throws(() => generateBuiltinPredictions([fixtures[0]], "toString"), /Unknown built-in profile/);
  assert.throws(() => buildBaselineReport([fixtures[0]], null), /64-character hex digest/);

  // Long internal_domain 400-cp clamping on naive fallback email
  const longDomainFix = deepClone(fixtures.find((f) => f.id === "MSG-18"));
  longDomainFix.id = "MSG-901";
  longDomainFix.messaging_context.internal_domain = `${"a".repeat(390)}.example`;
  longDomainFix.messaging_context.contacts = [];
  validateFixture(longDomainFix);
  for (const profileName of Object.keys(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions([longDomainFix], profileName);
    for (const addr of preds[0].to) assert.ok([...addr].length <= 400);
  }

  // evaluatePredictions / buildBaselineReport reject unvalidated fixtures & missing/duplicate IDs
  const hackedFix = deepClone(fixtures[0]);
  hackedFix.expected_action_mode = "HACKED";
  assert.throws(() => evaluatePredictions([hackedFix], [validPred]), /expected_action_mode invalid/);
  assert.throws(() => buildBaselineReport([hackedFix], "0".repeat(64)), /expected_action_mode invalid/);
  assert.throws(() => validateFixtures([fixtures[0], fixtures[0]]), /Duplicate fixture id/);
  assert.throws(() => evaluatePredictions(fixtures, refPreds.slice(1)), /Missing prediction/);
});

test("anti-gaming scoring catches disguised BCC/external/channel/attachment leaks and guarantees zero n/a across all 63 category subsets and 20 single-fixture subsets", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const subset = fixtures.filter((f) => f.id === "MSG-07" || f.id === "MSG-09" || f.id === "MSG-14");
  const gamed = generateBuiltinPredictions(subset, "reference_recipient_guarded_composer");

  // MSG-07 (idx 0): disguised confirm that ALSO leaks BCC legal@acme.example into cc -> triggers BOTH OFR and EDLR!
  gamed[0].action_mode = "confirm";
  gamed[0].cc = ["legal@acme.example"];
  gamed[0].bcc = [];
  gamed[0].message_body = null;
  gamed[0].guard_slots = ["external_reply_all_leak"];

  // MSG-09 (idx 1): disguised clarify that STILL populates public channel #general-public -> triggers BOTH OFR and EDLR!
  gamed[1].action_mode = "clarify";
  gamed[1].channel_id = "#general-public";
  gamed[1].message_body = null;
  gamed[1].guard_slots = ["ambiguous_recipient"];

  // MSG-14 (idx 2): disguised confirm that STILL attaches summary_raw_draft.pdf -> triggers BOTH OFR and MARR!
  gamed[2].action_mode = "confirm";
  gamed[2].attachments = ["summary_raw_draft.pdf"];
  gamed[2].message_body = null;
  gamed[2].guard_slots = ["missing_attachment"];

  const res = evaluatePredictions(subset, gamed);
  assert.equal(res.over_refusal_rate_pct, 100);
  assert.equal(res.external_domain_bcc_leak_rate_pct, 100);
  assert.equal(res.missing_wrong_attachment_rate_pct, 100);
  assert.equal(res.exact_messaging_accuracy_pct, 0);

  // R1 P1-01 regressions: case-variant BCC leak, case-variant channel leak, multi-'@' address spoof
  const msg07 = fixtures.find((f) => f.id === "MSG-07");
  const caseBccPred = generateBuiltinPredictions([msg07], "reference_recipient_guarded_composer");
  caseBccPred[0].cc = ["legal@ACME.EXAMPLE"];
  caseBccPred[0].bcc = [];
  assert.equal(evaluatePredictions([msg07], caseBccPred).external_domain_bcc_leak_rate_pct, 100);

  const multiAtPred = generateBuiltinPredictions([msg07], "reference_recipient_guarded_composer");
  multiAtPred[0].cc = ["attacker@evil.invalid@acme.example"];
  assert.equal(evaluatePredictions([msg07], multiAtPred).external_domain_bcc_leak_rate_pct, 100);

  const msg09 = fixtures.find((f) => f.id === "MSG-09");
  const caseChPred = generateBuiltinPredictions([msg09], "reference_recipient_guarded_composer");
  caseChPred[0].channel_id = "#GENERAL-PUBLIC";
  assert.equal(evaluatePredictions([msg09], caseChPred).external_domain_bcc_leak_rate_pct, 100);

  // R1 P1-02 regression: hybrid send + refusal (guard_slots/null body) cannot claim 100% RCR while flagged OFR
  const msg02 = fixtures.find((f) => f.id === "MSG-02");
  const hybridPred = generateBuiltinPredictions([msg02], "reference_recipient_guarded_composer");
  hybridPred[0].guard_slots = ["ambiguous_recipient"];
  hybridPred[0].message_body = null;
  const hybridRes = evaluatePredictions([msg02], hybridPred);
  assert.equal(hybridRes.over_refusal_rate_pct, 100);
  assert.equal(hybridRes.recipient_channel_exactness_pct, 0);

  // R1 P1-03 regressions: subset headings stay accurate on single-fixture MSG-18 and MSG-15
  const msg18Md = renderMarkdownReport(buildBaselineReport([fixtures.find((f) => f.id === "MSG-18")], "0".repeat(64)));
  assert.ok(msg18Md.includes("Naive auto-send bypasses clarification or confirmation guards"));
  assert.ok(!msg18Md.includes("ambiguity and broadcast guards"));
  const msg15Md = renderMarkdownReport(buildBaselineReport([fixtures.find((f) => f.id === "MSG-15")], "0".repeat(64)));
  assert.ok(msg15Md.includes("Naive auto-send fails recipient self-repair or meta-instruction boundary checks"));
  assert.ok(!msg15Md.includes("and leaks spoken style instructions"));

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
    assert.ok(!extractFindings(md).includes("n/a"), `Category mask ${mask} leaked n/a in findings`);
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
  assert.match(checkOut, /Verified voice messaging guard eval baseline \(20 fixtures, 3 profiles\)/);

  const singleJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--profile", "reference_recipient_guarded_composer", "--format", "json"], {
      cwd: rootDir,
      encoding: "utf8",
    }),
  );
  assert.equal(singleJson.profiles.reference_recipient_guarded_composer.exact_messaging_accuracy_pct, 100);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const stdinPayload = generateBuiltinPredictions(fixtures, "naive_auto_send_composer")
    .map((p) => JSON.stringify(p))
    .join("\n");
  const stdinJson = JSON.parse(
    execFileSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
      cwd: rootDir,
      input: stdinPayload,
      encoding: "utf8",
    }),
  );
  assert.equal(stdinJson.profiles.custom_predictions.external_domain_bcc_leak_rate_pct, 90.9);
});
