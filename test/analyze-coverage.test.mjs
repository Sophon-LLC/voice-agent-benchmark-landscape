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

test("license classification is mutually exclusive, complete, and rejects restricted variants", async () => {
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

  assert.equal(classifyCodeLicense("MIT"), "permissive_osi");
  assert.equal(classifyCodeLicense("MIT + NO CLAUDE (MITNC-1.0)"), "custom_or_restricted");
  assert.equal(classifyCodeLicense("BSD-3-Clause + Non-Commercial"), "custom_or_restricted");
  assert.equal(classifyCodeLicense("not stated"), "not_stated");
  assert.equal(classifyDataLicense("CC-BY-4.0"), "permissive_open");
  assert.equal(classifyDataLicense("CC-BY-NC-4.0"), "non_commercial_or_restricted");
  assert.equal(classifyDataLicense("MIT + No Claude Exclusion"), "non_commercial_or_restricted");
  assert.equal(classifyDataLicense("varies"), "varies_or_other");
});

test("mutations propagate dynamically into JSON, Markdown, and SVG (zero hardcoded claims)", async () => {
  const [rows, schema] = await Promise.all([loadRows(), loadSchema()]);
  const mutated = structuredClone(rows);
  const target = mutated.find((r) => r.id === "notsofar-1");
  assert.ok(target);
  target.tool_use = "yes";
  target.goal_completion = "yes";
  target.computer_or_browser_action = "yes";
  target.name = "NOTSOFAR-1 <Test & Demo>";

  const report = analyzeCoverage(mutated, schema, { datasetSha25612: "abcdef012345" });
  const meetingTool = report.intersection_gaps.find((g) => g.id === "spoken_meeting_plus_tool_use");
  const meetingGoal = report.intersection_gaps.find((g) => g.id === "spoken_meeting_plus_goal_completion");
  const meetingComp = report.intersection_gaps.find((g) => g.id === "spoken_meeting_plus_computer_action");
  assert.equal(meetingTool.count, 1);
  assert.equal(meetingGoal.count, 1);
  assert.equal(meetingComp.count, 1);

  const md = renderCoverageMarkdown(report);
  assert.match(md, /Zero-coverage intersections \(`0\/17`\)\*\*: none/);
  assert.match(md, /NOTSOFAR-1 <Test & Demo>/);

  const svg = renderCoverageSvg(report);
  assert.match(svg, /SHA-256 abcdef012345/);
  assert.doesNotMatch(svg, />0\/17</);
  assert.ok(svg.startsWith("<svg "));
  assert.ok(svg.trimEnd().endsWith("</svg>"));
});

test("analyzeCoverage fails closed on schema-invalid rows", async () => {
  const [rows, schema] = await Promise.all([loadRows(), loadSchema()]);
  const bad = structuredClone(rows);
  bad[0].tool_use = "maybe";
  assert.throws(() => analyzeCoverage(bad, schema), /tool_use must be/);
});

test("README, docs/index, SOURCE_AUDIT, and CHOOSING guide stay synchronized with benchmarks.jsonl", async () => {
  const [rows, readme, docsIndex, sourceAudit, choosing] = await Promise.all([
    loadRows(),
    readFile(new URL("README.md", root), "utf8"),
    readFile(new URL("docs/index.md", root), "utf8"),
    readFile(new URL("docs/SOURCE_AUDIT.md", root), "utf8"),
    readFile(new URL("docs/CHOOSING_A_VOICE_AGENT_BENCHMARK.md", root), "utf8"),
  ]);

  for (const row of rows) {
    assert.ok(readme.includes(row.name), `README.md is missing benchmark: ${row.name}`);
    assert.ok(docsIndex.includes(row.name), `docs/index.md is missing benchmark: ${row.name}`);
    assert.ok(sourceAudit.includes(row.name), `docs/SOURCE_AUDIT.md is missing benchmark: ${row.name}`);
  }

  assert.doesNotMatch(
    choosing,
    /github\.com\/openbenchmarks-labs\/voice-agent-latency/,
    "docs/CHOOSING_A_VOICE_AGENT_BENCHMARK.md contains stale OpenBenchmarks URL; use OB-Voice-Latency",
  );
  assert.match(choosing, /github\.com\/openbenchmarks-labs\/OB-Voice-Latency/);
});
