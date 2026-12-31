import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { dataPath, loadSchema, schemaFields } from "./data.mjs";
import { validateRows } from "./validate.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const OUTPUT_PATHS = {
  json: new URL("results/landscape-coverage-report.json", rootUrl),
  resultsMd: new URL("results/LANDSCAPE-COVERAGE-REPORT.md", rootUrl),
  docsMd: new URL("docs/LANDSCAPE_COVERAGE_REPORT.md", rootUrl),
  svg: new URL("docs/voice-benchmark-coverage-matrix.svg", rootUrl),
};

const DIMENSION_LABELS = {
  audio_input: "Spoken input",
  audio_output: "Spoken output",
  multi_turn: "Multi-turn",
  tool_use: "Tool use",
  goal_completion: "Goal completion",
  computer_or_browser_action: "Computer / browser action",
  meeting_or_long_form: "Meeting / long-form",
  real_time: "Real-time / streaming",
  public_data: "Public data",
};

// Conservative exact-match allowlists for permissive OSI code and open data licenses,
// including the two source-audited compound descriptions currently in data/benchmarks.jsonl.
// Any unrecognized or compound expression is routed to a non-permissive bucket by default.
const EXACT_PERMISSIVE_CODE_LICENSES = new Set([
  "mit",
  "apache-2.0",
  "bsd-3-clause",
  "bsd-2-clause",
  "isc",
  "bsd-3-clause main code; apache-2.0 notices for specified third-party files",
]);

const EXACT_PERMISSIVE_DATA_LICENSES = new Set([
  "mit",
  "apache-2.0",
  "cc-by-4.0",
  "cc0-1.0",
  "mit for ported eva and tau2 fixtures; apache-2.0 for original project material",
]);

const RESTRICTED_DATA_LICENSE_RE =
  /(?:\bnon[-\s]*commercial\b|\bnc\b|\bno\s+claude\b|\bexclusions?\b|\bresearch(?:[-\s]+use)?[-\s]+only\b|\bproprietary\b|\brestrict(?:ed|ions?|s)?\b|\bcommunity\s+licenses?\b)/i;

export function classifyCodeLicense(license) {
  const normalized = String(license || "").trim().toLowerCase();
  if (normalized === "not stated") return "not_stated";
  if (EXACT_PERMISSIVE_CODE_LICENSES.has(normalized)) return "permissive_osi";
  return "custom_or_restricted";
}

export function classifyDataLicense(license) {
  const normalized = String(license || "").trim().toLowerCase();
  if (EXACT_PERMISSIVE_DATA_LICENSES.has(normalized)) return "permissive_open";
  if (RESTRICTED_DATA_LICENSE_RE.test(normalized)) return "non_commercial_or_restricted";
  return "varies_or_other";
}

export function pct(count, total) {
  if (total === 0) return 0;
  return Math.round((count * 1000) / total) / 10;
}

function escapeXml(value) {
  return String(value)
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&apos;");
}

function escapeMdText(value) {
  return String(value).replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
}

export function mdCode(value) {
  const safe = String(value).replace(/[\r\n]+/g, " ");
  const runs = safe.match(/`+/g);
  const maxRun = runs ? Math.max(...runs.map((r) => r.length)) : 0;
  const fence = "`".repeat(maxRun + 1);
  const needsPad = safe.startsWith("`") || safe.endsWith("`") || (safe.startsWith(" ") && safe.endsWith(" "));
  return needsPad ? `${fence} ${safe} ${fence}` : `${fence}${safe}${fence}`;
}

export function mdTableCode(value) {
  return mdCode(String(value).replaceAll("|", "\\|"));
}

export function parseJsonlRows(rawText) {
  if (rawText.trim() === "") return [];
  return rawText.trim().split("\n").map((line, index) => {
    try {
      return JSON.parse(line);
    } catch (error) {
      throw new Error(`Line ${index + 1} is not valid JSON: ${error.message}`);
    }
  });
}

export function analyzeCoverage(rows, schema, { datasetSha25612 = null, today = new Date().toISOString().slice(0, 10) } = {}) {
  const validated = validateRows(rows, schema, today);
  const total = validated.length;

  const coverageFields = schemaFields(schema).filter((field) => schema.properties[field].$ref === "#/$defs/coverage");

  const dates = [...new Set(validated.map((r) => r.last_verified))].sort();
  const verificationCounts = Object.fromEntries(
    dates.map((d) => [d, validated.filter((r) => r.last_verified === d).length]),
  );

  const dimensionCoverage = coverageFields.map((field) => {
    const yesRows = validated.filter((r) => r[field] === "yes");
    const partialRows = validated.filter((r) => r[field] === "partial");
    const noRows = validated.filter((r) => r[field] === "no");
    const unclearRows = validated.filter((r) => r[field] === "unclear");
    return {
      field,
      label: DIMENSION_LABELS[field] || field,
      yes: yesRows.length,
      partial: partialRows.length,
      no: noRows.length,
      unclear: unclearRows.length,
      yes_pct: pct(yesRows.length, total),
      yes_or_partial_pct: pct(yesRows.length + partialRows.length, total),
      yes_ids: yesRows.map((r) => r.id),
      partial_ids: partialRows.map((r) => r.id),
      unclear_ids: unclearRows.map((r) => r.id),
    };
  });

  const gapDefinitions = [
    {
      id: "spoken_tool_use",
      label: "Spoken input + tool use",
      predicate: (r) => r.audio_input === "yes" && r.tool_use === "yes",
    },
    {
      id: "spoken_e2e_realtime_tool_goal",
      label: "Spoken in/out + real-time + tool + goal",
      predicate: (r) =>
        r.audio_input === "yes" &&
        r.audio_output === "yes" &&
        r.real_time === "yes" &&
        r.tool_use === "yes" &&
        r.goal_completion === "yes",
    },
    {
      id: "spoken_tool_goal_permissive_licenses",
      label: "Spoken + tool + goal (permissive code & data)",
      predicate: (r) =>
        r.audio_input === "yes" &&
        r.tool_use === "yes" &&
        r.goal_completion === "yes" &&
        classifyCodeLicense(r.code_license) === "permissive_osi" &&
        classifyDataLicense(r.data_license) === "permissive_open",
    },
    {
      id: "spoken_meeting_or_long_form",
      label: "Spoken input + meeting / long-form",
      predicate: (r) => r.audio_input === "yes" && r.meeting_or_long_form === "yes",
      partial_predicate: (r) => r.audio_input === "yes" && r.meeting_or_long_form === "partial",
      transcript_only_predicate: (r) => r.audio_input === "no" && r.meeting_or_long_form === "yes",
    },
    {
      id: "spoken_computer_or_browser_action",
      label: "Spoken input + computer / browser action",
      predicate: (r) => r.audio_input === "yes" && r.computer_or_browser_action === "yes",
    },
    {
      id: "spoken_meeting_plus_tool_use",
      label: "Spoken + meeting / long-form + tool use",
      predicate: (r) => r.audio_input === "yes" && r.meeting_or_long_form === "yes" && r.tool_use === "yes",
    },
    {
      id: "spoken_meeting_plus_goal_completion",
      label: "Spoken + meeting / long-form + goal completion",
      predicate: (r) => r.audio_input === "yes" && r.meeting_or_long_form === "yes" && r.goal_completion === "yes",
    },
    {
      id: "spoken_meeting_plus_computer_action",
      label: "Spoken + meeting / long-form + computer action",
      predicate: (r) =>
        r.audio_input === "yes" && r.meeting_or_long_form === "yes" && r.computer_or_browser_action === "yes",
    },
  ];

  const intersectionGaps = gapDefinitions.map((def) => {
    const matched = validated.filter(def.predicate);
    const entry = {
      id: def.id,
      label: def.label,
      count: matched.length,
      total,
      pct: pct(matched.length, total),
      matched_ids: matched.map((r) => r.id),
      matched_names: matched.map((r) => r.name),
    };
    if (def.partial_predicate) {
      entry.partial_ids = validated.filter(def.partial_predicate).map((r) => r.id);
    }
    if (def.transcript_only_predicate) {
      entry.transcript_only_ids = validated.filter(def.transcript_only_predicate).map((r) => r.id);
    }
    return entry;
  });

  const codeBuckets = { permissive_osi: [], custom_or_restricted: [], not_stated: [] };
  const dataBuckets = { permissive_open: [], non_commercial_or_restricted: [], varies_or_other: [] };
  for (const row of validated) {
    codeBuckets[classifyCodeLicense(row.code_license)].push(row.id);
    dataBuckets[classifyDataLicense(row.data_license)].push(row.id);
  }

  const ghRows = validated.filter((r) => Boolean(r.github_url));
  const hfRows = validated.filter((r) => Boolean(r.huggingface_url));
  const paperRows = validated.filter((r) => Boolean(r.paper_url));
  const allThreeRows = validated.filter((r) => Boolean(r.github_url && r.huggingface_url && r.paper_url));

  return {
    report: "Voice Agent Benchmark Landscape — Reproducible Coverage Gap & Open-Access Audit",
    methodology_boundary:
      "Computed deterministically from data/benchmarks.jsonl after schema validation. Measures published evaluation scope and documented source/license strings across the catalog; does not rank benchmark or product quality and is not legal advice.",
    dataset_provenance: {
      record_count: total,
      dataset_sha256_12: datasetSha25612,
      earliest_verified: dates[0],
      latest_verified: dates[dates.length - 1],
      verification_date_counts: verificationCounts,
    },
    dimension_coverage: dimensionCoverage,
    intersection_gaps: intersectionGaps,
    artifact_access: {
      github_url_count: ghRows.length,
      huggingface_url_count: hfRows.length,
      paper_url_count: paperRows.length,
      all_three_sources_count: allThreeRows.length,
      all_three_sources_ids: allThreeRows.map((r) => r.id),
      public_data_yes_count: validated.filter((r) => r.public_data === "yes").length,
      public_data_partial_count: validated.filter((r) => r.public_data === "partial").length,
    },
    license_overview: {
      note: "Conservative exact-allowlist classification of documented license metadata only; unrecognized compound expressions are treated as non-permissive. Always inspect upstream LICENSE files before reuse.",
      code_license: {
        permissive_osi_count: codeBuckets.permissive_osi.length,
        permissive_osi_ids: codeBuckets.permissive_osi,
        custom_or_restricted_count: codeBuckets.custom_or_restricted.length,
        custom_or_restricted_ids: codeBuckets.custom_or_restricted,
        not_stated_count: codeBuckets.not_stated.length,
        not_stated_ids: codeBuckets.not_stated,
      },
      data_license: {
        permissive_open_count: dataBuckets.permissive_open.length,
        permissive_open_ids: dataBuckets.permissive_open,
        non_commercial_or_restricted_count: dataBuckets.non_commercial_or_restricted.length,
        non_commercial_or_restricted_ids: dataBuckets.non_commercial_or_restricted,
        varies_or_other_count: dataBuckets.varies_or_other.length,
        varies_or_other_ids: dataBuckets.varies_or_other,
      },
    },
  };
}

export function renderCoverageMarkdown(
  report,
  {
    svgPath = "../docs/voice-benchmark-coverage-matrix.svg",
    datasetLink = "../data/benchmarks.jsonl",
    jsonLink = "landscape-coverage-report.json",
  } = {},
) {
  const p = report.dataset_provenance;
  const n = p.record_count;
  const a = report.artifact_access;
  const lic = report.license_overview;
  const zeroGaps = report.intersection_gaps.filter((g) => g.count === 0);
  const sparseGaps = report.intersection_gaps.filter((g) => g.count > 0 && g.count <= 2);

  const zeroGapSummary =
    zeroGaps.length > 0
      ? zeroGaps.map((g) => `**${escapeMdText(g.label)}** (${mdCode(`0/${n}`)})`).join(", ")
      : "none";
  const sparseGapSummary =
    sparseGaps.length > 0
      ? sparseGaps
          .map((g) => `**${escapeMdText(g.label)}** (${mdCode(`${g.count}/${n}`)}: ${g.matched_names.map((x) => mdCode(x)).join(", ")})`)
          .join("; ")
      : "none";

  const lines = [
    "# Voice Agent Benchmark Landscape — Coverage Gap & Open-Access Audit",
    "",
    `> **Reproducible Provenance**: Generated deterministically from [\`data/benchmarks.jsonl\`](${datasetLink}) (\`${n}\` schema-validated records · SHA-256 prefix \`${p.dataset_sha256_12 || "n/a"}\` · verified dates \`${p.earliest_verified}\` to \`${p.latest_verified}\`) · Machine-readable output: [\`landscape-coverage-report.json\`](${jsonLink}).`,
    "",
    `![Voice Agent Benchmark Coverage Matrix (${n} Source-Audited Benchmarks)](${svgPath})`,
    "",
    "## Key Empirical Findings",
    "",
    `- **Zero-coverage intersections (\`0/${n}\`)**: ${zeroGapSummary}.`,
    `- **Sparse intersections (\`1–2/${n}\`)**: ${sparseGapSummary}.`,
    `- **First-party artifact availability**: \`${a.github_url_count}/${n}\` publish a GitHub repository, \`${a.huggingface_url_count}/${n}\` publish a Hugging Face dataset card, \`${a.paper_url_count}/${n}\` link a paper/arXiv preprint, and \`${a.all_three_sources_count}/${n}\` provide all three (\`${a.public_data_yes_count}/${n}\` \`public_data=yes\`, \`${a.public_data_partial_count}/${n}\` \`partial\`).`,
    `- **Documented license readiness (not legal advice)**: \`${lic.code_license.permissive_osi_count}/${n}\` match recognized permissive OSI code licenses (MIT / Apache-2.0 / BSD-2/3-Clause / ISC), while \`${lic.code_license.custom_or_restricted_count}/${n}\` use custom, compound, or restricted terms and \`${lic.code_license.not_stated_count}/${n}\` are \`not stated\`. For datasets, \`${lic.data_license.permissive_open_count}/${n}\` match recognized permissive open data licenses (MIT / Apache-2.0 / CC-BY-4.0 / CC0-1.0), \`${lic.data_license.non_commercial_or_restricted_count}/${n}\` carry non-commercial, research-only, proprietary, or other restricted terms, and \`${lic.data_license.varies_or_other_count}/${n}\` are \`varies\` / \`other\`.`,
    "",
    `## 1. Per-Dimension Coverage Breakdown (\`${n}\` Benchmarks)`,
    "",
    "| Evaluation Dimension | `yes` | `partial` | `no` | `unclear` | `yes` % | `yes + partial` % |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const d of report.dimension_coverage) {
    lines.push(
      `| ${escapeMdText(d.label)} (${mdTableCode(d.field)}) | \`${d.yes}/${n}\` | \`${d.partial}\` | \`${d.no}\` | \`${d.unclear}\` | \`${d.yes_pct.toFixed(1)}%\` | \`${d.yes_or_partial_pct.toFixed(1)}%\` |`,
    );
  }

  lines.push(
    "",
    `## 2. Multi-Dimensional Evaluation Gaps (\`${n}\` Benchmarks)`,
    "",
    "| Combined Evaluation Requirement | Coverage | Share | Matching Benchmarks |",
    "| --- | :---: | :---: | --- |",
  );

  for (const g of report.intersection_gaps) {
    const names = g.matched_names.length > 0 ? g.matched_names.map((x) => mdTableCode(x)).join(", ") : "_None (0 matching benchmarks)_";
    const extras = [];
    if (g.partial_ids?.length) extras.push(`partial: ${g.partial_ids.map((x) => mdTableCode(x)).join(", ")}`);
    if (g.transcript_only_ids?.length) extras.push(`transcript-only: ${g.transcript_only_ids.map((x) => mdTableCode(x)).join(", ")}`);
    const detail = extras.length > 0 ? `${names} (${extras.join("; ")})` : names;
    lines.push(`| ${escapeMdText(g.label)} | **\`${g.count}/${g.total}\`** | \`${g.pct.toFixed(1)}%\` | ${detail} |`);
  }

  lines.push(
    "",
    "## 3. Source & License Openness Breakdown",
    "",
    `> ${escapeMdText(lic.note)}`,
    "",
    "| Category | Count | Benchmark IDs |",
    "| --- | :---: | --- |",
    `| Code: Permissive OSI (\`MIT\` / \`Apache-2.0\` / \`BSD-2/3-Clause\` / \`ISC\`) | \`${lic.code_license.permissive_osi_count}/${n}\` | ${lic.code_license.permissive_osi_ids.map((x) => mdTableCode(x)).join(", ") || "none"} |`,
    `| Code: Custom, compound, or restricted terms | \`${lic.code_license.custom_or_restricted_count}/${n}\` | ${lic.code_license.custom_or_restricted_ids.map((x) => mdTableCode(x)).join(", ") || "none"} |`,
    `| Code: \`not stated\` | \`${lic.code_license.not_stated_count}/${n}\` | ${lic.code_license.not_stated_ids.map((x) => mdTableCode(x)).join(", ") || "none"} |`,
    `| Data: Permissive open (\`MIT\` / \`Apache-2.0\` / \`CC-BY-4.0\` / \`CC0-1.0\`) | \`${lic.data_license.permissive_open_count}/${n}\` | ${lic.data_license.permissive_open_ids.map((x) => mdTableCode(x)).join(", ") || "none"} |`,
    `| Data: Non-commercial, research-only, proprietary, or other restricted terms | \`${lic.data_license.non_commercial_or_restricted_count}/${n}\` | ${lic.data_license.non_commercial_or_restricted_ids.map((x) => mdTableCode(x)).join(", ") || "none"} |`,
    `| Data: \`varies\` or \`other\` | \`${lic.data_license.varies_or_other_count}/${n}\` | ${lic.data_license.varies_or_other_ids.map((x) => mdTableCode(x)).join(", ") || "none"} |`,
    "",
    "## 4. Reproduce Locally",
    "",
    "```bash",
    "# Regenerate JSON, Markdown, and SVG deterministically from data/benchmarks.jsonl",
    "npm run analyze",
    "",
    "# Verify committed reports match data/benchmarks.jsonl byte-for-byte",
    "npm run analyze:check",
    "```",
    "",
  );

  return lines.join("\n");
}

export function renderCoverageSvg(report) {
  const n = report.dataset_provenance.record_count;
  const dims = report.dimension_coverage;
  const gaps = report.intersection_gaps;

  const width = 1020;
  const dimRowStep = 31;
  const gapRowStep = 35;
  const contentHeight = Math.max(dims.length * dimRowStep, gaps.length * gapRowStep);
  const panelHeight = Math.max(370, contentHeight + 92);
  const height = panelHeight + 100;
  const barMaxW = 195;

  const dimRowsSvg = dims
    .map((d, idx) => {
      const y = 148 + idx * dimRowStep;
      // Cumulative endpoint rounding guarantees wYes + wPart + wUnc + wNo === barMaxW.
      const e1 = n > 0 ? Math.round((d.yes / n) * barMaxW) : 0;
      const e2 = n > 0 ? Math.round(((d.yes + d.partial) / n) * barMaxW) : 0;
      const e3 = n > 0 ? Math.round(((d.yes + d.partial + d.unclear) / n) * barMaxW) : 0;
      const e4 = n > 0 ? barMaxW : 0;
      const wYes = e1;
      const wPart = e2 - e1;
      const wUnc = e3 - e2;
      const wNo = e4 - e3;
      const x0 = 205;
      const stat = d.partial > 0 ? `${d.yes}/${n} (+${d.partial}p)` : `${d.yes}/${n}`;
      return [
        `  <text x="36" y="${y + 12}" fill="#cbd5e1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="11.5">${escapeXml(d.label)}</text>`,
        wYes > 0 ? `  <rect x="${x0}" y="${y}" width="${wYes}" height="15" rx="2" fill="#10b981"/>` : "",
        wPart > 0 ? `  <rect x="${x0 + e1}" y="${y}" width="${wPart}" height="15" fill="#f59e0b"/>` : "",
        wUnc > 0 ? `  <rect x="${x0 + e2}" y="${y}" width="${wUnc}" height="15" fill="#a855f7"/>` : "",
        wNo > 0 ? `  <rect x="${x0 + e3}" y="${y}" width="${wNo}" height="15" rx="2" fill="#334155"/>` : "",
        `  <text x="${x0 + barMaxW + 10}" y="${y + 12}" fill="#e2e8f0" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10.5" font-weight="700">${escapeXml(stat)}</text>`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const gapBarMaxW = 110;
  const gapRowsSvg = gaps
    .map((g, idx) => {
      const y = 148 + idx * gapRowStep;
      const wVal = g.total > 0 ? Math.round((g.count / g.total) * gapBarMaxW) : 0;
      const fill = g.count === 0 ? "#ef4444" : g.count <= 2 ? "#f97316" : "#38bdf8";
      const textFill = g.count === 0 ? "#fca5a5" : g.count <= 2 ? "#fdba74" : "#7dd3fc";
      const bx = 830;
      return [
        `  <text x="530" y="${y + 12}" fill="#cbd5e1" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="11">${escapeXml(g.label)}</text>`,
        `  <rect x="${bx}" y="${y}" width="${gapBarMaxW}" height="15" rx="3" fill="#0f172a" stroke="#334155" stroke-width="1"/>`,
        wVal > 0 ? `  <rect x="${bx}" y="${y}" width="${Math.max(4, wVal)}" height="15" rx="3" fill="${fill}"/>` : "",
        `  <text x="${bx + gapBarMaxW + 10}" y="${y + 12}" fill="${textFill}" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10.5" font-weight="700">${escapeXml(`${g.count}/${g.total}`)}</text>`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n");

  const subtitle = `${n} source-audited public voice-agent benchmarks (data/benchmarks.jsonl · SHA-256 ${report.dataset_provenance.dataset_sha256_12 || "n/a"})`;

  return `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 ${width} ${height}" width="${width}" height="${height}" role="img" aria-labelledby="title desc">
  <title id="title">${escapeXml(`Voice Agent Benchmark Coverage Matrix (${n} Benchmarks)`)}</title>
  <desc id="desc">${escapeXml(`Per-dimension evaluation coverage and multi-dimensional white-space gaps across ${n} source-audited public voice benchmarks.`)}</desc>
  <rect width="${width}" height="${height}" rx="14" fill="#0f172a"/>

  <text x="32" y="38" fill="#f8fafc" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="18" font-weight="700">Voice Agent Benchmark Landscape — Coverage &amp; Evaluation Gaps</text>
  <text x="32" y="58" fill="#94a3b8" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="11">${escapeXml(subtitle)}</text>

  <!-- Left Panel: Per-Dimension Coverage -->
  <rect x="24" y="76" width="474" height="${panelHeight}" rx="10" fill="#1e293b" stroke="#334155"/>
  <text x="36" y="102" fill="#e2e8f0" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="13.5" font-weight="700">1. Capability Coverage Across ${n} Public Benchmarks</text>

  <!-- Legend -->
  <rect x="36" y="114" width="10" height="10" rx="2" fill="#10b981"/>
  <text x="51" y="123" fill="#94a3b8" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10">Yes</text>
  <rect x="86" y="114" width="10" height="10" rx="2" fill="#f59e0b"/>
  <text x="101" y="123" fill="#94a3b8" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10">Partial</text>
  <rect x="158" y="114" width="10" height="10" rx="2" fill="#a855f7"/>
  <text x="173" y="123" fill="#94a3b8" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10">Unclear</text>
  <rect x="232" y="114" width="10" height="10" rx="2" fill="#334155"/>
  <text x="247" y="123" fill="#94a3b8" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="10">No</text>

${dimRowsSvg}

  <!-- Right Panel: Multi-Dimensional Gaps -->
  <rect x="514" y="76" width="482" height="${panelHeight}" rx="10" fill="#1e293b" stroke="#334155"/>
  <text x="530" y="102" fill="#e2e8f0" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="13.5" font-weight="700">2. Multi-Dimensional Evaluation Gaps</text>
  <text x="530" y="122" fill="#94a3b8" font-family="-apple-system,BlinkMacSystemFont,Segoe UI,Roboto,sans-serif" font-size="10.5">Benchmarks satisfying combined real-world criteria (red = 0/${n})</text>

${gapRowsSvg}

  <text x="32" y="${height - 10}" fill="#64748b" font-family="ui-monospace,SFMono-Regular,Menlo,monospace" font-size="9.5">Generated by scripts/analyze-coverage.mjs · MIT · Scope map, not a product leaderboard</text>
</svg>
`;
}

export async function buildArtifacts({ today = new Date().toISOString().slice(0, 10) } = {}) {
  // Single immutable read guarantees datasetSha25612 and parsed rows come from the exact same bytes.
  const [rawData, schema] = await Promise.all([readFile(dataPath, "utf8"), loadSchema()]);
  const datasetSha25612 = createHash("sha256").update(rawData, "utf8").digest("hex").slice(0, 12);
  const rows = parseJsonlRows(rawData);
  const report = analyzeCoverage(rows, schema, { datasetSha25612, today });
  return {
    report,
    json: `${JSON.stringify(report, null, 2)}\n`,
    resultsMd: renderCoverageMarkdown(report, {
      svgPath: "../docs/voice-benchmark-coverage-matrix.svg",
      datasetLink: "../data/benchmarks.jsonl",
      jsonLink: "landscape-coverage-report.json",
    }),
    docsMd: renderCoverageMarkdown(report, {
      svgPath: "voice-benchmark-coverage-matrix.svg",
      datasetLink: `${REPO_BLOB_BASE}/data/benchmarks.jsonl`,
      jsonLink: `${REPO_BLOB_BASE}/results/landscape-coverage-report.json`,
    }),
    svg: renderCoverageSvg(report),
  };
}

async function main() {
  const args = process.argv.slice(2);
  const checkOnly = args.includes("--check");
  const stdoutJson = args.includes("--stdout") && args[args.indexOf("--stdout") + 1] === "json";

  for (let i = 0; i < args.length; i += 1) {
    if (args[i] === "--check") continue;
    if (args[i] === "--stdout" && args[i + 1] === "json") {
      i += 1;
      continue;
    }
    throw new Error(`Unknown argument: ${args[i]}`);
  }
  if (checkOnly && stdoutJson) {
    throw new Error("--check and --stdout json cannot be combined");
  }

  const artifacts = await buildArtifacts();

  if (stdoutJson) {
    process.stdout.write(artifacts.json);
    return;
  }

  if (checkOnly) {
    const stale = [];
    for (const [key, url] of Object.entries(OUTPUT_PATHS)) {
      let existing = null;
      try {
        existing = await readFile(url, "utf8");
      } catch (error) {
        const reason = error?.code === "ENOENT" ? "missing" : `unreadable: ${error?.code || error?.message}`;
        stale.push(`${fileURLToPath(url)} (${reason})`);
        continue;
      }
      if (existing !== artifacts[key]) {
        stale.push(`${fileURLToPath(url)} (out of date)`);
      }
    }
    if (stale.length > 0) {
      throw new Error(`Coverage artifacts are stale — run \`npm run analyze\`:\n- ${stale.join("\n- ")}`);
    }
    console.log(`Verified ${Object.keys(OUTPUT_PATHS).length} coverage artifacts match data/benchmarks.jsonl (${artifacts.report.dataset_provenance.record_count} records).`);
    return;
  }

  for (const [key, url] of Object.entries(OUTPUT_PATHS)) {
    const filePath = fileURLToPath(url);
    await mkdir(dirname(filePath), { recursive: true });
    await writeFile(filePath, artifacts[key], "utf8");
  }
  console.log(`Wrote coverage audit (${artifacts.report.dataset_provenance.record_count} records, SHA-256 ${artifacts.report.dataset_provenance.dataset_sha256_12}).`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
