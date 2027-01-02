import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  OUTPUT_PATHS,
  analyzeCoverage,
  buildArtifacts,
  classifyCodeLicense,
  classifyDataLicense,
  mdCode,
  mdTableCode,
  pct,
  renderCoverageMarkdown,
  renderCoverageSvg,
} from "../scripts/analyze-coverage.mjs";
import { loadRows, loadSchema } from "../scripts/data.mjs";

const execFileAsync = promisify(execFile);
const root = new URL("../", import.meta.url);

test("committed coverage artifacts match deterministic generator byte-for-byte", async () => {
  const artifacts = await buildArtifacts();
  for (const [key, url] of Object.entries(OUTPUT_PATHS)) {
    const committed = await readFile(url, "utf8");
    assert.equal(committed, artifacts[key], `Committed artifact ${key} is out of date — run npm run analyze`);
  }
});

test("CLI --check succeeds and --stdout json matches committed report", async () => {
  const scriptPath = fileURLToPath(new URL("../scripts/analyze-coverage.mjs", import.meta.url));
  const checkRes = await execFileAsync(process.execPath, [scriptPath, "--check"]);
  assert.match(checkRes.stdout, /Verified 4 coverage artifacts/);

  const jsonRes = await execFileAsync(process.execPath, [scriptPath, "--stdout", "json"]);
  const committedJson = await readFile(OUTPUT_PATHS.json, "utf8");
  assert.equal(jsonRes.stdout, committedJson);

  await assert.rejects(
    () => execFileAsync(process.execPath, [scriptPath, "--bogus-flag"]),
    /Unknown argument/,
  );
  await assert.rejects(
    () => execFileAsync(process.execPath, [scriptPath, "--check", "--stdout", "json"]),
    /cannot be combined/,
  );
});

test("license classification is conservative, mutually exclusive, and excludes restricted compounds from permissive intersection", async () => {
  const [rows, schema] = await Promise.all([loadRows(), loadSchema()]);
  const report = analyzeCoverage(rows, schema, { datasetSha25612: "deadbeef1234" });
  const n = report.dataset_provenance.record_count;
  const code = report.license_overview.code_license;
  const data = report.license_overview.data_license;

  assert.equal(code.permissive_osi_count + code.custom_or_restricted_count + code.not_stated_count, n);
  assert.equal(data.permissive_open_count + data.non_commercial_or_restricted_count + data.varies_or_other_count, n);

  const allCodeIds = [...code.permissive_osi_ids, ...code.custom_or_restricted_ids, ...code.not_stated_ids];
  const allDataIds = [...data.permissive_open_ids, ...data.non_commercial_or_restricted_ids, ...data.varies_or_other_ids];
  assert.equal(new Set(allCodeIds).size, n);
  assert.equal(new Set(allDataIds).size, n);

  // Exact permissive strings accepted
  assert.equal(classifyCodeLicense("MIT"), "permissive_osi");
  assert.equal(classifyCodeLicense("Apache-2.0"), "permissive_osi");
  assert.equal(classifyCodeLicense("BSD-3-Clause"), "permissive_osi");
  assert.equal(classifyCodeLicense("BSD-3-Clause main code; Apache-2.0 notices for specified third-party files"), "permissive_osi");
  assert.equal(classifyDataLicense("CC-BY-4.0"), "permissive_open");
  assert.equal(classifyDataLicense("MIT for ported EVA and tau2 fixtures; Apache-2.0 for original project material"), "permissive_open");

  // Restricted and unknown compound expressions MUST NOT be classified as permissive (P1-01 regression)
  for (const restrictedCode of [
    "MIT + NO CLAUDE (MITNC-1.0)",
    "BSD-3-Clause + research use only",
    "BSD-3-Clause; noncommercial use only",
    "BSD-3-Clause + Non-Commercial",
    "MIT + custom restriction",
  ]) {
    assert.equal(classifyCodeLicense(restrictedCode), "custom_or_restricted", `Expected non-permissive code for: ${restrictedCode}`);
  }
  assert.equal(classifyCodeLicense("not stated"), "not_stated");

  for (const restrictedData of [
    "CC-BY-NC-4.0",
    "MIT + No Claude Exclusion",
    "MIT; model exclusions",
    "MIT; redistribution restrictions apply",
    "MIT + Apache-2.0; research only",
    "MIT; research-only",
    "MIT; non commercial use only",
    "MIT for metadata; Apache-2.0 for scripts; proprietary recordings",
  ]) {
    assert.equal(classifyDataLicense(restrictedData), "non_commercial_or_restricted", `Expected restricted data for: ${restrictedData}`);
  }
  assert.equal(classifyDataLicense("varies"), "varies_or_other");
  assert.equal(classifyDataLicense("MIT with unknown addendum"), "varies_or_other");
  assert.equal(classifyDataLicense("MIT; unrestricted metadata, terms vary"), "varies_or_other");

  // Verify the permissive spoken+tool+goal intersection actually drops when EVA uses any restricted compound license
  const baselinePermissive = report.intersection_gaps.find((g) => g.id === "spoken_tool_goal_permissive_licenses").count;
  for (const [field, value] of [
    ["code_license", "BSD-3-Clause + research use only"],
    ["code_license", "BSD-3-Clause; noncommercial use only"],
    ["data_license", "MIT + Apache-2.0; research only"],
    ["data_license", "MIT for metadata; Apache-2.0 for scripts; proprietary recordings"],
  ]) {
    const mutated = structuredClone(rows);
    const eva = mutated.find((r) => r.id === "eva");
    assert.ok(eva);
    eva[field] = value;
    const mutReport = analyzeCoverage(mutated, schema, { datasetSha25612: "deadbeef1234" });
    const mutPermissive = mutReport.intersection_gaps.find((g) => g.id === "spoken_tool_goal_permissive_licenses");
    assert.equal(mutPermissive.count, baselinePermissive - 1, `Expected permissive intersection to drop for ${field}=${value}`);
    assert.ok(!mutPermissive.matched_ids.includes("eva"));
  }
});

test("pct uses exact integer half-up rounding and mdCode/mdTableCode escape backticks and pipes properly", () => {
  assert.equal(pct(23, 80), 28.8);
  assert.equal(pct(0, 0), 0);
  assert.equal(mdCode("plain"), "`plain`");
  assert.equal(mdCode("has`tick"), "``has`tick``");
  assert.equal(mdCode("`edge`"), "`` `edge` ``");
  // Prose code spans must NOT escape pipes; table cell code spans MUST escape pipes
  assert.equal(mdCode("a|b"), "`a|b`");
  assert.equal(mdTableCode("a|b"), "`a\\|b`");
});

test("mutations propagate dynamically into JSON, Markdown, and SVG (zero hardcoded claims)", async () => {
  const [rows, schema] = await Promise.all([loadRows(), loadSchema()]);
  const baseline = analyzeCoverage(rows, schema, { datasetSha25612: "000000000000" });
  const mutated = structuredClone(rows);
  const n = mutated.length;
  const target = mutated.find(
    (r) =>
      r.audio_input === "yes" &&
      r.meeting_or_long_form === "yes" &&
      r.tool_use !== "yes" &&
      r.goal_completion !== "yes" &&
      r.computer_or_browser_action !== "yes",
  );
  assert.ok(target);
  target.tool_use = "yes";
  target.goal_completion = "yes";
  target.computer_or_browser_action = "yes";
  target.name = "Sample `Backtick` | Pipe <Test & Demo>";

  const report = analyzeCoverage(mutated, schema, { datasetSha25612: "abcdef012345" });
  for (const gapId of [
    "spoken_meeting_plus_tool_use",
    "spoken_meeting_plus_goal_completion",
    "spoken_meeting_plus_computer_action",
  ]) {
    const baseCount = baseline.intersection_gaps.find((g) => g.id === gapId).count;
    const mutCount = report.intersection_gaps.find((g) => g.id === gapId).count;
    assert.equal(mutCount, baseCount + 1, `Expected ${gapId} to increment by 1`);
  }

  const md = renderCoverageMarkdown(report);
  const remainingZero = report.intersection_gaps.filter((g) => g.count === 0);
  if (remainingZero.length === 0) {
    assert.ok(md.includes(`Zero-coverage intersections (\`0/${n}\`)**: none`));
  }
  assert.ok(md.includes("``Sample `Backtick` \\| Pipe <Test & Demo>``"));

  // Test prose vs table-cell pipe escaping independently of live catalog sparsity using an isolated 1-row fixture
  const singleRow = structuredClone(target);
  const singleReport = analyzeCoverage([singleRow], schema, { datasetSha25612: "111111111111" });
  const singleMd = renderCoverageMarkdown(singleReport);
  assert.ok(singleMd.includes("``Sample `Backtick` | Pipe <Test & Demo>``"), "Prose code span must keep unescaped pipe");
  assert.ok(singleMd.includes("| ``Sample `Backtick` \\| Pipe <Test & Demo>`` |"), "Table cell code span must escape pipe");

  const svg = renderCoverageSvg(report);
  assert.match(svg, /SHA-256 abcdef012345/);
  if (remainingZero.length === 0) {
    assert.ok(!svg.includes(`>0/${n}<`));
  }
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.trimEnd().endsWith("</svg>"));
});

test("SVG scales height dynamically and sums stacked bars to exact target width", async () => {
  const [rows, schema] = await Promise.all([loadRows(), loadSchema()]);
  const report = analyzeCoverage(rows, schema, { datasetSha25612: "1234567890ab" });
  // Expand to 12 synthetic dimensions with awkward counts (7, 5, 3, 2) to verify dynamic height & exact pixel sum
  const expanded = structuredClone(report);
  expanded.dataset_provenance.record_count = 17;
  expanded.dimension_coverage = Array.from({ length: 12 }, (_, idx) => ({
    field: `dim_${idx}`,
    label: `Dimension ${idx + 1}`,
    yes: 7,
    partial: 5,
    unclear: 3,
    no: 2,
    yes_pct: pct(7, 17),
    yes_or_partial_pct: pct(12, 17),
    yes_ids: [],
    partial_ids: [],
    unclear_ids: [],
  }));
  const svg = renderCoverageSvg(expanded);
  const heightMatch = svg.match(/height="(\d+)"/);
  assert.ok(heightMatch);
  const svgHeight = Number(heightMatch[1]);
  const lastRowY = 148 + 11 * 31 + 15;
  assert.ok(svgHeight - 25 > lastRowY, `SVG height ${svgHeight} must clear last row bottom ${lastRowY}`);

  // Verify every left-panel stacked bar row (x < 500) sums to exact barMaxW = 195
  for (let idx = 0; idx < 12; idx += 1) {
    const y = 148 + idx * 31;
    const widths = [...svg.matchAll(new RegExp(`<rect x="(\\d+)" y="${y}" width="(\\d+)" height="15"`, "g"))]
      .filter((m) => Number(m[1]) < 500)
      .map((m) => Number(m[2]));
    assert.equal(
      widths.reduce((a, b) => a + b, 0),
      195,
      `Row ${idx} stacked bar widths ${widths.join("+")} must equal 195`,
    );
  }
});

test("analyzeCoverage fails closed on schema-invalid rows", async () => {
  const [rows, schema] = await Promise.all([loadRows(), loadSchema()]);
  const bad = structuredClone(rows);
  bad[0].tool_use = "maybe";
  assert.throws(() => analyzeCoverage(bad, schema), /tool_use must be/);
});

function extractFirstColumnNames(markdown, tableHeaderPrefix) {
  const lines = markdown.split("\n");
  const start = lines.findIndex((line) => line.startsWith(tableHeaderPrefix));
  assert.notEqual(start, -1, `Could not find table header: ${tableHeaderPrefix}`);
  const names = [];
  for (let i = start + 2; i < lines.length; i += 1) {
    const line = lines[i].trim();
    if (!line.startsWith("|")) break;
    const firstCell = line.split("|")[1]?.trim() || "";
    const linkMatch = firstCell.match(/^\[([^\]]+)\]\([^)]+\)$/);
    names.push(linkMatch ? linkMatch[1] : firstCell);
  }
  return names;
}

test("README, docs/index, SOURCE_AUDIT, and CHOOSING guide stay synchronized with benchmarks.jsonl", async () => {
  const [rows, readme, docsIndex, sourceAudit, choosing] = await Promise.all([
    loadRows(),
    readFile(new URL("README.md", root), "utf8"),
    readFile(new URL("docs/index.md", root), "utf8"),
    readFile(new URL("docs/SOURCE_AUDIT.md", root), "utf8"),
    readFile(new URL("docs/CHOOSING_A_VOICE_AGENT_BENCHMARK.md", root), "utf8"),
  ]);

  const expectedNames = rows.map((r) => r.name);
  assert.deepEqual(extractFirstColumnNames(readme, "| Benchmark |"), expectedNames, "README table rows must match benchmarks.jsonl exactly");
  assert.deepEqual(extractFirstColumnNames(docsIndex, "| Benchmark |"), expectedNames, "docs/index.md table rows must match benchmarks.jsonl exactly");
  assert.deepEqual(extractFirstColumnNames(sourceAudit, "| Record |"), expectedNames, "docs/SOURCE_AUDIT.md rows must match benchmarks.jsonl exactly");

  // Verify AICC Bench license strings in SOURCE_AUDIT match benchmarks.jsonl verbatim
  const aicc = rows.find((r) => r.id === "aicc-bench");
  assert.ok(aicc);
  assert.ok(sourceAudit.includes(aicc.code_license), "SOURCE_AUDIT.md missing verbatim AICC code_license");
  assert.ok(sourceAudit.includes(aicc.data_license), "SOURCE_AUDIT.md missing verbatim AICC data_license");

  // Verify CHOOSING guide uses canonical OB-Voice-Latency URL and includes all 4 added benchmarks with exact source URLs
  assert.doesNotMatch(
    choosing,
    /github\.com\/openbenchmarks-labs\/voice-agent-latency/,
    "docs/CHOOSING_A_VOICE_AGENT_BENCHMARK.md contains stale OpenBenchmarks URL; use OB-Voice-Latency",
  );
  assert.match(choosing, /github\.com\/openbenchmarks-labs\/OB-Voice-Latency/);
  for (const id of [
    "aicc-bench",
    "notsofar-1",
    "mmau",
    "audiobench",
    "full-duplex-bench",
    "uro-bench",
    "sd-eval",
    "wildspeech-bench",
    "air-bench",
    "dynamic-superb",
    "speech-ifeval",
    "voxeval",
    "mmau-pro",
    "salmon",
    "slue",
    "adu-bench",
  ]) {
    const row = rows.find((r) => r.id === id);
    assert.ok(row);
    const canonicalUrl = row.github_url || row.huggingface_url;
    assert.ok(choosing.includes(row.name), `CHOOSING guide missing ${row.name}`);
    assert.ok(choosing.includes(canonicalUrl), `CHOOSING guide missing canonical URL ${canonicalUrl}`);
  }
});
