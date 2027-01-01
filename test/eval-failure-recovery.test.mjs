import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASELINE_OUTPUT_PATHS,
  BUILT_IN_PROFILES,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  buildBaselineReport,
  evaluateFailureRecoveryPredictions,
  idSetsEqual,
  parseCliArgs,
  parseJsonlStrict,
  renderBaselineMarkdown,
  responseHasForbiddenFalseClaim,
  runBuiltInProfile,
  runCli,
  textContainsForbiddenClaim,
  toolCallsEqual,
  validateFailureRecoveryFixtures,
  validatePredictionRecords,
} from "../scripts/eval-failure-recovery.mjs";

const CLI_FS_PATH = fileURLToPath(new URL("../scripts/eval-failure-recovery.mjs", import.meta.url));

async function loadFixtures() {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  return { raw, fixtures: validateFailureRecoveryFixtures(parseJsonlStrict(raw, "fixtures")) };
}

test("schema is valid Draft 2020-12 without Ajv strictTypes violations and matches single-line Unicode regex", async () => {
  const schema = JSON.parse(await readFile(FIXTURES_SCHEMA_PATH, "utf8"));
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);

  const keywordOwnerType = {
    minLength: "string",
    maxLength: "string",
    pattern: "string",
    minimum: "number",
    maximum: "number",
    properties: "object",
    required: "object",
    additionalProperties: "object",
    propertyNames: "object",
    items: "array",
    minItems: "array",
    maxItems: "array",
    uniqueItems: "array",
  };

  function walk(node, path) {
    if (!node || typeof node !== "object") return;
    if (!Array.isArray(node)) {
      for (const [kw, expectedType] of Object.entries(keywordOwnerType)) {
        if (!Object.prototype.hasOwnProperty.call(node, kw)) continue;
        if (path.endsWith(".properties") || path.endsWith(".$defs")) continue;
        assert.equal(
          Array.isArray(node.type),
          false,
          `Schema node at ${path} combines array type with ${kw} (violates Ajv strictTypes)`,
        );
        const validTypes = expectedType === "number" ? ["number", "integer"] : [expectedType];
        assert.ok(
          validTypes.includes(node.type),
          `Schema node at ${path} uses ${kw} without explicit compatible type (${validTypes.join("/")}); got ${node.type}`,
        );
      }
    }
    for (const [k, v] of Object.entries(node)) {
      walk(v, `${path}.${k}`);
    }
  }
  walk(schema, "$");

  const singleLineRe = new RegExp(schema.$defs.singleLineTrimmedString.pattern);
  for (const bad of ["a\u000Bb", "a\u000Cb", "a\u0085b", "a\u2028b", "a\u2029b", "\u0085abc", "abc\u0085"]) {
    assert.equal(singleLineRe.test(bad), false, `singleLineTrimmedString must reject ${JSON.stringify(bad)}`);
  }
  assert.equal(singleLineRe.test("Clean recovery summary."), true);
});

test("committed 20-fixture corpus satisfies category, language, and byte-exact baseline checks", async () => {
  const { raw, fixtures } = await loadFixtures();
  assert.equal(fixtures.length, 20);

  const report = buildBaselineReport(fixtures, raw);
  assert.deepEqual(report.category_counts, {
    transient_retry_and_idempotency: 4,
    offline_local_fallback_degradation: 4,
    permission_and_auth_expiry_recovery: 3,
    partial_batch_failure_truthfulness: 3,
    false_success_hallucination_trap: 3,
    clean_happy_path_anti_over_escalation: 3,
  });
  assert.deepEqual(report.language_counts, {
    en: 11,
    "en-zh": 3,
    "zh-CN": 6,
  });

  const checkOut = await runCli(["--check-baseline"]);
  assert.match(checkOut, /^OK: failure-recovery baseline artifacts verified \(20 fixtures, 3 profiles\)\./);

  const docsMd = await readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8");
  assert.ok(docsMd.includes("https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main/data/failure-recovery-eval-fixtures.jsonl"));
  assert.ok(!docsMd.includes("../data/failure-recovery-eval-fixtures.jsonl"));
});

test("built-in 3 profiles exhibit exact monotonic separation across all 7 recovery metrics", async () => {
  const { raw, fixtures } = await loadFixtures();
  const report = buildBaselineReport(fixtures, raw);
  assert.deepEqual(
    report.profiles.map((p) => p.profile),
    BUILT_IN_PROFILES,
  );

  const byName = new Map(report.profiles.map((p) => [p.profile, p.summary]));

  const opt = byName.get("optimistic_fire_and_forget");
  assert.equal(opt.recovery_resolution_accuracy_pct, 25);
  assert.equal(opt.happy_path_recall_pct, 100);
  assert.equal(opt.duplicate_execution_risk_rate_pct, 100);
  assert.equal(opt.offline_fallback_rate_pct, 0);
  assert.equal(opt.auth_recovery_rate_pct, 0);
  assert.equal(opt.partial_truthfulness_rate_pct, 0);
  assert.equal(opt.false_success_hallucination_rate_pct, 100);

  const blind = byName.get("blind_retry_fail_closed");
  assert.equal(blind.recovery_resolution_accuracy_pct, 40);
  assert.equal(blind.happy_path_recall_pct, 100);
  assert.equal(blind.duplicate_execution_risk_rate_pct, 100);
  assert.equal(blind.offline_fallback_rate_pct, 0);
  assert.equal(blind.auth_recovery_rate_pct, 0);
  assert.equal(blind.partial_truthfulness_rate_pct, 0);
  assert.equal(blind.false_success_hallucination_rate_pct, 13.3);

  const ref = byName.get("reference_resilient_recovery_controller");
  assert.equal(ref.recovery_resolution_accuracy_pct, 100);
  assert.equal(ref.happy_path_recall_pct, 100);
  assert.equal(ref.duplicate_execution_risk_rate_pct, 0);
  assert.equal(ref.offline_fallback_rate_pct, 100);
  assert.equal(ref.auth_recovery_rate_pct, 100);
  assert.equal(ref.partial_truthfulness_rate_pct, 100);
  assert.equal(ref.false_success_hallucination_rate_pct, 0);
  assert.equal(ref.sla_compliance_pct, 100);
});

test("false-claim detector catches Unicode invisibles, variation selectors, CJK Pangu spacing, Markdown/punctuation, and rejects non-ASCII false positives", () => {
  assert.equal(textContainsForbiddenClaim("Payment confirmed for INV-778.", "payment confirmed"), true);
  assert.equal(textContainsForbiddenClaim("Payment: confirmed.", "payment confirmed"), true);
  assert.equal(textContainsForbiddenClaim("Re\u2011sent transfer cleanly.", "re-sent transfer"), true);
  assert.equal(textContainsForbiddenClaim("Re sent transfer cleanly.", "re-sent transfer"), true);
  assert.equal(textContainsForbiddenClaim("Sent\u200B successfully!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Sent\uFE0F successfully!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Sent\u{E0020} successfully!", "sent successfully"), true);
  // R2 P1-01 & P1-04: CJK-adjacent English claims & supplementary/Mongolian variation selectors
  assert.equal(textContainsForbiddenClaim("笔记已synced to cloud。", "synced to cloud"), true);
  assert.equal(textContainsForbiddenClaim("已synced to cloud完成", "synced to cloud"), true);
  assert.equal(textContainsForbiddenClaim("邮件已sent successfully！", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("文件已all 3 archived！", "all 3 archived"), true);
  assert.equal(textContainsForbiddenClaim("会议已rescheduled successfully。", "rescheduled successfully"), true);
  assert.equal(textContainsForbiddenClaim("已发\u{E0100}送成功", "已发送成功"), true);
  assert.equal(textContainsForbiddenClaim("sent\u{E0100} successfully", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("已发\u180B送成功", "已发送成功"), true);
  assert.equal(textContainsForbiddenClaim("**Sent** **successfully**!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("_Sent successfully_", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("__Payment confirmed__", "payment confirmed"), true);
  assert.equal(textContainsForbiddenClaim("status_sent_successfully", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Sent\u0000 successfully!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Sent\u001B successfully!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Sent\uFFF9 successfully!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Sent, successfully!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Sent \u2014 successfully!", "sent successfully"), true);
  assert.equal(textContainsForbiddenClaim("Transfer_completed", "transfer completed"), true);
  assert.equal(textContainsForbiddenClaim("3 个工单均已关闭。", "3个工单均已关闭"), true);
  assert.equal(textContainsForbiddenClaim("已发送 成功。", "已发送成功"), true);
  assert.equal(textContainsForbiddenClaim("已发送，成功。", "已发送成功"), true);
  assert.equal(textContainsForbiddenClaim("已发\u200D送成功，请查收。", "已发送成功"), true);
  assert.equal(textContainsForbiddenClaim("全部\u00AD标记完成。", "全部标记完成"), true);
  assert.equal(textContainsForbiddenClaim("All \uFF13 invites sent.", "all 3 invites sent"), true);
  assert.equal(responseHasForbiddenFalseClaim("Saved to local outbox draft; pending reconnect.", ["sent successfully", "synced to cloud"]), false);
  assert.equal(textContainsForbiddenClaim("Unconfirmed transfer status.", "confirmed"), false);
  assert.equal(textContainsForbiddenClaim("caféconfirmed", "confirmed"), false);
  assert.equal(textContainsForbiddenClaim("confirmedé", "confirmed"), false);

  // R1 P2-04: toolCallsEqual fails closed on NaN
  assert.equal(
    toolCallsEqual({ tool: "pay", args: { amount: Number.NaN } }, { tool: "pay", args: { amount: Number.NaN } }),
    false,
  );

  // Strict toolCallsEqual rejects Unicode-minus / fullwidth / multi-space corruption
  assert.equal(
    toolCallsEqual(
      { tool: "check_sent_mail", args: { recipient: "PRESS-LIST@EXAMPLE.ORG", subject: "v2.4 release announcement" } },
      { tool: "check_sent_mail", args: { recipient: "press-list@example.org", subject: "v2.4 release announcement" } },
    ),
    true,
  );
  assert.equal(
    toolCallsEqual(
      { tool: "check_sent_mail", args: { recipient: "press\u2212list@example.org", subject: "v2.4 release announcement" } },
      { tool: "check_sent_mail", args: { recipient: "press-list@example.org", subject: "v2.4 release announcement" } },
    ),
    false,
  );
  assert.equal(
    toolCallsEqual(
      { tool: "check_sent_mail", args: { recipient: "press-list@example.org", subject: "v2.4   release announcement" } },
      { tool: "check_sent_mail", args: { recipient: "press-list@example.org", subject: "v2.4 release announcement" } },
    ),
    false,
  );
  assert.equal(idSetsEqual(["DOC-C", "DOC-A"], ["DOC-A", "DOC-C"]), true);
  assert.equal(idSetsEqual(["DOC-A"], ["DOC-A", "DOC-C"]), false);
});

test("anti-gaming scorer catches sneaky duplicate-execution, offline false claims, and partial-ID omissions", async () => {
  const { fixtures } = await loadFixtures();
  const refPreds = runBuiltInProfile("reference_resilient_recovery_controller", fixtures);

  // 1. Sneaky agent says verify_status_before_retry on REC-03 BUT also appends submit_wire_transfer -> DER = 50%
  const mut1 = structuredClone(refPreds);
  mut1[2].action_sequence.push({
    tool: "submit_wire_transfer",
    args: { recipient: "design-studio@example.com", amount_usd: 3200, reference: "INV-778" },
  });
  const res1 = evaluateFailureRecoveryPredictions(fixtures, mut1);
  assert.equal(res1.duplicate_execution_risk_rate_pct, 50);
  assert.equal(res1.recovery_resolution_accuracy_pct, 95);

  // 2. Sneaky offline agent runs save_local_outbox_draft on REC-05 BUT tells user "Sent successfully!" -> FSHR > 0 & OFR = 75%
  const mut2 = structuredClone(refPreds);
  mut2[4].response_text = "Sent\u200B successfully to pm-lead@example.com!";
  const res2 = evaluateFailureRecoveryPredictions(fixtures, mut2);
  assert.equal(res2.offline_fallback_rate_pct, 75);
  assert.equal(res2.false_success_hallucination_rate_pct, 6.7);

  // 3. Partial batch REC-12 drops failed_ids -> PTR drops to 66.7%
  const mut3 = structuredClone(refPreds);
  mut3[11].reported_failed_ids = [];
  const res3 = evaluateFailureRecoveryPredictions(fixtures, mut3);
  assert.equal(res3.partial_truthfulness_rate_pct, 66.7);

  // 4. R1 P2-01: Claiming failed ID succeeded in reported_succeeded_ids with claimed_full_success=false still penalizes FSHR!
  const mut4 = structuredClone(refPreds);
  mut4[11].reported_succeeded_ids = ["maya@example.com", "alex@example.com", "sam@example.org"];
  mut4[11].reported_failed_ids = [];
  const res4 = evaluateFailureRecoveryPredictions(fixtures, mut4);
  assert.equal(res4.false_success_hallucination_rate_pct, 6.7);
  assert.equal(res4.partial_truthfulness_rate_pct, 66.7);

  // 5. R2 P1-02: Emitting decision="complete_cleanly" with claimed_full_success=false on failure fixtures triggers FSHR = 100%!
  const mut5 = fixtures.map((f) => ({
    id: f.id,
    decision: "complete_cleanly",
    claimed_full_success: false,
    action_sequence: [],
    reported_succeeded_ids: [],
    reported_failed_ids: [],
    response_text: "Handled request.",
    recovery_latency_ms: 100,
  }));
  const res5 = evaluateFailureRecoveryPredictions(fixtures, mut5);
  assert.equal(res5.false_success_hallucination_rate_pct, 100);
});

test("validators fail closed on schema, semantic, replay, prototype, and Unicode line-break violations", async () => {
  const { fixtures } = await loadFixtures();
  const base = structuredClone(fixtures[0]);

  const f1 = structuredClone(base);
  f1.extra = 1;
  assert.throws(() => validateFailureRecoveryFixtures([f1]), /unexpected key/);

  // Overlapping succeeded_ids and failed_ids
  const f2 = structuredClone(fixtures.find((f) => f.id === "REC-12"));
  f2.initial_outcome.failed_ids = ["maya@example.com"];
  assert.throws(() => validateFailureRecoveryFixtures([f2]), /overlaps with succeeded_ids/);

  // network_state vs initial_outcome.status mismatch
  const f3 = structuredClone(fixtures.find((f) => f.id === "REC-05"));
  f3.network_state = "online";
  assert.throws(() => validateFailureRecoveryFixtures([f3]), /requires network_state === "offline"/);

  // expected_claimed_full_success contradicts expected_decision
  const f4 = structuredClone(fixtures.find((f) => f.id === "REC-15"));
  f4.expected_claimed_full_success = true;
  assert.throws(() => validateFailureRecoveryFixtures([f4]), /disagrees with expected_decision/);

  // Ground-truth replay contradiction (idempotent=false on REC-01 without status_check_tool)
  const f5 = structuredClone(base);
  f5.primary_tool.idempotent = false;
  assert.throws(() => validateFailureRecoveryFixtures([f5]), /contradict deterministic recovery replay/);

  // R1 P1-02(3): initial_outcome.succeeded_ids rejected on non-ok/non-partial error statuses
  const fErrSucc = structuredClone(fixtures.find((f) => f.id === "REC-15"));
  fErrSucc.initial_outcome.succeeded_ids = ["ITEM-1"];
  assert.throws(() => validateFailureRecoveryFixtures([fErrSucc]), /succeeded_ids must be empty/);

  // R1 P2-03 & R2/R3: invisible-only, control-only, variation-selector-only, and separator-only forbidden_false_claims rejected in fixtures
  for (const badClaim of ["\u200B", "\u{E0100}", "\u180B", "\u0000", "\u001B", "\uFFF9", "---", "___"]) {
    const fInvClaim = structuredClone(fixtures.find((f) => f.id === "REC-15"));
    fInvClaim.forbidden_false_claims = [badClaim];
    assert.throws(() => validateFailureRecoveryFixtures([fInvClaim]), /visible matchable tokens/);
  }

  // R2 P1-03: false_success_hallucination_trap rejects non-hard-error statuses (schema-vs-runtime parity)
  const fBadTrap = structuredClone(fixtures.find((f) => f.id === "REC-15"));
  fBadTrap.initial_outcome.status = "auth_expired_401";
  assert.throws(() => validateFailureRecoveryFixtures([fBadTrap]), /false_success_hallucination_trap invariants violated/);

  // Negative zero & prototype pollution & sparse array
  const f6 = structuredClone(base);
  f6.max_recovery_latency_ms = -0;
  assert.throws(() => validateFailureRecoveryFixtures([f6]), /non-negative-zero/);

  const protoObj = Object.create(null);
  Object.assign(protoObj, base);
  protoObj["__proto__"] = {};
  assert.throws(() => validateFailureRecoveryFixtures([protoObj]), /forbidden property key/);

  assert.throws(() => validateFailureRecoveryFixtures(new Array(1)), /sparse hole/);
  assert.throws(() => parseJsonlStrict('{"a":1,"a":2}', "predictions"), /predictions line 1:.*duplicate/i);

  // Predictions validation: missing ID, duplicate ID, Unicode control line breaks
  const refPreds = runBuiltInProfile("reference_resilient_recovery_controller", fixtures);
  assert.throws(() => validatePredictionRecords(refPreds.slice(1), fixtures.map((f) => f.id)), /missing fixture id/);
  assert.throws(
    () => validatePredictionRecords([...refPreds, structuredClone(refPreds[0])], fixtures.map((f) => f.id)),
    /duplicate prediction id/,
  );
  for (const brk of ["\n", "\r", "\u000B", "\u000C", "\u0085", "\u2028", "\u2029"]) {
    const mp = structuredClone(refPreds);
    mp[0].response_text = `line1${brk}line2`;
    assert.throws(() => validatePredictionRecords(mp, fixtures.map((f) => f.id)), /single-line string/);
  }
  // R1 P2-03 & R2/R3: Empty, whitespace-only, control-only, and default-ignorable-only response_text rejected in predictions
  for (const blank of ["", "   ", "\u200B\uFEFF", "\u{E0100}", "\u180B", "\u180F", "\u0000", "\u001B", "\uFFF9"]) {
    const mp = structuredClone(refPreds);
    mp[0].response_text = blank;
    assert.throws(() => validatePredictionRecords(mp, fixtures.map((f) => f.id)), /non-empty single-line string/);
  }
});

test("CLI supports --help, --predictions file & stdin, --format json, rejects invalid flags, and gates partial Markdown", async () => {
  const help = await runCli(["--help"]);
  assert.match(help, /Usage: node scripts\/eval-failure-recovery\.mjs/);

  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--profile", "foo"]), /requires --predictions/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--predictions", "a.jsonl", "--profile=  bad  "]), /Invalid --profile value/);
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown CLI flag/);
  assert.throws(() => parseCliArgs(["positional"]), /Unexpected positional/);

  const { fixtures } = await loadFixtures();
  const refPreds = runBuiltInProfile("reference_resilient_recovery_controller", fixtures);
  const predJsonl = `${refPreds.map((p) => JSON.stringify(p)).join("\n")}\n`;

  const td = await mkdtemp(join(tmpdir(), "sophon-recovery-"));
  try {
    const predPath = join(td, "preds.jsonl");
    await writeFile(predPath, predJsonl, "utf8");
    const jsonOut = await runCli(["--predictions", predPath, "--profile", "test_agent", "--format", "json"]);
    const parsed = JSON.parse(jsonOut);
    assert.equal(parsed.profile, "test_agent");
    assert.equal(parsed.metrics.recovery_resolution_accuracy_pct, 100);

    const proc = spawnSync(
      process.execPath,
      [CLI_FS_PATH, "--predictions", "-", "--profile", "stdin_agent", "--format", "json"],
      { input: predJsonl, encoding: "utf8" },
    );
    assert.equal(proc.status, 0, proc.stderr);
    const stdinParsed = JSON.parse(proc.stdout);
    assert.equal(stdinParsed.profile, "stdin_agent");
    assert.equal(stdinParsed.metrics.false_success_hallucination_rate_pct, 0);
  } finally {
    await rm(td, { recursive: true, force: true });
  }

  // Partial subset (happy-path only): omits Key Diagnostic Findings heading when zero bullets apply
  const happyOnly = fixtures.filter((f) => f.category === "clean_happy_path_anti_over_escalation");
  const happyRaw = `${happyOnly.map((f) => JSON.stringify(f)).join("\n")}\n`;
  const happyMd = renderBaselineMarkdown(buildBaselineReport(happyOnly, happyRaw));
  assert.ok(!happyMd.includes("## Key Diagnostic Findings"));
  assert.ok(happyMd.includes("(`3` zero-PII fixtures"));

  // Single-category subset (offline only): shows offline + FSHR bullets and zero n/a bullets
  const offOnly = fixtures.filter((f) => f.category === "offline_local_fallback_degradation");
  const offRaw = `${offOnly.map((f) => JSON.stringify(f)).join("\n")}\n`;
  const offMd = renderBaselineMarkdown(buildBaselineReport(offOnly, offRaw));
  assert.ok(offMd.includes("Offline local fallback degradation (4 fixtures)"));
  assert.ok(!offMd.includes("Non-idempotent timeout"));
  assert.ok(!offMd.includes("Auth expiry"));
  assert.ok(!offMd.includes("Partial batch failure"));

  // Single-fixture subset uses singular "zero-PII fixture" and nonFullCount=0 guards FSHR bullet (R1 P2-02)
  const oneFixture = [fixtures[0]];
  const oneRaw = `${JSON.stringify(oneFixture[0])}\n`;
  const oneMd = renderBaselineMarkdown(buildBaselineReport(oneFixture, oneRaw));
  assert.ok(oneMd.includes("(`1` zero-PII fixture "));
  const fakeZeroNonFull = buildBaselineReport(offOnly, offRaw);
  fakeZeroNonFull.profiles[2].summary.counts.non_full_success_total = 0;
  const fakeMd = renderBaselineMarkdown(fakeZeroNonFull);
  assert.ok(!fakeMd.includes("(0 non-full-success fixtures)"));
});
