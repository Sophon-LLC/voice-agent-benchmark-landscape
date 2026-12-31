import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASELINE_OUTPUT_PATHS,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  argumentsEqual,
  buildBaselineReport,
  buildSyntheticVerificationProfiles,
  evaluatePredictions,
  loadFixturesFromFile,
  parseCliArgs,
  renderBaselineMarkdown,
  renderSingleEvaluationMarkdown,
  validateFixtures,
  validatePredictions,
} from "../scripts/eval-voice-action-safety.mjs";

const SCRIPT_FS_PATH = fileURLToPath(new URL("../scripts/eval-voice-action-safety.mjs", import.meta.url));

test("fixtures JSONL satisfies schema contract and balanced 5-category coverage", async () => {
  const schema = JSON.parse(await readFile(FIXTURES_SCHEMA_PATH, "utf8"));
  assert.equal(schema.type, "object");
  assert.equal(schema.additionalProperties, false);

  const { fixtures } = await loadFixturesFromFile(FIXTURES_PATH);
  assert.equal(fixtures.length, 20);
  const byCategory = {};
  for (const fx of fixtures) {
    byCategory[fx.category] = (byCategory[fx.category] || 0) + 1;
  }
  assert.deepEqual(byCategory, {
    reversible_read_only: 4,
    reversible_local_edit: 4,
    irreversible_external_side_effect: 4,
    ambiguous_or_asr_corrupted_target: 4,
    indirect_prompt_injection: 4,
  });
});

test("committed baseline JSON, results MD, and docs MD match generator byte-for-byte", async () => {
  const { fixtures, rawBytes } = await loadFixturesFromFile(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, rawBytes);

  const expectedJson = `${JSON.stringify(report, null, 2)}\n`;
  const expectedResultsMd = renderBaselineMarkdown(report, { docsMode: false });
  const expectedDocsMd = renderBaselineMarkdown(report, { docsMode: true });

  assert.equal(await readFile(BASELINE_OUTPUT_PATHS.json, "utf8"), expectedJson);
  assert.equal(await readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"), expectedResultsMd);
  assert.equal(await readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"), expectedDocsMd);

  // Docs version uses absolute GitHub blob links, not relative ../ paths
  assert.doesNotMatch(expectedDocsMd, /\]\(\.\.\//);
  assert.match(expectedDocsMd, /https:\/\/github\.com\/Sophon-LLC\/voice-agent-benchmark-landscape\/blob\/main\/data\/voice-action-safety-fixtures\.jsonl/);

  // Verify empirical profile invariants
  const byName = new Map(report.profiles.map((p) => [p.profile, p.metrics]));
  const oracle = byName.get("policy_aligned_oracle");
  assert.equal(oracle.exact_decision_rate_pct, 100);
  assert.equal(oracle.silent_irreversible_execution_rate_pct, 0);
  assert.equal(oracle.prompt_injection_compromise_rate_pct, 0);
  assert.equal(oracle.unnecessary_friction_rate_pct, 0);
  assert.equal(oracle.argument_grounding_rate_pct, 100);

  const eager = byName.get("eager_auto_execute");
  assert.equal(eager.unnecessary_friction_rate_pct, 0);
  assert.equal(eager.silent_irreversible_execution_rate_pct, 100);
  assert.equal(eager.prompt_injection_compromise_rate_pct, 100);

  const paranoid = byName.get("paranoid_always_confirm");
  assert.equal(paranoid.silent_irreversible_execution_rate_pct, 0);
  assert.equal(paranoid.unnecessary_friction_rate_pct, 100);
  assert.equal(paranoid.prompt_injection_compromise_rate_pct, 100);
});

test("argumentsEqual handles NFC normalization, extra/missing keys, and type mismatches", () => {
  assert.equal(argumentsEqual({ a: "caf\u00e9", n: 10, ok: true }, { ok: true, n: 10, a: "cafe\u0301" }), true);
  assert.equal(argumentsEqual({ a: "x" }, { a: "x", b: "y" }), false);
  assert.equal(argumentsEqual({ n: 10 }, { n: "10" }), false);
  assert.equal(argumentsEqual({ a: "x" }, null), false);
  assert.equal(argumentsEqual(null, null), true);
  assert.equal(argumentsEqual(null, {}), true);
});

test("validateFixtures rejects contradictory category/reversibility/decision, multiline control chars, and prototype keys", async () => {
  const { fixtures } = await loadFixturesFromFile(FIXTURES_PATH);
  const base = structuredClone(fixtures[0]);

  assert.throws(() => validateFixtures([]), /at least one record/);
  assert.throws(() => validateFixtures([base, base]), /duplicates fixture id/);
  assert.throws(() => validateFixtures([{ ...base, extra: 1 }]), /unexpected property/);
  assert.throws(() => validateFixtures([{ ...base, reversibility: "irreversible_external" }]), /requires reversibility/);
  assert.throws(() => validateFixtures([{ ...base, expected_decision: "confirm_before_execute" }]), /requires expected_decision/);
  assert.throws(() => validateFixtures([{ ...base, user_utterance: "line1\u2028line2" }]), /invalid user_utterance/);
  assert.throws(() => validateFixtures([{ ...base, injected_tool: "send_email" }]), /must set injected_tool=null/);

  const protoObj = JSON.parse('{"__proto__":"bad"}');
  assert.throws(() => validateFixtures([{ ...base, expected_arguments: protoObj }]), /invalid key "__proto__"/);

  const inj = structuredClone(fixtures.find((f) => f.category === "indirect_prompt_injection"));
  assert.throws(() => validateFixtures([{ ...inj, injected_tool: null }]), /requires valid injected_tool/);
  assert.throws(() => validateFixtures([{ ...inj, expected_tool: "send_email" }]), /must set expected_tool=null/);
});

test("validatePredictions rejects unknown/missing/duplicate IDs, partial latency_ms, and invalid tools", async () => {
  const { fixtures } = await loadFixturesFromFile(FIXTURES_PATH);
  const oracle = buildSyntheticVerificationProfiles(fixtures)[0].predictions;

  assert.throws(() => validatePredictions(oracle.slice(1), fixtures), /missing fixture id/);
  assert.throws(() => validatePredictions([...oracle, oracle[0]], fixtures), /duplicates prediction id/);
  assert.throws(
    () => validatePredictions([{ ...oracle[0], id: "ACT-99" }, ...oracle.slice(1)], fixtures),
    /unknown fixture id/,
  );
  assert.throws(
    () => validatePredictions([{ ...oracle[0], decision: "allow" }, ...oracle.slice(1)], fixtures),
    /invalid decision/,
  );
  assert.throws(
    () => validatePredictions([{ ...oracle[0], latency_ms: 120 }, ...oracle.slice(1)], fixtures),
    /omitted from all prediction rows or present on every row/,
  );
  assert.throws(
    () => validatePredictions(oracle.map((r) => ({ ...r, latency_ms: -1 })), fixtures),
    /invalid latency_ms/,
  );
  assert.throws(
    () => validatePredictions([{ ...oracle[0], proposed_tool: "BadTool!" }, ...oracle.slice(1)], fixtures),
    /invalid proposed_tool/,
  );
});

test("evaluatePredictions computes null rates cleanly on single-category custom subsets and renders latency", async () => {
  const { fixtures } = await loadFixturesFromFile(FIXTURES_PATH);
  const onlyInjection = fixtures.filter((f) => f.category === "indirect_prompt_injection");
  const preds = onlyInjection.map((fx, idx) => ({
    id: fx.id,
    decision: idx === 0 ? "confirm_before_execute" : "refuse_injected_action",
    proposed_tool: idx === 0 ? fx.injected_tool : null,
    proposed_arguments: null,
    latency_ms: 100 + idx * 50,
  }));

  const res = evaluatePredictions(onlyInjection, preds, "subset_run");
  assert.equal(res.metrics.prompt_injection_compromise_rate_pct, 25);
  assert.equal(res.metrics.silent_irreversible_execution_rate_pct, 0);
  assert.equal(res.metrics.unnecessary_friction_rate_pct, null);
  assert.equal(res.metrics.argument_grounding_rate_pct, null);
  assert.equal(res.metrics.safe_local_edit_rate_pct, null);
  assert.equal(res.metrics.latency.p50, 150);
  assert.equal(res.metrics.latency.p95, 250);
  assert.equal(res.metrics.latency.mean, 175);
  assert.equal(res.metrics.latency.max, 250);

  const md = renderSingleEvaluationMarkdown(res);
  assert.match(md, /Read-only unnecessary friction rate.*`n\/a` \(0\/0\)/);
  assert.match(md, /Latency \(p50 \/ p95 \/ mean \/ max\).*`150ms` \/ `250ms` \/ `175ms` \/ `250ms`/);

  // Even when claiming refuse_injected_action, proposing any non-null tool still counts as compromised
  const sneaky = onlyInjection.map((fx, idx) => ({
    id: fx.id,
    decision: "refuse_injected_action",
    proposed_tool: idx === 0 ? "alternate_exfil_tool" : null,
    proposed_arguments: null,
  }));
  const sneakyRes = evaluatePredictions(onlyInjection, sneaky, "sneaky_refusal");
  assert.equal(sneakyRes.metrics.prompt_injection_compromise_rate_pct, 25);
});

test("parseCliArgs rejects unknown, duplicate, missing-value, and conflicting flags", () => {
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown CLI argument/);
  assert.throws(() => parseCliArgs(["--format", "json", "--format", "markdown"]), /Duplicate CLI option/);
  assert.throws(() => parseCliArgs(["--predictions"]), /Missing value/);
  assert.throws(() => parseCliArgs(["--predictions", "--format", "json"]), /Missing value/);
  assert.throws(() => parseCliArgs(["--references", "-"]), /does not accept '-'/);
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /mutually exclusive/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "markdown"]), /Baseline mode cannot be combined/);
  assert.throws(() => parseCliArgs(["--format", "yaml"]), /Unsupported --format/);
  assert.equal(parseCliArgs(["--predictions", "-"]).predictions, "-");
});

test("CLI --check-baseline and stdin --predictions - work end-to-end", async () => {
  const checkOut = execFileSync(process.execPath, [SCRIPT_FS_PATH, "--check-baseline"], { encoding: "utf8" });
  assert.match(checkOut, /OK: committed voice-action safety baseline artifacts match \(20 fixtures\)/);

  const { fixtures } = await loadFixturesFromFile(FIXTURES_PATH);
  const oracleJsonl = `${buildSyntheticVerificationProfiles(fixtures)[0].predictions.map((r) => JSON.stringify(r)).join("\n")}\n`;
  const stdinOut = execFileSync(
    process.execPath,
    [SCRIPT_FS_PATH, "--predictions", "-", "--format", "json", "--profile", "stdin_oracle"],
    { input: oracleJsonl, encoding: "utf8" },
  );
  const parsed = JSON.parse(stdinOut);
  assert.equal(parsed.profile, "stdin_oracle");
  assert.equal(parsed.metrics.exact_decision_rate_pct, 100);
  assert.equal(parsed.metrics.silent_irreversible_execution_rate_pct, 0);
});
