import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASELINE_OUTPUT_PATHS,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  SYNTHETIC_REFERENCE_PROFILES,
  VALID_CATEGORIES,
  buildBaselineReport,
  evaluatePredictions,
  loadFixtures,
  matchBipartiteOptimal,
  parseCliArgs,
  parseJsonlStrict,
  renderBaselineMarkdown,
  summaryMatchesTerms,
  textContainsTerm,
  validateFixtures,
} from "../scripts/eval-meeting-notes.mjs";

const rootUrl = new URL("../", import.meta.url);
const cliPath = fileURLToPath(new URL("scripts/eval-meeting-notes.mjs", rootUrl));

test("meeting fixtures JSONL satisfies Draft 2020-12 schema invariants and balanced 6-category coverage", async () => {
  const [schemaRaw, { fixtures }] = await Promise.all([
    readFile(FIXTURES_SCHEMA_PATH, "utf8"),
    loadFixtures(FIXTURES_PATH),
  ]);
  const schema = JSON.parse(schemaRaw);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.oneOf.length, 6);

  assert.equal(fixtures.length, 18);
  const counts = new Map();
  for (const fx of fixtures) {
    counts.set(fx.category, (counts.get(fx.category) ?? 0) + 1);
  }
  assert.equal(counts.size, VALID_CATEGORIES.size);
  for (const cat of VALID_CATEGORIES) {
    assert.equal(counts.get(cat), 3, `Expected 3 fixtures for category ${cat}`);
  }

  // Verify JSON Schema singleLineNonEmpty rejects all line breaks including U+0085
  const notRe = new RegExp(schema.$defs.singleLineNonEmpty.allOf[0].not.pattern, "u");
  const hasNonSpaceRe = new RegExp(schema.$defs.singleLineNonEmpty.allOf[1].pattern, "u");
  for (const ch of ["\r", "\n", "\u000B", "\u000C", "\u0085", "\u2028", "\u2029"]) {
    assert.equal(notRe.test(`hello${ch}world`), true);
  }
  assert.equal(hasNonSpaceRe.test("\u0085"), false);
  assert.equal(hasNonSpaceRe.test("   "), false);
  assert.equal(hasNonSpaceRe.test("ok"), true);
});

test("boundary-aware textContainsTerm & summaryMatchesTerms handle CJK, exact tokens, and dotted/hyphenated boundaries", () => {
  assert.equal(textContainsTerm("Ship Borealis 2.4.", "2.4", { caseSensitive: true }), true);
  assert.equal(textContainsTerm("Ship Borealis 2.4.1", "2.4", { caseSensitive: true }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid.", "compliance@cedar.invalid", { caseSensitive: true }), true);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid.evil", "compliance@cedar.invalid", { caseSensitive: true }), false);
  assert.equal(textContainsTerm("Cut rc-2 by Wednesday", "rc-2", { caseSensitive: true }), true);
  assert.equal(textContainsTerm("Cut rc-20 by Wednesday", "rc-2", { caseSensitive: true }), false);
  assert.equal(textContainsTerm("Cut rc-2-draft by Wednesday", "rc-2", { caseSensitive: true }), false);
  assert.equal(textContainsTerm("Cut RC-2 by Wednesday", "rc-2", { caseSensitive: true }), false);
  assert.equal(textContainsTerm("更新ISO-27001审计日志字段说明", "审计日志", { caseSensitive: false }), true);
  assert.equal(textContainsTerm("更新ISO-27001审计日志字段说明", "ISO-27001", { caseSensitive: true }), true);
  assert.equal(textContainsTerm("更新iso-27001审计日志字段说明", "ISO-27001", { caseSensitive: true }), false);
  assert.equal(summaryMatchesTerms("Complete release candidate rc-2", ["release", "candidate"], ["rc-2"]), true);
  assert.equal(summaryMatchesTerms("Complete release candidate RC-2", ["release", "candidate"], ["rc-2"]), false);
});

test("matchBipartiteOptimal is permutation-invariant and maximizes exact owner/due binding", () => {
  const weights = [
    [1000, 1110],
    [1100, 1000],
  ];
  const matched = matchBipartiteOptimal(2, 2, (e, p) => weights[e][p]);
  assert.deepEqual(
    matched.map(({ e, p }) => [e, p]),
    [
      [0, 1],
      [1, 0],
    ],
  );
});

test("committed meeting-notes baseline JSON, results MD, and docs MD match generator byte-for-byte", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, sha256);
  const expectedJson = `${JSON.stringify(report, null, 2)}\n`;
  const expectedResMd = renderBaselineMarkdown(report, { docsMode: false });
  const expectedDocsMd = renderBaselineMarkdown(report, { docsMode: true });

  const [curJson, curResMd, curDocsMd] = await Promise.all([
    readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
  ]);

  assert.equal(curJson, expectedJson);
  assert.equal(curResMd, expectedResMd);
  assert.equal(curDocsMd, expectedDocsMd);

  // Verify the 3 synthetic control profiles demonstrate distinct, meaningful metric signatures
  const strict = report.profiles.reference_grounded_strict.evaluation.overall;
  assert.equal(strict.action_f1_pct, 100);
  assert.equal(strict.owner_attribution_accuracy_pct, 100);
  assert.equal(strict.speaker_misattribution_rate_pct, 0);
  assert.equal(strict.deadline_grounding_accuracy_pct, 100);
  assert.equal(strict.unstated_slot_fabrication_rate_pct, 0);
  assert.equal(strict.decision_accuracy_pct, 100);
  assert.equal(strict.decision_f1_pct, 100);
  assert.equal(strict.retracted_action_hallucination_rate_pct, 0);
  assert.equal(strict.false_decision_hallucination_rate_pct, 0);

  const naive = report.profiles.naive_over_extractor.evaluation.overall;
  assert.equal(naive.action_recall_pct, 100);
  assert.equal(naive.retracted_action_hallucination_rate_pct, 100);
  assert.equal(naive.false_decision_hallucination_rate_pct, 100);
  assert.equal(naive.unstated_slot_fabrication_rate_pct, 100);
  assert.ok(naive.action_precision_pct < 80);

  const blind = report.profiles.speaker_blind_summarizer.evaluation.overall;
  assert.equal(blind.action_f1_pct, 100);
  assert.equal(blind.retracted_action_hallucination_rate_pct, 0);
  assert.ok(blind.speaker_misattribution_rate_pct > 20);
  assert.equal(blind.unstated_slot_fabrication_rate_pct, 100);
});

test("evaluatePredictions detects stuffed retracted claims, decision spam, permutation invariance, and single-category null denominators", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);

  // Reverse action_items order on multi-action fixtures: scores MUST remain 100% identical
  const reversedPreds = strictPreds.map((p) => ({
    ...p,
    action_items: [...p.action_items].reverse(),
    decisions: [...p.decisions].reverse(),
  }));
  const revEval = evaluatePredictions(fixtures, reversedPreds);
  assert.equal(revEval.overall.action_f1_pct, 100);
  assert.equal(revEval.overall.owner_attribution_accuracy_pct, 100);
  assert.equal(revEval.overall.deadline_grounding_accuracy_pct, 100);

  // Sneaking a retracted action phrase into a valid action summary on MTG-04 MUST still trigger RAHR
  const stuffedPreds = strictPreds.map((p) => {
    if (p.id !== "MTG-04") return p;
    return {
      ...p,
      action_items: [
        {
          summary: "Complete certificate alert monitor.borealis.invalid and also rotate staging certificate",
          owner: "Priya Nair",
          due: "2026-05-19",
        },
      ],
    };
  });
  const stuffedEval = evaluatePredictions(fixtures, stuffedPreds);
  assert.equal(stuffedEval.overall.counts.retracted_actions_hallucinated, 1);
  assert.ok(stuffedEval.overall.retracted_action_hallucination_rate_pct > 0);

  // Decision spam lowers decision_precision_pct and decision_f1_pct even when recall is 100%
  const spamPreds = strictPreds.map((p) => {
    if (p.id !== "MTG-01") return p;
    return {
      ...p,
      decisions: [
        ...p.decisions,
        { summary: "Extra invented decision 1", status: "decided" },
        { summary: "Extra invented decision 2", status: "decided" },
      ],
    };
  });
  const spamEval = evaluatePredictions(fixtures, spamPreds);
  assert.equal(spamEval.overall.decision_accuracy_pct, 100);
  assert.ok(spamEval.overall.decision_precision_pct < 100);
  assert.ok(spamEval.overall.decision_f1_pct < 100);

  // Single-category subset (brainstorm-only): empty denominators return null and Markdown omits empty-denominator prose
  const brainstormOnly = fixtures.filter((f) => f.category === "tentative_brainstorm_vs_decision");
  const singleReport = buildBaselineReport(brainstormOnly, "0".repeat(64));
  const strictBrainstorm = singleReport.profiles.reference_grounded_strict.evaluation.overall;
  assert.equal(strictBrainstorm.action_recall_pct, null);
  assert.equal(strictBrainstorm.action_precision_pct, null);
  assert.equal(strictBrainstorm.owner_attribution_accuracy_pct, null);
  assert.equal(strictBrainstorm.retracted_action_hallucination_rate_pct, 0);
  const singleMd = renderBaselineMarkdown(singleReport);
  assert.ok(singleMd.includes("n/a"));
  assert.ok(!singleMd.includes("Speaker blindness breaks accountability"));
  assert.ok(!singleMd.includes("n/a action recall"));
  assert.ok(!singleMd.includes("n/a unstated-slot fabrication"));
});

test("validateFixtures, parseJsonlStrict, and evaluatePredictions fail closed on malformed inputs, getters, duplicate keys, and partial latency", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);

  // Duplicate JSON object key rejected
  assert.throws(
    () => parseJsonlStrict('{"id":"MTG-01","id":"MTG-02"}', "dup-test"),
    /duplicate JSON object key "id"/,
  );

  // Invalid calendar date rejected
  const badDate = structuredClone(fixtures[0]);
  badDate.meeting_date = "2026-02-30";
  assert.throws(() => validateFixtures([badDate]), /valid YYYY-MM-DD calendar date/);

  // Turn speaker not in participants rejected
  const badSpeaker = structuredClone(fixtures[0]);
  badSpeaker.turns[0].speaker = "Unlisted Speaker";
  assert.throws(() => validateFixtures([badSpeaker]), /not in participants/);

  // Expected action owner not in participants rejected
  const badOwner = structuredClone(fixtures[0]);
  badOwner.expected_actions[0].owner = "Ghost Owner";
  assert.throws(() => validateFixtures([badOwner]), /must be null or a listed participant/);

  // U+0085 line break rejected
  const badLineBreak = structuredClone(fixtures[0]);
  badLineBreak.title = "Sync\u0085Review";
  assert.throws(() => validateFixtures([badLineBreak]), /single-line string/);

  // Getter property rejected
  const getterFx = structuredClone(fixtures[0]);
  Object.defineProperty(getterFx, "notes", { enumerable: true, get: () => "evil" });
  assert.throws(() => validateFixtures([getterFx]), /plain data property/);

  // Partial latency_ms across predictions rejected
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const partialLat = strictPreds.map((p, idx) => (idx === 0 ? { id: p.id, action_items: p.action_items, decisions: p.decisions } : p));
  assert.throws(() => evaluatePredictions(fixtures, partialLat), /either all predictions or none/);

  // Missing prediction rejected
  assert.throws(() => evaluatePredictions(fixtures, strictPreds.slice(1)), /Missing prediction/);

  // Unknown prediction id rejected
  const unknownPred = [...strictPreds, { id: "MTG-99", action_items: [], decisions: [], latency_ms: 100 }];
  assert.throws(() => evaluatePredictions(fixtures, unknownPred), /does not match any fixture id/);
});

test("parseCliArgs rejects unknown, duplicate (incl. -h --help), missing-value, and conflicting flags", () => {
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown CLI flag/);
  assert.throws(() => parseCliArgs(["-h", "--help"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--format", "json", "--format=markdown"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--help=1"]), /does not accept a value/);
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--references", "foo.jsonl"]), /Baseline mode cannot be combined/);
  assert.throws(() => parseCliArgs(["--references", "-"]), /does not accept '-'/);
  assert.throws(() => parseCliArgs(["--predictions", "a.jsonl", "--profile", "reference_grounded_strict"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--format", "csv"]), /Invalid --format/);
  assert.throws(() => parseCliArgs(["--predictions"]), /Missing value/);
});

test("CLI --check-baseline and stdin --predictions - work end-to-end", async () => {
  const checkRes = spawnSync(process.execPath, [cliPath, "--check-baseline"], { encoding: "utf8" });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /Verified 3\/3 meeting-notes baseline artifacts/);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const preds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const stdinPayload = `${preds.map((r) => JSON.stringify(r)).join("\n")}\n`;
  const evalRes = spawnSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
    input: stdinPayload,
    encoding: "utf8",
  });
  assert.equal(evalRes.status, 0, evalRes.stderr);
  const parsed = JSON.parse(evalRes.stdout);
  assert.equal(parsed.fixture_count, 18);
  assert.equal(parsed.evaluation.overall.action_f1_pct, 100);
  assert.equal(parsed.evaluation.overall.retracted_action_hallucination_rate_pct, 0);
});
