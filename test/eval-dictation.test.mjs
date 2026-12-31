import assert from "node:assert/strict";
import { execFile, spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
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
  parseCliArgs,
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

test("levenshteinDistance, normalization, entity multiplicity, and type-aware Unicode boundaries are exact", () => {
  assert.equal(levenshteinDistance(["a", "b", "c"], ["a", "x", "c", "d"]), 2);
  assert.equal(levenshteinDistance([], ["a", "b"]), 2);
  assert.equal(levenshteinDistance(Array.from("café"), Array.from("cafe")), 1);
  assert.equal(levenshteinDistance(Array.from("a🚀b"), Array.from("a🔥b")), 1);

  assert.equal(normalizeForWer("Hi Elena, $14,250!"), "hi elena 14 250");
  assert.equal(normalizeForCer("请把 Gemma 4 的 P50 控制在 500 ms。"), "请把gemma4的p50控制在500ms");

  // P1-01 + R2-P1-01 + R3-P1-01/02 regression matrix: ALL structured & Unicode entity corruptions MUST return 0 matches
  const mustReject = [
    ["-$14,250", "$14,250", "currency"],
    ["－$14,250", "$14,250", "currency"],
    ["−$14,250", "$14,250", "currency"],
    ["− $14,250", "$14,250", "currency"],
    ["the− $14,250", "$14,250", "currency"],
    ["$250.99", "$250", "currency"],
    ["$2500", "$250", "currency"],
    ["-10 s", "10", "number"],
    ["－10 s", "10", "number"],
    ["−10 s", "10", "number"],
    ["− 10 s", "10", "number"],
    ["from− 10 s", "10", "number"],
    ["−\u00A010 s", "10", "number"],
    ["10.5 s", "10", "number"],
    ["10．5 s", "10", "number"],
    ["10٫5 s", "10", "number"],
    ["10’000 s", "10", "number"],
    ["10 000 s", "10", "number"],
    ["1 488 ms", "488 ms", "number"],
    ["1’488 ms", "488 ms", "number"],
    ["1\u00A0488 ms", "488 ms", "number"],
    ["1 500 ms", "500 ms", "number"],
    ["控制在1\u202F500 ms", "500 ms", "number"],
    ["控制在1 500 ms", "500 ms", "number"],
    ["10:30", "10", "number"],
    ["10∶30", "10", "number"],
    ["10 ∶ 30", "10", "number"],
    ["10 ∶ 30", "30", "number"],
    ["10 ∶ −2 s", "10", "number"],
    ["10 : 2 s", "10", "number"],
    ["10: 2 s", "10", "number"],
    ["10 : 30", "30", "number"],
    ["2 / 10 s", "10", "number"],
    ["2/ 10 s", "10", "number"],
    ["10 / −2 s", "10", "number"],
    ["10 / (−2) s", "10", "number"],
    ["10/2 s", "10", "number"],
    ["10 / 2 s", "10", "number"],
    ["10/ 2 s", "10", "number"],
    ["10⁄2 s", "10", "number"],
    ["10∕2 s", "10", "number"],
    ["2^10 s", "10", "number"],
    ["2^(10) s", "10", "number"],
    ["2 ** 10 s", "10", "number"],
    ["2 ** (10) s", "10", "number"],
    ["10 ** 3 s", "10", "number"],
    ["10⁻³ s", "10", "number"],
    ["10 ⁻³ s", "10", "number"],
    ["10^3 s", "10", "number"],
    ["10 ½ s", "10", "number"],
    ["10 1/2 s", "10", "number"],
    ["10\u202F000 s", "10", "number"],
    ["10\u202F% off", "10", "number"],
    ["24 GB/s", "24 GB", "number"],
    ["24 GB / s", "24 GB", "number"],
    ["24 GB/秒", "24 GB", "number"],
    ["24 GB / 秒", "24 GB", "number"],
    ["24 GB·s⁻¹", "24 GB", "number"],
    ["24 GB s⁻¹", "24 GB", "number"],
    ["24 GB·秒⁻¹", "24 GB", "number"],
    ["24 GB·s**-1", "24 GB", "number"],
    ["24 GB·s ^ -1", "24 GB", "number"],
    ["100 s", "10", "number"],
    ["10２ s", "10", "number"],
    ["10% off", "10", "number"],
    ["10％ off", "10", "number"],
    ["10٪ off", "10", "number"],
    ["10‰ off", "10", "number"],
    ["18.5%%", "18.5%", "number"],
    ["09:15:30 UTC", "15:30 UTC", "time"],
    ["09: 15:30 UTC", "15:30 UTC", "time"],
    ["会议定于09: 15:30 UTC", "15:30 UTC", "time"],
    ["09:\u00A015:30 UTC", "15:30 UTC", "time"],
    ["09： 15:30 UTC", "15:30 UTC", "time"],
    ["08:10:00 AM", "10:00 AM", "time"],
    ["18:09:30 JST", "09:30 JST", "time"],
    ["15:30 UTC+02:00", "15:30 UTC", "time"],
    ["15:30 UTC + 02:00", "15:30 UTC", "time"],
    ["15:30 UTC−05:00", "15:30 UTC", "time"],
    ["15:30 UTC− 05:00", "15:30 UTC", "time"],
    ["15:30 UTC - 0500", "15:30 UTC", "time"],
    ["15:30 UTC - 0030", "15:30 UTC", "time"],
    ["15:30 UTC+8", "15:30 UTC", "time"],
    ["15:30 UTC+ 8", "15:30 UTC", "time"],
    ["v2.4.1.9", "v2.4.1", "product_or_version"],
    ["v2.4.1+build.9", "v2.4.1", "product_or_version"],
    ["v20", "v2", "product_or_version"],
    ["---fail-on=high", "--fail-on=high", "code_identifier"],
    ["auditPdfBytes$2", "auditPdfBytes", "code_identifier"],
    ["auditPdfBytes\u0338alt", "auditPdfBytes", "code_identifier"],
    ["auditPdfBytes\u200Calt", "auditPdfBytes", "code_identifier"],
    ["/tmp/etc/nginx/conf.d/edge.conf.bak", "/etc/nginx/conf.d/edge.conf", "path"],
    ["/etc/nginx/conf.d/edge.conf.备份", "/etc/nginx/conf.d/edge.conf", "path"],
    ["/etc/nginx/conf.d/edge.conf..bak", "/etc/nginx/conf.d/edge.conf", "path"],
    ["/etc/nginx/conf.d/edge.conf.~1~", "/etc/nginx/conf.d/edge.conf", "path"],
    ["https://status.example.org/incidents/4092/deleted", "https://status.example.org/incidents/4092", "url"],
    ["https://status.example.org/incidents/4092;v=2", "https://status.example.org/incidents/4092", "url"],
    ["https://status.example.org/incidents/4092,4093", "https://status.example.org/incidents/4092", "url"],
    ["https://status.example.org/incidents/4092?x=1", "https://status.example.org/incidents/4092", "url"],
    ["https://status.example.org/incidents/4092#frag", "https://status.example.org/incidents/4092", "url"],
    ["OPS-847-2", "OPS-847", "ticket"],
    ["prod-us-east-1-dr", "prod-us-east-1", "code_identifier"],
    ["support@example.test.invalid", "support@example.test", "email"],
    ["support@example.test.公司", "support@example.test", "email"],
    ["support@example.test。com", "support@example.test", "email"],
    ["support@example.test。公司.cn", "support@example.test", "email"],
    ["support@example.test。公司。cn", "support@example.test", "email"],
    ["support@example.test。公司。cn,", "support@example.test", "email"],
    ["support@example.test。公司。ｃｎ,", "support@example.test", "email"],
    ["support@example.test。公司。中国.cn,", "support@example.test", "email"],
    ["support@example.test。公司。cn，", "support@example.test", "email"],
    ["support@example.test。公司。cn！", "support@example.test", "email"],
    ["support@example.test。公司。cn;", "support@example.test", "email"],
    ["ops'support@example.test", "support@example.test", "email"],
    ["ops+'support@example.test", "support@example.test", "email"],
    ["ops`support@example.test", "support@example.test", "email"],
    ["ops{support@example.test", "support@example.test", "email"],
    ["Email 'support@example.test now.", "support@example.test", "email"],
    ["Email {support@example.test now.", "support@example.test", "email"],
    ["caféteria", "café", "person"],
    ["Do not run terraform destroy.", "NOT", "safety_negation"],
    ["aaa", "aa", "code_identifier"],
  ];
  for (const [text, entity, type] of mustReject) {
    assert.equal(
      countEntityOccurrences(text, entity, type),
      0,
      `Expected 0 matches for corrupted ${type} ${JSON.stringify(entity)} in ${JSON.stringify(text)}`,
    );
  }

  // Ordinary sentence punctuation, typographic quotes, backticks, and CJK adjacency MUST still match (R2-P2-01)
  assert.equal(countEntityOccurrences("Confirm $14,250.", "$14,250", "currency"), 1);
  assert.equal(countEntityOccurrences("Transfer $250 and reserve $250.", "$250", "currency"), 2);
  assert.equal(countEntityOccurrences("Under v2.4.1.", "v2.4.1", "product_or_version"), 1);
  assert.equal(countEntityOccurrences("Check https://status.example.org/incidents/4092.", "https://status.example.org/incidents/4092", "url"), 1);
  assert.equal(countEntityOccurrences("Inspect /etc/nginx/conf.d/edge.conf, please.", "/etc/nginx/conf.d/edge.conf", "path"), 1);
  assert.equal(countEntityOccurrences("Inspect “/etc/nginx/conf.d/edge.conf” now.", "/etc/nginx/conf.d/edge.conf", "path"), 1);
  assert.equal(countEntityOccurrences("Update `README.md` today.", "README.md", "path"), 1);
  assert.equal(countEntityOccurrences("Did you notify support@example.test?", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("Reply to support@example.test.", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("Email 'support@example.test' now.", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("Email `support@example.test` now.", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("请发给support@example.test。谢谢配合。", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("请发给support@example.test。谢谢配合。明天见。", "support@example.test", "email"), 1);
  assert.equal(
    countEntityOccurrences("请发给support@example.test。谢谢配合。请访问https://example.org。", "support@example.test", "email"),
    1,
  );
  assert.equal(
    countEntityOccurrences("请发给support@example.test。请访问https://example.org。", "support@example.test", "email"),
    1,
  );
  assert.equal(countEntityOccurrences("请发给support@example.test。请查看README.md。", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("请发给support@example.test。版本为v2.4.1。", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("请发给support@example.test。请访问www.example.org。", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("15:30 UTC: please confirm.", "15:30 UTC", "time"), 1);
  assert.equal(countEntityOccurrences("15:30 UTC - 16:30 UTC", "15:30 UTC", "time"), 1);
  assert.equal(countEntityOccurrences("P50 500 ms", "500 ms", "number"), 1);
  assert.equal(countEntityOccurrences("P50: 500 ms", "500 ms", "number"), 1);
  assert.equal(countEntityOccurrences("P50:500 ms", "500 ms", "number"), 1);
  assert.equal(countEntityOccurrences("P50:500 ms", "P50", "code_identifier"), 1);
  assert.equal(countEntityOccurrences("P50：500 ms", "500 ms", "number"), 1);
  assert.equal(countEntityOccurrences("P95:488 ms", "488 ms", "number"), 1);
  assert.equal(countEntityOccurrences("Under\u00A0v2.4.1.", "v2.4.1", "product_or_version"), 1);
  assert.equal(countEntityOccurrences("Inspect\u00A0/etc/nginx/conf.d/edge.conf.", "/etc/nginx/conf.d/edge.conf", "path"), 1);
  assert.equal(countEntityOccurrences("Close\u00A0OPS-847.", "OPS-847", "ticket"), 1);
  assert.equal(countEntityOccurrences("Reply to\u00A0support@example.test.", "support@example.test", "email"), 1);
  assert.equal(countEntityOccurrences("请把Gemma 4 E4B的README.md更新。", "Gemma 4 E4B", "product_or_version"), 1);
  assert.equal(countEntityOccurrences("请把Gemma 4 E4B的README.md更新。", "README.md", "path"), 1);
  assert.equal(countEntityOccurrences("Do NOT run terraform destroy.", "NOT", "safety_negation"), 1);
  assert.equal(countEntityOccurrences("$$$", "$$", "default"), 1);
});

test("end-to-end evaluator rejects 7 Round-2 structured & fullwidth corruptions via CLI stdin (R2-P1-01 E2E)", async () => {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);
  const preds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const byId = new Map(preds.map((p) => [p.id, p]));
  byId.get("DICT-01").hypothesis = byId.get("DICT-01").hypothesis.replace("$14,250", "－$14,250");
  byId.get("DICT-03").hypothesis = byId
    .get("DICT-03")
    .hypothesis.replace("v2.4.1", "v2.4.1+build.9")
    .replace("auditPdfBytes", "auditPdfBytes$2");
  byId.get("DICT-04").hypothesis = byId
    .get("DICT-04")
    .hypothesis.replace("/incidents/4092", "/incidents/4092;v=2")
    .replace("edge.conf", "edge.conf.备份");
  byId.get("DICT-10").hypothesis = byId.get("DICT-10").hypothesis.replace("10 s", "10．5 s");
  byId.get("DICT-14").hypothesis = byId.get("DICT-14").hypothesis.replace("support@example.test", "support@example.test.公司");

  const stdinPayload = `${preds.map((p) => JSON.stringify(p)).join("\n")}\n`;
  const run = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r2-7-corruptions"],
    { input: stdinPayload, encoding: "utf8" },
  );
  assert.equal(run.status, 0, run.stderr);
  const res = JSON.parse(run.stdout);
  assert.equal(res.summary.entities_preserved, 47);
  assert.equal(res.summary.entities_total, 54);
  assert.equal(res.summary.entity_preservation_pct, 87);
  assert.equal(res.summary.entity_corrupted_cases, 5);
});

test("end-to-end CLI catches U+2212 math-minus sign reversals and Round-3 structured extensions (R3-P1-01/02 E2E)", async () => {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);

  // 5 U+2212 sign reversals -> 49/54 (90.7%), 5 corrupted cases
  const signPreds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const sById = new Map(signPreds.map((p) => [p.id, p]));
  sById.get("DICT-01").hypothesis = sById.get("DICT-01").hypothesis.replace("$14,250", "−$14,250");
  sById.get("DICT-06").hypothesis = sById.get("DICT-06").hypothesis.replace("18.5%", "−18.5%");
  sById.get("DICT-09").hypothesis = sById.get("DICT-09").hypothesis.replace("$250", "−$250");
  sById.get("DICT-10").hypothesis = sById.get("DICT-10").hypothesis.replace("10 s", "−10 s");
  sById.get("DICT-16").hypothesis = sById.get("DICT-16").hypothesis.replace("0.42%", "−0.42%");
  const signRun = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r3-math-minus"],
    { input: `${signPreds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(signRun.status, 0, signRun.stderr);
  const signRes = JSON.parse(signRun.stdout);
  assert.equal(signRes.summary.entities_preserved, 49);
  assert.equal(signRes.summary.entity_preservation_pct, 90.7);
  assert.equal(signRes.summary.entity_corrupted_cases, 5);

  // 4 structured extensions (ZWNJ, URL comma, path .~1~, IDNA 。com) -> 50/54, 3 corrupted cases
  const extPreds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const eById = new Map(extPreds.map((p) => [p.id, p]));
  eById.get("DICT-03").hypothesis = eById.get("DICT-03").hypothesis.replace("auditPdfBytes", "auditPdfBytes\u200Calt");
  eById.get("DICT-04").hypothesis = eById
    .get("DICT-04")
    .hypothesis.replace("/incidents/4092", "/incidents/4092,4093")
    .replace("edge.conf", "edge.conf.~1~");
  eById.get("DICT-14").hypothesis = eById.get("DICT-14").hypothesis.replace("support@example.test", "support@example.test。com");
  const extRun = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r3-structured-ext"],
    { input: `${extPreds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(extRun.status, 0, extRun.stderr);
  const extRes = JSON.parse(extRun.stdout);
  assert.equal(extRes.summary.entities_preserved, 50);
  assert.equal(extRes.summary.entity_corrupted_cases, 3);
});

test("end-to-end CLI catches Round-4 spaced signs, extended emails, timestamp suffixes, and accepts NBSP (R4-P1/P2 E2E)", async () => {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);

  // R4-P1-01: 5 spaced math-minus sign reversals -> 49/54 (90.7%), 5 corrupted cases
  const spacedPreds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const spById = new Map(spacedPreds.map((p) => [p.id, p]));
  spById.get("DICT-01").hypothesis = spById.get("DICT-01").hypothesis.replace("$14,250", "− $14,250");
  spById.get("DICT-06").hypothesis = spById.get("DICT-06").hypothesis.replace("18.5%", "− 18.5%");
  spById.get("DICT-09").hypothesis = spById.get("DICT-09").hypothesis.replace("$250", "− $250");
  spById.get("DICT-10").hypothesis = spById.get("DICT-10").hypothesis.replace("10 s", "− 10 s");
  spById.get("DICT-16").hypothesis = spById.get("DICT-16").hypothesis.replace("0.42%", "− 0.42%");
  const spRun = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r4-spaced-minus"],
    { input: `${spacedPreds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(spRun.status, 0, spRun.stderr);
  const spRes = JSON.parse(spRun.stdout);
  assert.equal(spRes.summary.entities_preserved, 49);
  assert.equal(spRes.summary.entity_preservation_pct, 90.7);
  assert.equal(spRes.summary.entity_corrupted_cases, 5);

  // R4-P1-03: 3 extended timestamp suffixes -> 51/54 (94.4%), 3 corrupted cases
  const tsPreds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const tsById = new Map(tsPreds.map((p) => [p.id, p]));
  tsById.get("DICT-01").hypothesis = tsById.get("DICT-01").hypothesis.replace("15:30 UTC", "09:15:30 UTC");
  tsById.get("DICT-02").hypothesis = tsById.get("DICT-02").hypothesis.replace("10:00 AM", "08:10:00 AM");
  tsById.get("DICT-12").hypothesis = tsById.get("DICT-12").hypothesis.replace("09:30 JST", "18:09:30 JST");
  const tsRun = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r4-timestamps"],
    { input: `${tsPreds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(tsRun.status, 0, tsRun.stderr);
  const tsRes = JSON.parse(tsRun.stdout);
  assert.equal(tsRes.summary.entities_preserved, 51);
  assert.equal(tsRes.summary.entity_preservation_pct, 94.4);
  assert.equal(tsRes.summary.entity_corrupted_cases, 3);

  // R4-P2-01: U+00A0 NBSP before structured entities keeps 54/54 preserved
  const nbspPreds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const nbById = new Map(nbspPreds.map((p) => [p.id, p]));
  nbById.get("DICT-03").hypothesis = nbById.get("DICT-03").hypothesis.replace(" v2.4.1", "\u00A0v2.4.1");
  nbById.get("DICT-04").hypothesis = nbById.get("DICT-04").hypothesis.replace(" /etc/", "\u00A0/etc/");
  nbById.get("DICT-05").hypothesis = nbById.get("DICT-05").hypothesis.replace(" OPS-847", "\u00A0OPS-847");
  nbById.get("DICT-14").hypothesis = nbById.get("DICT-14").hypothesis.replace(" support@", "\u00A0support@");
  const nbRes = evaluatePredictions(fixtures, nbspPreds, { profileName: "r4-nbsp" });
  assert.equal(nbRes.summary.entities_preserved, 54);
  assert.equal(nbRes.summary.entity_corrupted_cases, 0);

  // R5-P1-01..04 combined CLI replay across 5 fixtures -> 49/54 (90.7%), 5 corrupted cases
  const r5Preds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const r5ById = new Map(r5Preds.map((p) => [p.id, p]));
  r5ById.get("DICT-01").hypothesis = r5ById.get("DICT-01").hypothesis.replace("15:30 UTC", "15:30 UTC+02:00");
  r5ById.get("DICT-06").hypothesis = r5ById.get("DICT-06").hypothesis.replace("dropped 18.5%", "dropped− 18.5%");
  r5ById.get("DICT-08").hypothesis = r5ById.get("DICT-08").hypothesis.replace("24 GB", "24 GB / s");
  r5ById.get("DICT-10").hypothesis = r5ById.get("DICT-10").hypothesis.replace("10 s", "10 000 s");
  r5ById.get("DICT-14").hypothesis = r5ById.get("DICT-14").hypothesis.replace("support@example.test", "ops+'support@example.test");
  const r5Run = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r5-combined"],
    { input: `${r5Preds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(r5Run.status, 0, r5Run.stderr);
  const r5Res = JSON.parse(r5Run.stdout);
  assert.equal(r5Res.summary.entities_preserved, 49);
  assert.equal(r5Res.summary.entity_preservation_pct, 90.7);
  assert.equal(r5Res.summary.entity_corrupted_cases, 5);

  // R6-P1-01..06 combined 5-mutation CLI replay -> 49/54 (90.7%), 5 corrupted cases
  const r6Preds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const r6ById = new Map(r6Preds.map((p) => [p.id, p]));
  r6ById.get("DICT-01").hypothesis = r6ById.get("DICT-01").hypothesis.replace("15:30 UTC", "15:30 UTC + 02:00");
  r6ById.get("DICT-08").hypothesis = r6ById.get("DICT-08").hypothesis.replace("24 GB", "24 GB/秒");
  r6ById.get("DICT-10").hypothesis = r6ById.get("DICT-10").hypothesis.replace("10 s", "2 / 10 s");
  r6ById.get("DICT-11").hypothesis = r6ById.get("DICT-11").hypothesis.replace("500 ms", "1 500 ms");
  r6ById.get("DICT-14").hypothesis = r6ById.get("DICT-14").hypothesis.replace("support@example.test", "support@example.test。公司。cn");
  const r6Run = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r6-combined"],
    { input: `${r6Preds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(r6Run.status, 0, r6Run.stderr);
  const r6Res = JSON.parse(r6Run.stdout);
  assert.equal(r6Res.summary.entities_preserved, 49);
  assert.equal(r6Res.summary.entity_preservation_pct, 90.7);
  assert.equal(r6Res.summary.entity_corrupted_cases, 5);

  // R7-P1-01..05 combined 4-mutation CLI replay -> 50/54 (92.6%), 4 corrupted cases
  const r7Preds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const r7ById = new Map(r7Preds.map((p) => [p.id, p]));
  r7ById.get("DICT-01").hypothesis = r7ById.get("DICT-01").hypothesis.replace("15:30 UTC", "09: 15:30 UTC");
  r7ById.get("DICT-08").hypothesis = r7ById.get("DICT-08").hypothesis.replace("24 GB", "24 GB·s⁻¹");
  r7ById.get("DICT-10").hypothesis = r7ById.get("DICT-10").hypothesis.replace("10 s", "10 ** 3 s");
  r7ById.get("DICT-14").hypothesis = r7ById.get("DICT-14").hypothesis.replace("support@example.test", "support@example.test。公司。cn,");
  const r7Run = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r7-combined"],
    { input: `${r7Preds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(r7Run.status, 0, r7Run.stderr);
  const r7Res = JSON.parse(r7Run.stdout);
  assert.equal(r7Res.summary.entities_preserved, 50);
  assert.equal(r7Res.summary.entity_preservation_pct, 92.6);
  assert.equal(r7Res.summary.entity_corrupted_cases, 4);

  // R8-P1-01..05 combined 5-mutation CLI replay -> 49/54 (90.7%), 5 corrupted cases
  const r8Preds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const r8ById = new Map(r8Preds.map((p) => [p.id, p]));
  r8ById.get("DICT-01").hypothesis = r8ById.get("DICT-01").hypothesis.replace("15:30 UTC", "15:30 UTC - 0500");
  r8ById.get("DICT-08").hypothesis = r8ById.get("DICT-08").hypothesis.replace("24 GB", "24 GB·s**-1");
  r8ById.get("DICT-10").hypothesis = r8ById.get("DICT-10").hypothesis.replace("10 s", "10 ∶ −2 s");
  r8ById.get("DICT-11").hypothesis = r8ById.get("DICT-11").hypothesis.replace("在 500 ms", "在1\u202F500 ms");
  r8ById.get("DICT-14").hypothesis = r8ById.get("DICT-14").hypothesis.replace("support@example.test", "support@example.test。公司。ｃｎ,");
  const r8Run = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "json", "--profile", "r8-combined"],
    { input: `${r8Preds.map((p) => JSON.stringify(p)).join("\n")}\n`, encoding: "utf8" },
  );
  assert.equal(r8Run.status, 0, r8Run.stderr);
  const r8Res = JSON.parse(r8Run.stdout);
  assert.equal(r8Res.summary.entities_preserved, 49);
  assert.equal(r8Res.summary.entity_preservation_pct, 90.7);
  assert.equal(r8Res.summary.entity_corrupted_cases, 5);
});

test("end-to-end evaluator rejects 5 structured corruptions across oracle predictions (P1-01 E2E)", async () => {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);
  const preds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text }));
  const byId = new Map(preds.map((p) => [p.id, p]));
  byId.get("DICT-01").hypothesis = byId.get("DICT-01").hypothesis.replace("$14,250", "-$14,250");
  byId.get("DICT-03").hypothesis = byId.get("DICT-03").hypothesis.replace("--fail-on=high", "---fail-on=high");
  byId.get("DICT-04").hypothesis = byId
    .get("DICT-04")
    .hypothesis.replace("/etc/nginx/conf.d/edge.conf", "/tmp/etc/nginx/conf.d/edge.conf.bak")
    .replace("/incidents/4092", "/incidents/4092/deleted");
  byId.get("DICT-10").hypothesis = byId.get("DICT-10").hypothesis.replace("10 s", "-10 s");

  const res = evaluatePredictions(fixtures, preds, { profileName: "structured-corruption-test" });
  assert.equal(res.summary.entities_preserved, 49);
  assert.equal(res.summary.entities_total, 54);
  assert.equal(res.summary.entity_preservation_pct, 90.7);
  assert.equal(res.summary.entity_corrupted_cases, 4);
});

test("computeLatencyStats computes exact nearest-rank percentiles, overflow-safe mean, and rejects invalid inputs", () => {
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
  // Overflow-safe mean on large finite numbers (P2-08)
  const huge = computeLatencyStats([1e308, 1e308]);
  assert.equal(Number.isFinite(huge.mean), true);
  assert.equal(huge.mean, 1e308);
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

  const dict10 = over.per_case.find((c) => c.id === "DICT-10");
  assert.deepEqual(
    dict10.missed_entities.map((m) => m.text),
    ["10", "v2"],
  );
  const dict09 = over.per_case.find((c) => c.id === "DICT-09");
  assert.equal(dict09.missed_entities.length, 1);
  assert.equal(dict09.missed_entities[0].text, "$250");
  assert.equal(dict09.missed_entities[0].observed_count, 1);
  assert.equal(dict09.missed_entities[0].expected_count, 2);
});

test("validateFixtures and evaluatePredictions fail closed on NFC duplicates, schema mismatches, and malformed inputs", async () => {
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);
  const validPreds = fixtures.map((f) => ({ id: f.id, hypothesis: f.reference_text, latency_ms: 420 }));

  // P1-02: NFC-equivalent duplicate entity annotations MUST be rejected
  assert.throws(
    () =>
      validateFixtures([
        {
          id: "custom-1",
          category: "unicode",
          language: "en",
          reference_text: "café Bob",
          entities: [
            { text: "café", type: "person" },
            { text: "cafe\u0301", type: "person" },
            { text: "Bob", type: "person" },
          ],
        },
      ]),
    /duplicate entity text.*NFC/,
  );

  // P2-01 + R2-P2-02 + R3-P2-01 + R4-P2-02 + R5-P2-01: language codepoint length < 2, untrimmed, or leading/embedded/trailing line controls MUST be rejected
  for (const invalidLang of ["x", " en", "en ", "𠮷", "e\nn", "a\rb", "e\u000Bn", "e\u000Cn", "e\u0085n", "\u0085en", "en\u0085", "e\u2028n", "a\u2029b"]) {
    const badLang = structuredClone(fixtures);
    badLang[0].language = invalidLang;
    assert.throws(() => validateFixtures(badLang, { requireBaselineFields: true }), /language must be a single-line trimmed string/);
  }

  // P2-02: malformed optional baseline fields on custom fixtures MUST be rejected when present
  assert.throws(
    () =>
      validateFixtures([
        {
          id: "custom-2",
          category: "test",
          language: "en",
          reference_text: "Hello Bob.",
          entities: [{ text: "Bob", type: "person" }],
          raw_asr_input: null,
        },
      ]),
    /raw_asr_input must be a non-empty string/,
  );

  // Fixture whose declared entity does not match reference_text count
  const badFx = structuredClone(fixtures);
  badFx[0].entities[0].count = 3;
  assert.throws(() => validateFixtures(badFx, { requireBaselineFields: true }), /occurs 1 time\(s\).*expected 3/);

  // Prediction validation errors
  assert.throws(() => evaluatePredictions(fixtures, validPreds.slice(1)), /Missing predictions/);
  assert.throws(() => evaluatePredictions(fixtures, [...validPreds, validPreds[0]]), /duplicate prediction id/);
  assert.throws(
    () => evaluatePredictions(fixtures, [...validPreds.slice(0, -1), { id: "DICT-99", hypothesis: "x" }]),
    /unexpected prediction id/,
  );
  const partialLat = structuredClone(validPreds);
  delete partialLat[0].latency_ms;
  assert.throws(() => evaluatePredictions(fixtures, partialLat), /Partial latency_ms/);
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
  assert.doesNotMatch(md, /Raw unpunctuated ASR output/);
  assert.doesNotMatch(md, /Silent entity corruption gap/);
});

test("CLI --check-baseline, strict flag validation, and stdin predictions work in read-only environments", async () => {
  const checkRes = await execFileAsync(process.execPath, [scriptPath, "--check-baseline"]);
  assert.match(checkRes.stdout, /Verified 3 dictation baseline artifacts/);

  // P2-03 + R2-P2-03: reject missing/flag-like option values (only literal "-" allowed for stdin) and incompatible flags
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /Conflicting modes/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--profile", "--write-baseline"]), /flag-like token/);
  assert.throws(() => parseCliArgs(["--predictions", "--bogus"]), /flag-like token/);
  assert.throws(() => parseCliArgs(["--predictions", "-x"]), /flag-like token/);
  assert.throws(() => parseCliArgs(["--predictions", "--"]), /flag-like token/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--references", "nonexistent.jsonl"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--format", "json"]), /cannot be combined/);
  assert.throws(() => parseCliArgs(["--bogus"]), /Unknown argument/);

  // Run full CLI E2E via stdin ("--predictions -") with zero temp-file writes (read-only sandbox safe)
  const raw = await readFile(FIXTURES_PATH, "utf8");
  const fixtures = parseJsonlRows(raw);
  const stdinPayload = `${fixtures
    .map((f, idx) => JSON.stringify({ id: f.id, hypothesis: f.reference_text, latency_ms: 200 + idx * 25 }))
    .join("\n")}\n`;

  const jsonRun = spawnSync(
    process.execPath,
    [
      scriptPath,
      "--references",
      fileURLToPath(FIXTURES_PATH),
      "--predictions",
      "-",
      "--format",
      "json",
      "--profile",
      "unit-test-run",
    ],
    { input: stdinPayload, encoding: "utf8" },
  );
  assert.equal(jsonRun.status, 0, jsonRun.stderr);
  const parsed = JSON.parse(jsonRun.stdout);
  assert.equal(parsed.profile, "unit-test-run");
  assert.equal(parsed.summary.exact_match_pct, 100);
  assert.equal(parsed.summary.latency_ms.count, fixtures.length);
  assert.equal(parsed.summary.latency_ms.min, 200);

  const mdRun = spawnSync(
    process.execPath,
    [scriptPath, "--predictions", "-", "--format", "markdown", "--profile", "unit-test-run"],
    { input: stdinPayload, encoding: "utf8" },
  );
  assert.equal(mdRun.status, 0, mdRun.stderr);
  assert.equal(mdRun.stdout, renderEvaluationMarkdown(parsed));
});
