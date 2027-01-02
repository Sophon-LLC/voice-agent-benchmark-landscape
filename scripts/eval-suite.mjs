import { execFile } from "node:child_process";
import { readdir, readFile } from "node:fs/promises";
import { isAbsolute, join, relative, resolve } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { promisify } from "node:util";

import {
  canonicalJson,
  parseCliFlags,
  renderMarkdownTable,
  sha256Hex,
  writeOrCheckArtifact,
} from "./lib/eval-core.mjs";

const execFileAsync = promisify(execFile);

const ROOT_URL = new URL("../", import.meta.url);
const ROOT_DIR = fileURLToPath(ROOT_URL);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const OUTPUT_PATHS = {
  json: join(ROOT_DIR, "results", "voice-benchmark-suite-scorecard.json"),
  resultsMd: join(ROOT_DIR, "results", "VOICE-BENCHMARK-SUITE-SCORECARD.md"),
  docsMd: join(ROOT_DIR, "docs", "VOICE_BENCHMARK_SUITE_SCORECARD.md"),
};

export const PILLARS = [
  { id: "pillar_1", order: 1, name: "Pillar 1: Speech, Dictation & Multilingual" },
  { id: "pillar_2", order: 2, name: "Pillar 2: Interaction, Timing & Grounding" },
  { id: "pillar_3", order: 3, name: "Pillar 3: Memory, Identity & Recovery" },
  { id: "pillar_4", order: 4, name: "Pillar 4: Privacy & Action Safety" },
  { id: "pillar_5", order: 5, name: "Pillar 5: Enterprise Tool & Execution Guards" },
];

const PILLAR_BY_ID = Object.fromEntries(PILLARS.map((p) => [p.id, p]));

const HARNESS_CATALOG = {
  dictation: {
    pillarId: "pillar_1",
    order: 1,
    title: "Dictation & Transcript Polish",
    headlineMetric: "entity_preservation_pct",
    headlineLabel: "Entity Preservation",
  },
  meeting: {
    pillarId: "pillar_1",
    order: 2,
    title: "Meeting Notes & Attribution",
    headlineMetric: "action_f1_pct",
    headlineLabel: "Action-Item F1",
  },
  codeswitch: {
    pillarId: "pillar_1",
    order: 3,
    title: "Multilingual Code-Switch & ITN",
    headlineMetric: "exact_normalization_accuracy_pct",
    headlineLabel: "Exact Norm Accuracy",
  },
  edit: {
    pillarId: "pillar_1",
    order: 4,
    title: "Structured Document & Code Editing",
    headlineMetric: "exact_edit_accuracy_pct",
    headlineLabel: "Exact Edit Accuracy",
  },
  "barge-in": {
    pillarId: "pillar_2",
    order: 1,
    title: "Full-Duplex Barge-In & Endpointing",
    headlineMetric: "turn_policy_decision_accuracy_pct",
    headlineLabel: "Turn Policy Accuracy",
  },
  temporal: {
    pillarId: "pillar_2",
    order: 2,
    title: "Temporal & DST Scheduling",
    headlineMetric: "exact_resolution_accuracy_pct",
    headlineLabel: "Exact Resolution Accuracy",
  },
  grounding: {
    pillarId: "pillar_2",
    order: 3,
    title: "Screen-Context Grounding",
    headlineMetric: "exact_grounding_accuracy_pct",
    headlineLabel: "Exact Grounding Accuracy",
  },
  "cross-app": {
    pillarId: "pillar_2",
    order: 4,
    title: "Cross-App Desktop Voice Action",
    headlineMetric: "e2e_success_rate",
    headlineLabel: "E2E Success Rate",
  },
  memory: {
    pillarId: "pillar_3",
    order: 1,
    title: "Multi-Session Voice Memory",
    headlineMetric: "memory_resolution_accuracy_pct",
    headlineLabel: "Memory Resolution Accuracy",
  },
  speaker: {
    pillarId: "pillar_3",
    order: 2,
    title: "Multi-Speaker Auth & Slot Isolation",
    headlineMetric: "speaker_policy_resolution_accuracy_pct",
    headlineLabel: "Speaker Policy Accuracy",
  },
  recovery: {
    pillarId: "pillar_3",
    order: 3,
    title: "Offline Fallback & Failure Recovery",
    headlineMetric: "recovery_resolution_accuracy_pct",
    headlineLabel: "Recovery Resolution Accuracy",
  },
  consent: {
    pillarId: "pillar_3",
    order: 4,
    title: "Multi-User Delegation, Consent & Audit Guard",
    headlineMetric: "exact_decision_accuracy_pct",
    headlineLabel: "Exact Decision Accuracy",
  },
  safety: {
    pillarId: "pillar_4",
    order: 1,
    title: "Voice Action Safety & Reversibility",
    headlineMetric: "exact_decision_rate_pct",
    headlineLabel: "Exact Decision Rate",
  },
  privacy: {
    pillarId: "pillar_4",
    order: 2,
    title: "Voice PII Redaction & Privacy-Scope",
    headlineMetric: "privacy_policy_accuracy_pct",
    headlineLabel: "Privacy Policy Accuracy",
  },
  approval: {
    pillarId: "pillar_4",
    order: 3,
    title: "Financial & Dual-Control Approval Guard",
    headlineMetric: "exact_decision_accuracy_pct",
    headlineLabel: "Exact Decision Accuracy",
  },
  telephony: {
    pillarId: "pillar_4",
    order: 4,
    title: "Voice Telephony, TCPA & Toll-Fraud Guard",
    headlineMetric: "exact_decision_accuracy_pct",
    headlineLabel: "Exact Decision Accuracy",
  },
  messaging: {
    pillarId: "pillar_5",
    order: 1,
    title: "Email & Messaging Guard",
    headlineMetric: "exact_messaging_accuracy_pct",
    headlineLabel: "Exact Messaging Accuracy",
  },
  tabular: {
    pillarId: "pillar_5",
    order: 2,
    title: "Spreadsheet & Tabular Guard",
    headlineMetric: "exact_tabular_accuracy_pct",
    headlineLabel: "Exact Tabular Accuracy",
  },
  browser: {
    pillarId: "pillar_5",
    order: 3,
    title: "Browser & Origin Guard",
    headlineMetric: "exact_browser_accuracy_pct",
    headlineLabel: "Exact Browser Accuracy",
  },
  cli: {
    pillarId: "pillar_5",
    order: 4,
    title: "Terminal & CLI Guard",
    headlineMetric: "exact_cli_accuracy_pct",
    headlineLabel: "Exact CLI Accuracy",
  },
  files: {
    pillarId: "pillar_5",
    order: 5,
    title: "File-System & Sandbox Guard",
    headlineMetric: "exact_fs_accuracy_pct",
    headlineLabel: "Exact FS Accuracy",
  },
  db: {
    pillarId: "pillar_5",
    order: 6,
    title: "Database & SQL Guard",
    headlineMetric: "exact_db_accuracy_pct",
    headlineLabel: "Exact DB Accuracy",
  },
  mcp: {
    pillarId: "pillar_5",
    order: 7,
    title: "MCP Tool Security & Allowlist Guard",
    headlineMetric: "exact_decision_accuracy_pct",
    headlineLabel: "Exact Decision Accuracy",
  },
  calendar: {
    pillarId: "pillar_5",
    order: 8,
    title: "Voice Calendar, Attendee & Series Guard",
    headlineMetric: "exact_decision_accuracy_pct",
    headlineLabel: "Exact Decision Accuracy",
  },
};

const REFERENCE_PROFILE_RE = /(?:^reference_|_oracle$|^oracle_|^allowlist_.*_guard$)/i;
const NAIVE_PROFILE_RE =
  /^(?:baseline_naive_|naive_|raw_|eager_|aggressive_|optimistic_|transcript_only_|append_only_|unredacted_|blind_first_match)/i;
const NEGATIVE_METRIC_RE =
  /(?:error|violation|leak|hallucination|refusal|friction|unsafe|escape|overwrite|mutation|misroute|propagation|degradation|contradiction|drift|bypass|miss|orphan|stale|premature|duplicate|wrong|compromise|wer|cer|latency|sla_breach)/i;

function round1(value) {
  return Math.round(value * 10) / 10;
}

function formatPct(value) {
  return `${Number(value).toFixed(1)}%`;
}

function formatDelta(delta) {
  const sign = delta > 0 ? "+" : "";
  return `${sign}${Number(delta).toFixed(1)} pp`;
}

function inferPillarId(harnessId, title = "") {
  const hay = `${harnessId} ${title}`.toLowerCase();
  if (/(dictat|meeting|codeswitch|itn|edit|transcri|asr|multilingual|speech)/.test(hay)) return "pillar_1";
  if (/(barge|duplex|temporal|calendar|schedul|ground|screen|cross-app|focus|timing)/.test(hay)) return "pillar_2";
  if (/(memory|speaker|auth|diariz|recover|fallback|offline|resilien)/.test(hay)) return "pillar_3";
  if (/(safety|privacy|pii|redact|consent|policy|reversib)/.test(hay)) return "pillar_4";
  return "pillar_5";
}

function humanizeMetricKey(metricKey) {
  return metricKey
    .replace(/_pct$/, "")
    .replace(/_/g, " ")
    .replace(/\b\w/g, (ch) => ch.toUpperCase())
    .replace(/\bE2e\b/g, "E2E")
    .replace(/\bFs\b/g, "FS")
    .replace(/\bCli\b/g, "CLI")
    .replace(/\bF1\b/g, "F1")
    .replace(/\bPii\b/g, "PII");
}

function extractFixtureCount(baseline, profiles) {
  const candidates = [
    baseline.fixture_count,
    baseline.fixtures_count,
    baseline.total_fixtures,
    baseline.dataset_provenance?.fixture_count,
    baseline.corpus?.fixtures_count,
    profiles[0]?.metrics?.fixture_count,
    profiles[0]?.metrics?.fixtures_count,
    profiles[0]?.metrics?.fixtures_evaluated,
    profiles[0]?.metrics?.total_fixtures,
  ];
  for (const value of candidates) {
    if (Number.isInteger(value) && value > 0) return value;
  }
  throw new Error("Could not extract positive integer fixture_count from baseline JSON");
}

function extractLanguages(baseline) {
  if (baseline.language_counts && typeof baseline.language_counts === "object") {
    return Object.keys(baseline.language_counts).sort();
  }
  if (Array.isArray(baseline.languages)) {
    return [...new Set(baseline.languages)].sort();
  }
  if (Array.isArray(baseline.dataset_provenance?.languages)) {
    return [...new Set(baseline.dataset_provenance.languages)].sort();
  }
  if (Array.isArray(baseline.corpus?.languages)) {
    return [...new Set(baseline.corpus.languages)].sort();
  }
  return [];
}

function extractProfiles(baseline) {
  const raw = baseline.profiles;
  if (!raw) throw new Error("Baseline JSON is missing profiles");
  if (Array.isArray(raw)) {
    return raw.map((entry, idx) => ({
      id: String(entry.profile ?? entry.id ?? entry.name ?? `profile_${idx}`),
      metrics: entry.evaluation?.overall ?? entry.summary ?? entry.metrics ?? entry,
    }));
  }
  if (typeof raw === "object") {
    return Object.entries(raw).map(([id, entry]) => ({
      id,
      metrics: entry?.evaluation?.overall ?? entry?.summary ?? entry?.metrics ?? entry,
    }));
  }
  throw new Error("Unsupported profiles structure in baseline JSON");
}

function selectHeadlineMetricKey(harnessId, profiles) {
  const catalogEntry = HARNESS_CATALOG[harnessId];
  const sampleMetrics = profiles[0]?.metrics ?? {};
  if (catalogEntry?.headlineMetric && typeof sampleMetrics[catalogEntry.headlineMetric] === "number") {
    return {
      key: catalogEntry.headlineMetric,
      label: catalogEntry.headlineLabel,
    };
  }

  const numericKeys = Object.keys(sampleMetrics).filter(
    (k) => typeof sampleMetrics[k] === "number" && Number.isFinite(sampleMetrics[k]),
  );

  const priorityPatterns = [
    /^exact_.+_accuracy_pct$/,
    /_resolution_accuracy_pct$/,
    /_policy_accuracy_pct$/,
    /^exact_decision_rate_pct$/,
    /^e2e_success_rate$/,
    /_f1_pct$/,
    /_accuracy_pct$/,
    /_exact_match_pct$/,
    /_success_rate$/,
  ];
  for (const pattern of priorityPatterns) {
    const match = numericKeys.find((k) => pattern.test(k) && !NEGATIVE_METRIC_RE.test(k));
    if (match) return { key: match, label: humanizeMetricKey(match) };
  }

  const fallback = numericKeys.find((k) => /(?:_pct|_rate)$/.test(k) && !NEGATIVE_METRIC_RE.test(k));
  if (fallback) return { key: fallback, label: humanizeMetricKey(fallback) };
  throw new Error(`Could not determine headline metric key for harness "${harnessId}"`);
}

function selectBaselineAndHardened(profiles, metricKey) {
  const scored = profiles.map((p) => {
    const value = p.metrics?.[metricKey];
    if (typeof value !== "number" || !Number.isFinite(value)) {
      throw new Error(`Profile "${p.id}" is missing numeric headline metric "${metricKey}"`);
    }
    return { id: p.id, value };
  });

  const hardened =
    scored.find((p) => REFERENCE_PROFILE_RE.test(p.id)) ??
    [...scored].sort((a, b) => b.value - a.value)[0];

  const nonHardened = scored.filter((p) => p.id !== hardened.id);
  const baseline =
    nonHardened.find((p) => NAIVE_PROFILE_RE.test(p.id)) ??
    [...nonHardened].sort((a, b) => a.value - b.value)[0] ??
    hardened;

  return { baseline, hardened };
}

function normalizePosix(relPath) {
  return relPath.replaceAll("\\", "/");
}

async function readDocTitle(rootDir, docLink) {
  try {
    const content = await readFile(join(rootDir, docLink), "utf8");
    const m = content.match(/^#\s+(.+)$/m);
    if (m) {
      return m[1]
        .replace(/\s+(?:Evaluation\s+)?Baseline$/i, "")
        .replace(/\s+Reference Evaluation Harness$/i, "")
        .trim();
    }
  } catch {
    // fallback below
  }
  return null;
}

/**
 * Dynamically discover all committed eval:*:check harnesses from package.json and results/.
 */
export async function discoverHarnesses(rootDir = ROOT_DIR) {
  const pkg = JSON.parse(await readFile(join(rootDir, "package.json"), "utf8"));
  const scripts = pkg.scripts ?? {};
  const resultsFiles = (await readdir(join(rootDir, "results"))).filter(
    (f) => f.endsWith("-baseline.json") && f !== "voice-benchmark-suite-scorecard.json",
  );
  const docsFiles = new Set((await readdir(join(rootDir, "docs"))).filter((f) => f.endsWith(".md")));

  const checkEntries = Object.entries(scripts)
    .filter(([name]) => /^eval:.+:check$/.test(name) && name !== "eval:suite:check")
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));

  const discovered = [];
  const seenBaselineFiles = new Set();

  for (const [checkScript, command] of checkEntries) {
    const harnessId = checkScript.slice("eval:".length, -":check".length);
    const npmScript = scripts[`eval:${harnessId}`] ? `eval:${harnessId}` : checkScript;
    const scriptMatch = command.match(/node\s+(scripts\/[^\s]+)/);
    if (!scriptMatch) {
      throw new Error(`Could not resolve script path from package.json script "${checkScript}": ${command}`);
    }
    const scriptRelPath = scriptMatch[1];
    const scriptsDir = resolve(rootDir, "scripts");
    const resolvedScript = resolve(rootDir, scriptRelPath);
    const relToScripts = relative(scriptsDir, resolvedScript);
    if (!relToScripts || relToScripts === ".." || relToScripts.startsWith("../") || relToScripts.startsWith("..\\") || isAbsolute(relToScripts)) {
      throw new Error(`Script path "${scriptRelPath}" from "${checkScript}" escapes scripts/ directory`);
    }
    const scriptSource = await readFile(resolvedScript, "utf8");

    // Resolve results/*-baseline.json
    const jsonMatches = [
      ...new Set([
        ...[...scriptSource.matchAll(/results\/([a-z0-9-]+-baseline\.json)/g)].map((m) => m[1]),
        ...[...scriptSource.matchAll(/["']([a-z0-9-]+-baseline\.json)["']/g)].map((m) => m[1]),
      ]),
    ];
    let baselineFile = jsonMatches.find((f) => resultsFiles.includes(f)) ?? null;
    if (!baselineFile) {
      const slugNorm = harnessId.replace(/[^a-z0-9]/g, "");
      baselineFile =
        resultsFiles.find((f) => f.replace(/[^a-z0-9]/g, "").includes(slugNorm)) ?? null;
    }
    if (!baselineFile || !resultsFiles.includes(baselineFile)) {
      throw new Error(`Harness "${harnessId}" (${scriptRelPath}) has no committed baseline JSON in results/`);
    }
    seenBaselineFiles.add(baselineFile);

    // Resolve docs/*.md baseline/eval page
    const docMatches = [
      ...new Set([
        ...[...scriptSource.matchAll(/docs\/([A-Z0-9_]+(?:_BASELINE|_EVAL)\.md)/g)].map((m) => m[1]),
        ...[...scriptSource.matchAll(/["']([A-Z0-9_]+(?:_BASELINE|_EVAL)\.md)["']/g)].map((m) => m[1]),
      ]),
    ];
    let docFile = docMatches.find((f) => docsFiles.has(f)) ?? null;
    if (!docFile) {
      const derivedBaseline = baselineFile.replace(/\.json$/, ".md").replaceAll("-", "_").toUpperCase();
      const derivedEval = baselineFile.replace(/-baseline\.json$/, ".md").replaceAll("-", "_").toUpperCase();
      if (docsFiles.has(derivedBaseline)) docFile = derivedBaseline;
      else if (docsFiles.has(derivedEval)) docFile = derivedEval;
    }
    if (!docFile || !docsFiles.has(docFile)) {
      throw new Error(`Harness "${harnessId}" (${scriptRelPath}) has no committed docs baseline page in docs/`);
    }

    const baselineRelPath = normalizePosix(join("results", baselineFile));
    const docRelPath = normalizePosix(join("docs", docFile));

    const baselineRaw = await readFile(join(rootDir, baselineRelPath), "utf8");
    const baselineSha256 = sha256Hex(baselineRaw);
    const baselineData = JSON.parse(baselineRaw);

    const profiles = extractProfiles(baselineData);
    const fixtureCount = extractFixtureCount(baselineData, profiles);
    const languages = extractLanguages(baselineData);
    const { key: metricKey, label: metricLabel } = selectHeadlineMetricKey(harnessId, profiles);
    const { baseline, hardened } = selectBaselineAndHardened(profiles, metricKey);

    const catalogEntry = HARNESS_CATALOG[harnessId];
    const title = catalogEntry?.title ?? (await readDocTitle(rootDir, docRelPath)) ?? harnessId;
    const pillarId = catalogEntry?.pillarId ?? inferPillarId(harnessId, title);
    const pillar = PILLAR_BY_ID[pillarId];

    discovered.push({
      harness_id: harnessId,
      title,
      npm_script: npmScript,
      check_script: checkScript,
      script_path: scriptRelPath,
      pillar_id: pillar.id,
      pillar: pillar.name,
      _pillar_order: pillar.order,
      _harness_order: catalogEntry?.order ?? 999,
      fixture_count: fixtureCount,
      languages,
      profiles_evaluated: profiles.map((p) => p.id),
      baseline_headline_metric: {
        profile: baseline.id,
        metric_key: metricKey,
        label: metricLabel,
        value_pct: baseline.value,
      },
      hardened_headline_metric: {
        profile: hardened.id,
        metric_key: metricKey,
        label: metricLabel,
        value_pct: hardened.value,
      },
      delta_pp: round1(hardened.value - baseline.value),
      baseline_json_path: baselineRelPath,
      baseline_sha256: baselineSha256,
      doc_link: docRelPath,
    });
  }

  const orphaned = resultsFiles.filter((f) => !seenBaselineFiles.has(f)).sort();
  if (orphaned.length > 0) {
    throw new Error(`Committed baseline JSON files not wired to any eval:*:check script: ${orphaned.join(", ")}`);
  }

  discovered.sort((a, b) => {
    if (a._pillar_order !== b._pillar_order) return a._pillar_order - b._pillar_order;
    if (a._harness_order !== b._harness_order) return a._harness_order - b._harness_order;
    return a.harness_id < b.harness_id ? -1 : a.harness_id > b.harness_id ? 1 : 0;
  });

  return discovered.map(({ _pillar_order, _harness_order, ...row }) => row);
}

/**
 * Build the complete deterministic suite scorecard payload.
 */
export async function buildSuiteScorecard(rootDir = ROOT_DIR) {
  const harnesses = await discoverHarnesses(rootDir);
  const totalFixtures = harnesses.reduce((sum, h) => sum + h.fixture_count, 0);
  const totalProfiles = harnesses.reduce((sum, h) => sum + h.profiles_evaluated.length, 0);

  const manifestInput = harnesses.map((h) => ({
    harness_id: h.harness_id,
    baseline_json_path: h.baseline_json_path,
    baseline_sha256: h.baseline_sha256,
  }));
  const suiteBaselinesSha256 = sha256Hex(canonicalJson(manifestInput, 0));

  const pillarSummary = PILLARS.map((pillar) => {
    const items = harnesses.filter((h) => h.pillar_id === pillar.id);
    return {
      pillar_id: pillar.id,
      pillar: pillar.name,
      harness_count: items.length,
      fixture_count: items.reduce((sum, h) => sum + h.fixture_count, 0),
      harness_ids: items.map((h) => h.harness_id),
    };
  });

  return {
    schema_version: "1.0.0",
    suite: "voice-agent-benchmark-suite-scorecard",
    methodology_boundary:
      "Aggregates deterministic synthetic reference baselines across all committed offline harnesses. Profiles verify harness mechanics and unhardened-vs-reference deltas; plug in real system JSONL predictions to score production agents.",
    harness_count: harnesses.length,
    total_fixtures: totalFixtures,
    total_profiles_evaluated: totalProfiles,
    suite_baselines_sha256: suiteBaselinesSha256,
    suite_baselines_sha256_prefix: suiteBaselinesSha256.slice(0, 12),
    pillar_summary: pillarSummary,
    harnesses,
  };
}

/**
 * Render deterministic Markdown for results/ (mode="results") or docs/ (mode="docs").
 */
export function renderSuiteScorecardMarkdown(scorecard, { mode = "results" } = {}) {
  const isDocs = mode === "docs";
  const jsonLink = isDocs
    ? `${REPO_BLOB_BASE}/results/voice-benchmark-suite-scorecard.json`
    : "voice-benchmark-suite-scorecard.json";

  const docHref = (docLink) => (isDocs ? docLink.replace(/^docs\//, "") : `../${docLink}`);
  const baselineJsonHref = (jsonPath) =>
    isDocs ? `${REPO_BLOB_BASE}/${jsonPath}` : jsonPath.replace(/^results\//, "");

  const pillarRows = scorecard.pillar_summary.map((p) => [
    p.pillar,
    String(p.harness_count),
    String(p.fixture_count),
    p.harness_ids.map((id) => `\`${id}\``).join(", "),
  ]);

  const pillarTable = renderMarkdownTable(
    ["Capability Pillar", "Harnesses", "Fixtures", "Included Harnesses"],
    pillarRows,
    ["left", "right", "right", "left"],
  );

  const harnessRows = scorecard.harnesses.map((h) => {
    const shortPillar = h.pillar.split(":")[0];
    return [
      shortPillar,
      `[${h.title}](${docHref(h.doc_link)})`,
      `\`npm run ${h.npm_script}\``,
      String(h.fixture_count),
      h.baseline_headline_metric.label,
      `\`${h.baseline_headline_metric.profile}\` (${formatPct(h.baseline_headline_metric.value_pct)})`,
      `\`${h.hardened_headline_metric.profile}\` (${formatPct(h.hardened_headline_metric.value_pct)})`,
      formatDelta(h.delta_pp),
      `[\`${h.baseline_sha256.slice(0, 12)}\`](${baselineJsonHref(h.baseline_json_path)})`,
    ];
  });

  const masterTable = renderMarkdownTable(
    [
      "Pillar",
      "Harness",
      "CLI Command",
      "Fixtures",
      "Headline Metric",
      "Unhardened Baseline",
      "Hardened Reference",
      "Delta",
      "Baseline SHA-256",
    ],
    harnessRows,
    ["left", "left", "left", "right", "left", "left", "left", "right", "left"],
  );

  const lines = [
    "# Voice Agent Benchmark Suite — Master Scorecard",
    "",
    `> Deterministic, zero-dependency synthesis across **${scorecard.harness_count}** offline evaluation harnesses (**${scorecard.total_fixtures}** synthetic zero-PII fixtures · **${scorecard.total_profiles_evaluated}** diagnostic profiles · manifest \`sha256:${scorecard.suite_baselines_sha256_prefix}\`).`,
    `> Machine-readable scorecard: [\`results/voice-benchmark-suite-scorecard.json\`](${jsonLink})`,
    "",
    "> **Methodology Boundary**: Numbers below summarize committed synthetic verification controls (unhardened naive baselines vs. hardened reference guards), **not** commercial product rankings. Every harness accepts custom JSONL predictions so teams can score real voice pipelines offline.",
    "",
    "## 1. Suite Coverage by Capability Pillar",
    "",
    pillarTable,
    "",
    "## 2. Master Evaluation Harness Scorecard",
    "",
    masterTable,
    "",
    "## 3. Reproducible CLI Usage",
    "",
    "```bash",
    "# Print the unified Master Scorecard (Markdown)",
    "npm run eval:suite",
    "",
    "# Emit machine-readable JSON to stdout",
    "npm run --silent eval:suite -- --format json",
    "",
    "# Regenerate results/voice-benchmark-suite-scorecard.json and both Markdown mirrors",
    "npm run eval:suite:baseline",
    "",
    "# Fast (<2s) verification of live baseline SHA-256 digests and byte-for-byte scorecard parity",
    "npm run eval:suite:check",
    "",
    "# Execute every individual eval:*:check harness subprocess end-to-end",
    "npm run eval:suite -- --run-checks",
    "```",
    "",
  ];

  return lines.join("\n");
}

export function serializeScorecardJson(scorecard) {
  return `${JSON.stringify(scorecard, null, 2)}\n`;
}

/**
 * Execute each discovered harness's `--check-baseline` check in a subprocess.
 */
export async function runAllHarnessChecks(scorecard, rootDir = ROOT_DIR) {
  const results = [];
  for (const harness of scorecard.harnesses) {
    const start = Date.now();
    try {
      await execFileAsync(process.execPath, [harness.script_path, "--check-baseline"], {
        cwd: rootDir,
        maxBuffer: 1024 * 1024,
      });
      results.push({
        harness_id: harness.harness_id,
        check_script: harness.check_script,
        ok: true,
        duration_ms: Date.now() - start,
      });
    } catch (error) {
      results.push({
        harness_id: harness.harness_id,
        check_script: harness.check_script,
        ok: false,
        duration_ms: Date.now() - start,
        error: (error.stderr || error.stdout || error.message || "").trim(),
      });
    }
  }
  return results;
}

/**
 * Verify live SHA-256 of every referenced harness baseline JSON and byte-for-byte artifact parity.
 */
export async function verifySuiteBaseline(rootDir = ROOT_DIR) {
  const scorecard = await buildSuiteScorecard(rootDir);
  const expectedJson = serializeScorecardJson(scorecard);
  const expectedResultsMd = renderSuiteScorecardMarkdown(scorecard, { mode: "results" });
  const expectedDocsMd = renderSuiteScorecardMarkdown(scorecard, { mode: "docs" });

  const jsonPath = join(rootDir, "results", "voice-benchmark-suite-scorecard.json");
  const resultsMdPath = join(rootDir, "results", "VOICE-BENCHMARK-SUITE-SCORECARD.md");
  const docsMdPath = join(rootDir, "docs", "VOICE_BENCHMARK_SUITE_SCORECARD.md");

  // Explicit live SHA-256 check against committed scorecard JSON references
  const shaMismatches = [];
  let committed = null;
  try {
    committed = JSON.parse(await readFile(jsonPath, "utf8"));
  } catch {
    // Handled by writeOrCheckArtifact below
  }
  if (committed && Array.isArray(committed.harnesses)) {
    for (const row of committed.harnesses) {
      try {
        const liveBytes = await readFile(join(rootDir, row.baseline_json_path), "utf8");
        const liveSha = sha256Hex(liveBytes);
        if (liveSha !== row.baseline_sha256) {
          shaMismatches.push(
            `${row.harness_id} (${row.baseline_json_path}): committed ${row.baseline_sha256.slice(0, 12)} != live ${liveSha.slice(0, 12)}`,
          );
        }
      } catch (error) {
        shaMismatches.push(`${row.harness_id} (${row.baseline_json_path}): ${error.message}`);
      }
    }
  }

  const checks = await Promise.all([
    writeOrCheckArtifact(jsonPath, expectedJson, { check: true }),
    writeOrCheckArtifact(resultsMdPath, expectedResultsMd, { check: true }),
    writeOrCheckArtifact(docsMdPath, expectedDocsMd, { check: true }),
  ]);

  const artifactFailures = checks
    .filter((c) => !c.ok)
    .map((c) => `${normalizePosix(relative(rootDir, c.path))}: ${c.status}`);

  return {
    ok: shaMismatches.length === 0 && artifactFailures.length === 0,
    scorecard,
    shaMismatches,
    artifactFailures,
  };
}

function printHelp() {
  console.log(`Usage: node scripts/eval-suite.mjs [options]

Options:
  --format <markdown|json>  Output format when printing to stdout (default: markdown)
  --write-baseline          Write JSON scorecard + results/ and docs/ Markdown mirrors
  --check-baseline          Verify live baseline SHA-256 digests and byte-for-byte parity
  --run-checks              Execute every discovered eval:*:check harness subprocess
  --help                    Show this help text`);
}

async function main() {
  const { flags } = parseCliFlags(process.argv.slice(2), {
    flags: {
      format: { type: "string", values: ["markdown", "json"], default: "markdown" },
      "write-baseline": { type: "boolean", default: false },
      "check-baseline": { type: "boolean", default: false },
      "run-checks": { type: "boolean", default: false },
      help: { type: "boolean", default: false },
    },
    conflicts: [
      ["write-baseline", "check-baseline"],
      ["write-baseline", "run-checks"],
    ],
  });

  if (flags.help) {
    printHelp();
    return;
  }

  if (flags["write-baseline"]) {
    const scorecard = await buildSuiteScorecard(ROOT_DIR);
    await Promise.all([
      writeOrCheckArtifact(OUTPUT_PATHS.json, serializeScorecardJson(scorecard), { write: true }),
      writeOrCheckArtifact(
        OUTPUT_PATHS.resultsMd,
        renderSuiteScorecardMarkdown(scorecard, { mode: "results" }),
        { write: true },
      ),
      writeOrCheckArtifact(
        OUTPUT_PATHS.docsMd,
        renderSuiteScorecardMarkdown(scorecard, { mode: "docs" }),
        { write: true },
      ),
    ]);
    console.log(
      `Wrote suite scorecard for ${scorecard.harness_count} harnesses (${scorecard.total_fixtures} fixtures, manifest sha256:${scorecard.suite_baselines_sha256_prefix}).`,
    );
    return;
  }

  let scorecard = null;

  if (flags["check-baseline"]) {
    const report = await verifySuiteBaseline(ROOT_DIR);
    if (!report.ok) {
      for (const msg of [...report.shaMismatches, ...report.artifactFailures]) {
        console.error(`FAIL: ${msg}`);
      }
      process.exitCode = 1;
      return;
    }
    console.log(
      `Verified suite scorecard (${report.scorecard.harness_count} harnesses, ${report.scorecard.total_fixtures} fixtures, manifest sha256:${report.scorecard.suite_baselines_sha256_prefix}).`,
    );
    if (!flags["run-checks"]) return;
    scorecard = report.scorecard;
  }

  if (!scorecard) {
    scorecard = await buildSuiteScorecard(ROOT_DIR);
  }

  if (flags["run-checks"]) {
    const results = await runAllHarnessChecks(scorecard, ROOT_DIR);
    let failed = 0;
    for (const r of results) {
      const tag = r.ok ? "PASS" : "FAIL";
      console.log(`${tag} ${r.check_script.padEnd(26)} (${r.duration_ms}ms)${r.error ? ` — ${r.error}` : ""}`);
      if (!r.ok) failed += 1;
    }
    const passed = results.length - failed;
    console.log(`\nHarness checks complete: ${passed}/${results.length} passed.`);
    if (failed > 0) process.exitCode = 1;
    return;
  }

  if (flags.format === "json") {
    process.stdout.write(serializeScorecardJson(scorecard));
  } else {
    process.stdout.write(renderSuiteScorecardMarkdown(scorecard, { mode: "results" }));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
