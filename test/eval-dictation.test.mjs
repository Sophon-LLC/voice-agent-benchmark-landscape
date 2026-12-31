import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import { parseJsonlRows } from "../scripts/analyze-coverage.mjs";
import {
  BASELINE_OUTPUT_PATHS,
  FIXTURES_PATH,
  buildBaselineArtifacts,
  computeLatencyStats,
  countEntityOccurrences,
  evaluatePredictions,
  levenshteinDistance,
  normalizeForCer,
  normalizeForWer,
  renderBaselineMarkdown,
  renderEvaluationMarkdown,
  validateFixtures,
} from "../scripts/eval-dictation.mjs";

const execFileAsync = promisify(execFile);
const scriptPath = fileURLToPath(new URL("../scripts/eval-dictation.mjs", import.meta.url));

test("committed dictation baseline artifacts match deterministic generator byte-for-byte", async () => {
  const artifacts = await buildBaselineArtifacts();
  for (const [key, url] of Object.entries(BASELINE_OUTPUT_PATHS)) {
    const committed = await readFile(url, "utf8");
    assert.equal(committed, artifacts[key], `Committed dictation artifact ${key} is stale — run npm run eval:dictation:baseline`);
  }
});

test("levenshteinDistance, normalization, entity multiplicity, and boundary checks are mathematically exact", () => {
  assert.equal(levenshteinDistance(["a", "b", "c"], ["a", "x", "c", "d"]), 2);
  assert.equal(levenshteinDistance([], ["a", "b"]), 2);
  assert.equal(levenshteinDistance(Array.from("café"), Array.from("cafe")), 1);

  assert.equal(normalizeForWer("Hi Elena, $14,250!"), "hi elena 14 250");
  assert.equal(normalizeForCer("请把 Gemma 4 的 P50 控制在 500 ms。"), "请把gemma4的p50控制在500ms");

  // Boundary collision protection: 10 != 100, v2 != v20, $250 != $2500
  assert.equal(countEntityOccurrences("Bump timeout from 100 s to 30 s on node v20.", "10"), 0);
  assert.equal(countEntityOccurrences("Bump timeout from 100 s to 30 s on node v20.", "v2"), 0);
  assert.equal(countEntityOccurrences("Bump timeout from 10 s to 30 s on node v2.", "10"), 1);
  assert.equal(countEntityOccurrences("Bump timeout from 10 s to 30 s on node v2.", "v2"), 1);
  assert.equal(countEntityOccurrences("Reserve $2500 today.", "$250"), 0);
  assert.equal(countEntityOccurrences("Transfer $250 and reserve $250.", "$250"), 2);
  // Case sensitivity for safety negation
  assert.equal(countEntityOccurrences("Do not run terraform destroy.", "NOT"), 0);
  assert.equal(countEntityOccurrences("Do NOT run terraform destroy.", "NOT"), 1);
  // Boundary-aware rejects partial identifier match "aa" inside "aaa", while non-alnum "$$" counts non-overlapping
  assert.equal(countEntityOccurrences("aaa", "aa"), 0);
  assert.equal(countEntityOccurrences("$$$", "$$"), 1);
});

test("computeLatencyStats computes exact nearest-rank percentiles and rejects invalid inputs", () => {
  const stats = computeLatencyStats([100, 200, 300, 400, 500, 600, 700, 800, 900, 1000]);
  assert.deepEqual(stats, {
    count: 10,
    min: 100,
    p50: 500,
    p90: 900,
    p95: 1000,
    p99: 1000,
    max: 1000,
    mean: 550,
  });
  assert.equal(computeLatencyStats([]), null);
  for (const bad of [[-1], [Number.NaN], [Number.POSITIVE_INFINITY], ["400"]]) {
    assert.throws(() => computeLatencyStats(bad), /Invalid latency_ms/);
  }
});

test("over_aggressive_rewrite demonstrates low WER hiding silent entity corruptions", async () => {
  const { report } = await buildBaselineArtifacts();
  const oracle = report.profiles.find((p) => p.profile === "faithful_polish_oracle");
  const rawAsr = report.profiles.find((p) => p.profile === "raw_asr_unformatted");
  const over = report.profiles.find((p) => p.profile === "over_aggressive_rewrite");

  assert.equal(oracle.summary.normalized_wer_pct, 0);
  assert.equal(oracle.summary.surface_cer_pct, 0);
  assert.equal(oracle.summary.entity_preservation_pct, 100);
  assert.equal(oracle.summary.entity_corrupted_cases, 0);

  assert.ok(rawAsr.summary.surface_cer_pct > 20, "raw_asr_unformatted must show high surface edit burden");
  assert.ok(over.summary.normalized_wer_pct < 10, "over_aggressive_rewrite should have low normalized WER");
  assert.ok(over.summary.entity_corrupted_cases >= 6, "over_aggressive_rewrite must catch >=6 silent entity-corrupted cases");
  assert.ok(over.summary.entity_preservation_pct < 90);

  // Verify boundary collision case DICT-10 catches 10->100 and v2->v20
  const dict10 = over.per_case.find((c) => c.id === "DICT-10");
  assert.deepEqual(
    dict10.missed_entities.map((m) => m.text),
    ["10", "v2"],
  );
  // Verify repeated entity multiplicity case DICT-09 catches 1/2 for $250
  const dict09 = over.per_case.find((c) => c.id === "DICT-09");
  assert.equal(dict09.missed_entities.length, 1);
  assert.equal(dict09.missed_entities[0].text, "$250");
  assert.equal(dict09.missed_entities[0].observed_count, 1);
  assert.equal(dict09.missed_entities[0].expected_count, 2);
});

test("validateFixtures and evaluatePredictions fail closed on malformed inputs", async () => {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);
  const validPreds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text, latency_ms: 420 }));

  // Fixture whose declared entity does not match reference_text count
  const badFx = structuredClone(fixtures);
  badFx[0].entities[0].count = 3;
  assert.throws(() => validateFixtures(badFx, { requireBaselineFields: true }), /occurs 1 time\(s\).*expected 3/);

  // Missing prediction ID
  assert.throws(() => evaluatePredictions(fixtures, validPreds.slice(1)), /Missing predictions/);
  // Duplicate prediction ID
  assert.throws(() => evaluatePredictions(fixtures, [...validPreds, validPreds[0]]), /duplicate prediction id/);
  // Unexpected prediction ID
  assert.throws(
    () => evaluatePredictions(fixtures, [...validPreds.slice(0, -1), { id: "DICT-99", hypothesis: "x" }]),
    /unexpected prediction id/,
  );
  // Partial latency_ms (some present, some omitted)
  const partialLat = structuredClone(validPreds);
  delete partialLat[0].latency_ms;
  assert.throws(() => evaluatePredictions(fixtures, partialLat), /Partial latency_ms/);
  // Non-string hypothesis
  const badHyp = structuredClone(validPreds);
  badHyp[0].hypothesis = 12345;
  assert.throws(() => evaluatePredictions(fixtures, badHyp), /hypothesis must be a string/);
});

test("baseline Markdown derives corrupted entity types dynamically (zero hardcoded prose claims)", async () => {
  const { report } = await buildBaselineArtifacts();
  const mutated = structuredClone(report);
  const over = mutated.profiles.find((p) => p.profile === "over_aggressive_rewrite");
  for (const c of over.per_case) {
    c.missed_entities = [];
    c.entities_preserved = c.entities_total;
  }
  over.summary.entities_preserved = over.summary.entities_total;
  over.summary.entity_preservation_pct = 100;
  over.summary.entity_corrupted_cases = 0;

  const md = renderBaselineMarkdown(mutated);
  assert.match(md, /no corrupted entities observed in this run/);
  assert.doesNotMatch(md, /safety_negation/);
});

test("CLI --check-baseline, custom predictions evaluation, and error flags work end-to-end", async () => {
  const checkRes = await execFileAsync(process.execPath, [scriptPath, "--check-baseline"]);
  assert.match(checkRes.stdout, /Verified 3 dictation baseline artifacts/);

  await assert.rejects(() => execFileAsync(process.execPath, [scriptPath, "--write-baseline", "--check-baseline"]), /Conflicting modes/);
  await assert.rejects(() => execFileAsync(process.execPath, [scriptPath, "--bogus"]), /Unknown argument/);

  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);
  const td = await mkdtemp(join(tmpdir(), "dict-eval-"));
  try {
    const predFile = join(td, "preds.jsonl");
    const lines = fixtures.map((f, idx) =>
      JSON.stringify({ id: f.id, hypothesis: f.reference_text, latency_ms: 200 + idx * 25 }),
    );
    await writeFile(predFile, `${lines.join("\n")}\n`, "utf8");

    const jsonOut = await execFileAsync(process.execPath, [
      scriptPath,
      "--references",
      fileURLToPath(FIXTURES_PATH),
      "--predictions",
      predFile,
      "--format",
      "json",
      "--profile",
      "unit-test-run",
    ]);
    const parsed = JSON.parse(jsonOut.stdout);
    assert.equal(parsed.profile, "unit-test-run");
    assert.equal(parsed.summary.exact_match_pct, 100);
    assert.equal(parsed.summary.latency_ms.count, fixtures.length);
    assert.equal(parsed.summary.latency_ms.min, 200);

    const mdOut = await execFileAsync(process.execPath, [
      scriptPath,
      "--predictions",
      predFile,
      "--format",
      "markdown",
      "--profile",
      "unit-test-run",
    ]);
    assert.equal(mdOut.stdout, renderEvaluationMarkdown(parsed));
  } finally {
    await rm(td, { recursive: true, force: true });
  }
});
