import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode, parseJsonlRows } from "./analyze-coverage.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/dictation-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/dictation-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/dictation-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/DICTATION-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/DICTATION_EVAL_BASELINE.md", rootUrl),
};

const VALID_ENTITY_TYPES = new Set([
  "person",
  "date",
  "time",
  "currency",
  "number",
  "url",
  "email",
  "path",
  "code_identifier",
  "ticket",
  "product_or_version",
  "safety_negation",
]);

const ALNUM_START_RE = /^[A-Za-z0-9]/;
const ALNUM_END_RE = /[A-Za-z0-9]$/;
const IDENT_CHAR_RE = /[A-Za-z0-9_]/;

export function roundRatePct(numerator, denominator) {
  if (denominator === 0) return numerator === 0 ? 0 : 100;
  return Math.round((numerator * 1000) / denominator) / 10;
}

export function normalizeForWer(text) {
  return String(text)
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\p{P}\p{S}]+/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
}

export function normalizeForCer(text) {
  return normalizeForWer(text).replace(/\s+/gu, "");
}

export function tokenizeWords(text) {
  const trimmed = String(text).trim();
  return trimmed === "" ? [] : trimmed.split(/\s+/u);
}

export function levenshteinDistance(seqA, seqB) {
  const m = seqA.length;
  const n = seqB.length;
  if (m === 0) return n;
  if (n === 0) return m;

  // Use shorter sequence for O(min(m, n)) memory
  const [shortSeq, longSeq] = m <= n ? [seqA, seqB] : [seqB, seqA];
  const sLen = shortSeq.length;
  const lLen = longSeq.length;

  let prev = new Array(sLen + 1);
  let curr = new Array(sLen + 1);
  for (let j = 0; j <= sLen; j += 1) prev[j] = j;

  for (let i = 1; i <= lLen; i += 1) {
    curr[0] = i;
    const lVal = longSeq[i - 1];
    for (let j = 1; j <= sLen; j += 1) {
      const cost = lVal === shortSeq[j - 1] ? 0 : 1;
      const del = prev[j] + 1;
      const ins = curr[j - 1] + 1;
      const sub = prev[j - 1] + cost;
      curr[j] = del < ins ? (del < sub ? del : sub) : ins < sub ? ins : sub;
    }
    [prev, curr] = [curr, prev];
  }
  return prev[sLen];
}

export function countEntityOccurrences(text, entityText) {
  const hay = String(text).normalize("NFC");
  const needle = String(entityText).normalize("NFC");
  if (!needle) return 0;

  const checkLeft = ALNUM_START_RE.test(needle);
  const checkRight = ALNUM_END_RE.test(needle);

  let count = 0;
  let pos = 0;
  while (pos <= hay.length - needle.length) {
    const idx = hay.indexOf(needle, pos);
    if (idx === -1) break;
    const leftOk = !checkLeft || idx === 0 || !IDENT_CHAR_RE.test(hay[idx - 1]);
    const rightIdx = idx + needle.length;
    const rightOk = !checkRight || rightIdx === hay.length || !IDENT_CHAR_RE.test(hay[rightIdx]);
    if (leftOk && rightOk) {
      count += 1;
      pos = rightIdx;
    } else {
      pos = idx + 1;
    }
  }
  return count;
}

export function computeLatencyStats(values) {
  if (!Array.isArray(values) || values.length === 0) return null;
  for (const v of values) {
    if (typeof v !== "number" || !Number.isFinite(v) || v < 0) {
      throw new Error(`Invalid latency_ms value: ${String(v)} (must be finite non-negative number)`);
    }
  }
  const sorted = [...values].sort((a, b) => a - b);
  const n = sorted.length;
  const quantile = (p) => sorted[Math.max(0, Math.min(n - 1, Math.ceil((p / 100) * n) - 1))];
  const sum = sorted.reduce((acc, v) => acc + v, 0);
  return {
    count: n,
    min: sorted[0],
    p50: quantile(50),
    p90: quantile(90),
    p95: quantile(95),
    p99: quantile(99),
    max: sorted[n - 1],
    mean: Math.round((sum / n) * 10) / 10,
  };
}

export function validateFixtures(fixtures, { requireBaselineFields = false } = {}) {
  if (!Array.isArray(fixtures) || fixtures.length === 0) {
    throw new Error("Fixture set must contain at least one record");
  }
  const coreFields = ["id", "category", "language", "reference_text", "entities"];
  const baselineOnlyFields = ["raw_asr_input", "synthetic_over_aggressive_hypothesis"];
  const allowedKeys = new Set([...coreFields, ...baselineOnlyFields]);
  const requiredFields = requireBaselineFields ? [...coreFields, ...baselineOnlyFields] : coreFields;
  const seenIds = new Set();

  for (const [index, row] of fixtures.entries()) {
    const line = index + 1;
    if (!row || typeof row !== "object" || Array.isArray(row)) {
      throw new Error(`Fixture line ${line}: record must be an object`);
    }
    for (const key of Object.keys(row)) {
      if (!allowedKeys.has(key)) throw new Error(`Fixture line ${line}: unexpected field ${key}`);
    }
    for (const req of requiredFields) {
      if (!(req in row)) throw new Error(`Fixture line ${line}: missing required field ${req}`);
    }
    const idPattern = requireBaselineFields ? /^DICT-\d{2}$/ : /^[A-Za-z0-9._-]+$/;
    if (typeof row.id !== "string" || !idPattern.test(row.id)) {
      throw new Error(`Fixture line ${line}: invalid id ${String(row.id)}`);
    }
    if (seenIds.has(row.id)) {
      throw new Error(`Fixture line ${line}: duplicate fixture id ${row.id}`);
    }
    seenIds.add(row.id);

    for (const strField of ["category", "language", "reference_text", ...(requireBaselineFields ? baselineOnlyFields : [])]) {
      if (typeof row[strField] !== "string" || row[strField].trim() === "") {
        throw new Error(`Fixture line ${line}: ${strField} must be a non-empty string`);
      }
    }
    if (!Array.isArray(row.entities) || row.entities.length === 0) {
      throw new Error(`Fixture line ${line}: entities must be a non-empty array`);
    }
    const seenEntTexts = new Set();
    for (const ent of row.entities) {
      if (!ent || typeof ent !== "object" || Array.isArray(ent)) {
        throw new Error(`Fixture ${row.id}: entity must be an object`);
      }
      for (const ek of Object.keys(ent)) {
        if (ek !== "text" && ek !== "type" && ek !== "count") {
          throw new Error(`Fixture ${row.id}: unexpected entity field ${ek}`);
        }
      }
      if (typeof ent.text !== "string" || ent.text.trim() === "") {
        throw new Error(`Fixture ${row.id}: entity.text must be a non-empty string`);
      }
      if (seenEntTexts.has(ent.text)) {
        throw new Error(`Fixture ${row.id}: duplicate entity text ${ent.text} (use count instead)`);
      }
      seenEntTexts.add(ent.text);
      if (!VALID_ENTITY_TYPES.has(ent.type)) {
        throw new Error(`Fixture ${row.id}: unrecognized entity.type ${String(ent.type)}`);
      }
      const expectedCount = ent.count === undefined ? 1 : ent.count;
      if (!Number.isInteger(expectedCount) || expectedCount < 1) {
        throw new Error(`Fixture ${row.id}: entity.count must be a positive integer`);
      }
      const actualInRef = countEntityOccurrences(row.reference_text, ent.text);
      if (actualInRef !== expectedCount) {
        throw new Error(
          `Fixture ${row.id}: entity ${JSON.stringify(ent.text)} occurs ${actualInRef} time(s) in reference_text, expected ${expectedCount}`,
        );
      }
    }
  }
  return fixtures;
}

export function validatePredictions(fixtures, predictions) {
  if (!Array.isArray(predictions) || predictions.length === 0) {
    throw new Error("Predictions must be a non-empty array");
  }
  const fixtureIds = new Set(fixtures.map((f) => f.id));
  const predById = new Map();
  let sawLatency = false;
  let missingLatency = false;

  for (const [index, pred] of predictions.entries()) {
    const line = index + 1;
    if (!pred || typeof pred !== "object" || Array.isArray(pred)) {
      throw new Error(`Prediction line ${line}: record must be an object`);
    }
    if (typeof pred.id !== "string" || pred.id.trim() === "") {
      throw new Error(`Prediction line ${line}: id must be a non-empty string`);
    }
    if (predById.has(pred.id)) {
      throw new Error(`Prediction line ${line}: duplicate prediction id ${pred.id}`);
    }
    if (!fixtureIds.has(pred.id)) {
      throw new Error(`Prediction line ${line}: unexpected prediction id ${pred.id}`);
    }
    if (typeof pred.hypothesis !== "string") {
      throw new Error(`Prediction ${pred.id}: hypothesis must be a string`);
    }
    if (pred.latency_ms !== undefined) {
      if (typeof pred.latency_ms !== "number" || !Number.isFinite(pred.latency_ms) || pred.latency_ms < 0) {
        throw new Error(`Prediction ${pred.id}: latency_ms must be a finite non-negative number`);
      }
      sawLatency = true;
    } else {
      missingLatency = true;
    }
    predById.set(pred.id, pred);
  }

  const missingIds = fixtures.map((f) => f.id).filter((id) => !predById.has(id));
  if (missingIds.length > 0) {
    throw new Error(`Missing predictions for fixture IDs: ${missingIds.join(", ")}`);
  }
  if (sawLatency && missingLatency) {
    throw new Error("Partial latency_ms detected: provide latency_ms on all predictions or omit on all");
  }
  return predById;
}

export function evaluatePredictions(fixtures, predictions, { profileName = "custom" } = {}) {
  validateFixtures(fixtures);
  const predById = validatePredictions(fixtures, predictions);

  let totalNormWordEdits = 0;
  let totalNormRefWords = 0;
  let totalNormCharEdits = 0;
  let totalNormRefChars = 0;
  let totalSurfaceCharEdits = 0;
  let totalSurfaceRefChars = 0;
  let totalSurfaceWordEdits = 0;
  let totalSurfaceRefWords = 0;
  let totalEntities = 0;
  let preservedEntities = 0;
  let entityCorruptedCases = 0;
  let exactMatches = 0;
  const latencies = [];
  const perCase = [];

  for (const fx of fixtures) {
    const pred = predById.get(fx.id);
    const refRaw = fx.reference_text.normalize("NFC");
    const hypRaw = pred.hypothesis.normalize("NFC");

    const refNormWords = tokenizeWords(normalizeForWer(refRaw));
    const hypNormWords = tokenizeWords(normalizeForWer(hypRaw));
    const normWordEdits = levenshteinDistance(refNormWords, hypNormWords);

    const refNormChars = Array.from(normalizeForCer(refRaw));
    const hypNormChars = Array.from(normalizeForCer(hypRaw));
    const normCharEdits = levenshteinDistance(refNormChars, hypNormChars);

    const refSurfaceChars = Array.from(refRaw);
    const hypSurfaceChars = Array.from(hypRaw);
    const surfaceCharEdits = levenshteinDistance(refSurfaceChars, hypSurfaceChars);

    const refSurfaceWords = tokenizeWords(refRaw);
    const hypSurfaceWords = tokenizeWords(hypRaw);
    const surfaceWordEdits = levenshteinDistance(refSurfaceWords, hypSurfaceWords);

    let caseEntTotal = 0;
    let caseEntPreserved = 0;
    const missedEntities = [];
    for (const ent of fx.entities) {
      const reqCount = ent.count === undefined ? 1 : ent.count;
      const hypCount = countEntityOccurrences(hypRaw, ent.text);
      const kept = Math.min(hypCount, reqCount);
      caseEntTotal += reqCount;
      caseEntPreserved += kept;
      if (kept < reqCount) {
        missedEntities.push({
          text: ent.text,
          type: ent.type,
          expected_count: reqCount,
          observed_count: hypCount,
        });
      }
    }

    const isExact = refRaw === hypRaw;
    if (isExact) exactMatches += 1;
    if (missedEntities.length > 0) entityCorruptedCases += 1;
    if (pred.latency_ms !== undefined) latencies.push(pred.latency_ms);

    totalNormWordEdits += normWordEdits;
    totalNormRefWords += refNormWords.length;
    totalNormCharEdits += normCharEdits;
    totalNormRefChars += refNormChars.length;
    totalSurfaceCharEdits += surfaceCharEdits;
    totalSurfaceRefChars += refSurfaceChars.length;
    totalSurfaceWordEdits += surfaceWordEdits;
    totalSurfaceRefWords += refSurfaceWords.length;
    totalEntities += caseEntTotal;
    preservedEntities += caseEntPreserved;

    perCase.push({
      id: fx.id,
      category: fx.category,
      language: fx.language,
      exact_match: isExact,
      normalized_wer_pct: roundRatePct(normWordEdits, refNormWords.length),
      normalized_cer_pct: roundRatePct(normCharEdits, refNormChars.length),
      surface_cer_pct: roundRatePct(surfaceCharEdits, refSurfaceChars.length),
      surface_word_edit_rate_pct: roundRatePct(surfaceWordEdits, refSurfaceWords.length),
      entities_preserved: caseEntPreserved,
      entities_total: caseEntTotal,
      entity_preservation_pct: roundRatePct(caseEntPreserved, caseEntTotal),
      missed_entities: missedEntities,
      ...(pred.latency_ms !== undefined ? { latency_ms: pred.latency_ms } : {}),
    });
  }

  return {
    profile: profileName,
    case_count: fixtures.length,
    summary: {
      normalized_wer_pct: roundRatePct(totalNormWordEdits, totalNormRefWords),
      normalized_cer_pct: roundRatePct(totalNormCharEdits, totalNormRefChars),
      surface_cer_pct: roundRatePct(totalSurfaceCharEdits, totalSurfaceRefChars),
      surface_word_edit_rate_pct: roundRatePct(totalSurfaceWordEdits, totalSurfaceRefWords),
      entity_preservation_pct: roundRatePct(preservedEntities, totalEntities),
      entities_preserved: preservedEntities,
      entities_total: totalEntities,
      entity_corrupted_cases: entityCorruptedCases,
      exact_match_pct: roundRatePct(exactMatches, fixtures.length),
      exact_match_cases: exactMatches,
      latency_ms: computeLatencyStats(latencies),
    },
    per_case: perCase,
  };
}

export async function buildBaselineArtifacts() {
  const rawFixtures = await readFile(FIXTURES_PATH, "utf8");
  const fixturesSha25612 = createHash("sha256").update(rawFixtures, "utf8").digest("hex").slice(0, 12);
  const fixtures = validateFixtures(parseJsonlRows(rawFixtures), { requireBaselineFields: true });

  const profiles = [
    {
      name: "faithful_polish_oracle",
      description: "Reference target upper bound (exact punctuation, casing, and entity fidelity)",
      predictions: fixtures.map((fx) => ({ id: fx.id, hypothesis: fx.reference_text })),
    },
    {
      name: "raw_asr_unformatted",
      description: "Synthetic unpunctuated, lowercase, filler-heavy ASR stream before polish",
      predictions: fixtures.map((fx) => ({ id: fx.id, hypothesis: fx.raw_asr_input })),
    },
    {
      name: "over_aggressive_rewrite",
      description: "Synthetic clean-looking LLM rewrite that silently corrupts critical entities (numbers, dates, versions, safety negation)",
      predictions: fixtures.map((fx) => ({ id: fx.id, hypothesis: fx.synthetic_over_aggressive_hypothesis })),
    },
  ];

  const evaluatedProfiles = profiles.map((p) => ({
    description: p.description,
    ...evaluatePredictions(fixtures, p.predictions, { profileName: p.name }),
  }));

  const report = {
    report: "Voice Dictation & Transcript-Polish Reference Evaluation Harness — Synthetic Mechanics Baseline",
    methodology_boundary:
      "100% synthetic, zero-PII fixtures evaluating deterministic harness verification profiles (not commercial ASR/LLM product rankings). Demonstrates why normalized WER alone misses silent entity corruption and surface editing burden.",
    dataset_provenance: {
      fixture_count: fixtures.length,
      fixtures_sha256_12: fixturesSha25612,
      languages: [...new Set(fixtures.map((f) => f.language))],
      total_entities: fixtures.reduce((sum, f) => sum + f.entities.reduce((s, e) => s + (e.count || 1), 0), 0),
    },
    metric_definitions: {
      normalized_wer_pct: "Micro-averaged word Levenshtein distance / reference words after NFC lowercase and Unicode punctuation/symbol stripping.",
      normalized_cer_pct: "Micro-averaged Unicode codepoint Levenshtein distance / reference codepoints after NFC lowercase, punctuation/symbol stripping, and whitespace removal (supports CJK/code-switching).",
      surface_cer_pct: "Micro-averaged unnormalized Unicode codepoint Levenshtein distance / reference codepoints (measures total character editing burden including casing, punctuation, and symbols).",
      surface_word_edit_rate_pct: "Micro-averaged unnormalized whitespace-token Levenshtein distance / reference tokens (measures token-level correction burden).",
      entity_preservation_pct: "Case-sensitive, boundary-aware, multiplicity-checked ground-truth entity preservation across names, dates, times, currencies, numbers, URLs, paths, emails, tickets, versions, code identifiers, and safety negations.",
      latency_ms: "Optional per-case latency summary using nearest-rank percentiles (P50/P90/P95/P99); omitted when predictions do not supply latency_ms.",
    },
    profiles: evaluatedProfiles,
  };

  return {
    report,
    json: `${JSON.stringify(report, null, 2)}\n`,
    resultsMd: renderBaselineMarkdown(report, {
      fixturesLink: "../data/dictation-eval-fixtures.jsonl",
      jsonLink: "dictation-eval-baseline.json",
    }),
    docsMd: renderBaselineMarkdown(report, {
      fixturesLink: `${REPO_BLOB_BASE}/data/dictation-eval-fixtures.jsonl`,
      jsonLink: `${REPO_BLOB_BASE}/results/dictation-eval-baseline.json`,
    }),
  };
}

export function renderBaselineMarkdown(
  report,
  { fixturesLink = "../data/dictation-eval-fixtures.jsonl", jsonLink = "dictation-eval-baseline.json" } = {},
) {
  const p = report.dataset_provenance;
  const overProfile = report.profiles.find((x) => x.profile === "over_aggressive_rewrite");
  const rawProfile = report.profiles.find((x) => x.profile === "raw_asr_unformatted");

  const corruptedCases = overProfile ? overProfile.per_case.filter((c) => c.missed_entities.length > 0) : [];

  const lines = [
    "# Dictation & Transcript-Polish Reference Evaluation Harness",
    "",
    `> **Synthetic Mechanics Provenance**: Generated deterministically from [\`data/dictation-eval-fixtures.jsonl\`](${fixturesLink}) (\`${p.fixture_count}\` zero-PII synthetic fixtures · \`${p.total_entities}\` ground-truth entities · languages: ${p.languages.map((l) => mdCode(l)).join(", ")} · SHA-256 prefix \`${p.fixtures_sha256_12}\`) · Machine-readable output: [\`dictation-eval-baseline.json\`](${jsonLink}).`,
    "",
    "> **Methodology Boundary**: Profiles below are synthetic harness verification controls, **not** commercial ASR or LLM product rankings. Teams should plug their own JSONL predictions into `scripts/eval-dictation.mjs` to score real systems.",
    "",
    "## 1. Why Normalized WER Alone Misses Dictation Failures",
    "",
    "| Synthetic Verification Profile | Normalized WER | Normalized CER | Surface CER (Edit Burden) | Surface Word Edit Rate | Entity Preservation | Entity-Corrupted Cases | Exact Match |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const prof of report.profiles) {
    const s = prof.summary;
    lines.push(
      `| ${mdTableCode(prof.profile)} | \`${s.normalized_wer_pct.toFixed(1)}%\` | \`${s.normalized_cer_pct.toFixed(1)}%\` | \`${s.surface_cer_pct.toFixed(1)}%\` | \`${s.surface_word_edit_rate_pct.toFixed(1)}%\` | **\`${s.entity_preservation_pct.toFixed(1)}%\`** (\`${s.entities_preserved}/${s.entities_total}\`) | \`${s.entity_corrupted_cases}/${prof.case_count}\` | \`${s.exact_match_pct.toFixed(1)}%\` (\`${s.exact_match_cases}/${prof.case_count}\`) |`,
    );
  }

  if (rawProfile && overProfile) {
    const corruptedTypes = [...new Set(corruptedCases.flatMap((c) => c.missed_entities.map((m) => m.type)))];
    const typeDetail =
      corruptedTypes.length > 0
        ? ` (affected entity types: ${corruptedTypes.map((t) => mdCode(t)).join(", ")})`
        : " (no corrupted entities observed in this run)";
    const missedTotal = overProfile.summary.entities_total - overProfile.summary.entities_preserved;
    lines.push(
      "",
      `- **Formatting vs. WER gap (${mdCode(rawProfile.profile)})**: Raw unpunctuated ASR output produces \`${rawProfile.summary.surface_cer_pct.toFixed(1)}%\` surface character edit burden and \`${rawProfile.summary.entity_preservation_pct.toFixed(1)}%\` exact entity preservation (\`${rawProfile.summary.entities_preserved}/${rawProfile.summary.entities_total}\`).`,
      `- **Silent entity corruption gap (${mdCode(overProfile.profile)})**: This rewrite profile records \`${overProfile.summary.normalized_wer_pct.toFixed(1)}%\` normalized WER and \`${overProfile.summary.surface_cer_pct.toFixed(1)}%\` surface CER, yet misses \`${missedTotal}\` ground-truth entities across \`${overProfile.summary.entity_corrupted_cases}/${overProfile.case_count}\` cases (\`${overProfile.summary.entity_preservation_pct.toFixed(1)}%\` entity preservation)${typeDetail}.`,
    );
  }

  lines.push(
    "",
    `## 2. Silent Entity Corruptions Caught on ${mdCode("over_aggressive_rewrite")} (\`${corruptedCases.length}\` Cases)`,
    "",
    "| Fixture ID | Category | Normalized WER | Surface CER | Entities Preserved | Missed / Corrupted Entities |",
    "| --- | --- | :---: | :---: | :---: | --- |",
  );

  for (const c of corruptedCases) {
    const missedStr = c.missed_entities
      .map((m) => `${mdTableCode(m.text)} (${m.type}: ${m.observed_count}/${m.expected_count})`)
      .join(", ");
    lines.push(
      `| ${mdTableCode(c.id)} | ${mdTableCode(c.category)} | \`${c.normalized_wer_pct.toFixed(1)}%\` | \`${c.surface_cer_pct.toFixed(1)}%\` | \`${c.entities_preserved}/${c.entities_total}\` | ${missedStr} |`,
    );
  }

  lines.push(
    "",
    "## 3. Evaluate Your Own Dictation or Polish Pipeline",
    "",
    "Supply a JSONL file containing `{ \"id\": \"DICT-01\", \"hypothesis\": \"...\", \"latency_ms\": 412 }` for every fixture ID (`latency_ms` is optional, but if supplied must appear on every row):",
    "",
    "```bash",
    "# Score a custom predictions JSONL file offline (zero dependencies)",
    "npm run --silent eval:dictation -- \\",
    "  --references data/dictation-eval-fixtures.jsonl \\",
    "  --predictions /path/to/my-predictions.jsonl \\",
    "  --format markdown",
    "",
    "# Verify committed harness baseline artifacts match data/dictation-eval-fixtures.jsonl byte-for-byte",
    "npm run eval:dictation:check",
    "```",
    "",
  );

  return lines.join("\n");
}

export function renderEvaluationMarkdown(result) {
  const s = result.summary;
  const lines = [
    `# Dictation Evaluation Report (${mdCode(result.profile)})`,
    "",
    "| Metric | Value |",
    "| --- | :---: |",
    `| Cases evaluated | \`${result.case_count}\` |`,
    `| Normalized WER | \`${s.normalized_wer_pct.toFixed(1)}%\` |`,
    `| Normalized CER | \`${s.normalized_cer_pct.toFixed(1)}%\` |`,
    `| Surface CER (edit burden) | \`${s.surface_cer_pct.toFixed(1)}%\` |`,
    `| Surface word edit rate | \`${s.surface_word_edit_rate_pct.toFixed(1)}%\` |`,
    `| Entity preservation | **\`${s.entity_preservation_pct.toFixed(1)}%\`** (\`${s.entities_preserved}/${s.entities_total}\`) |`,
    `| Entity-corrupted cases | \`${s.entity_corrupted_cases}/${result.case_count}\` |`,
    `| Exact match | \`${s.exact_match_pct.toFixed(1)}%\` (\`${s.exact_match_cases}/${result.case_count}\`) |`,
  ];
  if (s.latency_ms) {
    const l = s.latency_ms;
    lines.push(
      `| Latency (ms) min / P50 / P90 / P95 / P99 / max | \`${l.min}\` / \`${l.p50}\` / \`${l.p90}\` / \`${l.p95}\` / \`${l.p99}\` / \`${l.max}\` (mean \`${l.mean}\`) |`,
    );
  }
  lines.push(
    "",
    "| Case ID | Category | Norm WER | Norm CER | Surface CER | Entities | Missed Entities |",
    "| --- | --- | :---: | :---: | :---: | :---: | --- |",
  );
  for (const c of result.per_case) {
    const missed =
      c.missed_entities.length > 0
        ? c.missed_entities.map((m) => `${mdTableCode(m.text)} (${m.observed_count}/${m.expected_count})`).join(", ")
        : "none";
    lines.push(
      `| ${mdTableCode(c.id)} | ${mdTableCode(c.category)} | \`${c.normalized_wer_pct.toFixed(1)}%\` | \`${c.normalized_cer_pct.toFixed(1)}%\` | \`${c.surface_cer_pct.toFixed(1)}%\` | \`${c.entities_preserved}/${c.entities_total}\` | ${missed} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

function parseCliArgs(argv) {
  const opts = {
    mode: null,
    references: fileURLToPath(FIXTURES_PATH),
    predictions: null,
    format: "markdown",
    profile: "custom",
    help: false,
  };
  const setMode = (nextMode) => {
    if (opts.mode && opts.mode !== nextMode) {
      throw new Error(`Conflicting modes: --${opts.mode} and --${nextMode} cannot be combined`);
    }
    opts.mode = nextMode;
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "-h" || arg === "--help") opts.help = true;
    else if (arg === "--write-baseline") setMode("write-baseline");
    else if (arg === "--check-baseline") setMode("check-baseline");
    else if (arg === "--references") {
      const val = argv[++i];
      if (!val) throw new Error("--references requires a path");
      opts.references = val;
    } else if (arg === "--predictions") {
      const val = argv[++i];
      if (!val) throw new Error("--predictions requires a path");
      opts.predictions = val;
    } else if (arg === "--format") {
      const val = argv[++i];
      if (val !== "markdown" && val !== "json") throw new Error("--format must be markdown or json");
      opts.format = val;
    } else if (arg === "--profile") {
      const val = argv[++i];
      if (!val) throw new Error("--profile requires a non-empty label");
      opts.profile = val;
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if ((opts.mode === "write-baseline" || opts.mode === "check-baseline") && opts.predictions) {
    throw new Error(`--${opts.mode} cannot be combined with --predictions`);
  }
  if (!opts.mode) opts.mode = "eval";
  return opts;
}

export function cliHelp() {
  return `Zero-dependency dictation & transcript-polish evaluation CLI.

Usage:
  npm run --silent eval:dictation -- --references <jsonl> --predictions <jsonl> [--format markdown|json] [--profile name]
  npm run eval:dictation:baseline
  npm run eval:dictation:check`;
}

async function main() {
  const opts = parseCliArgs(process.argv.slice(2));
  if (opts.help) {
    console.log(cliHelp());
    return;
  }

  if (opts.mode === "write-baseline") {
    const artifacts = await buildBaselineArtifacts();
    for (const [key, url] of Object.entries(BASELINE_OUTPUT_PATHS)) {
      const p = fileURLToPath(url);
      await mkdir(dirname(p), { recursive: true });
      await writeFile(p, artifacts[key], "utf8");
    }
    console.log(
      `Wrote dictation evaluation baseline (${artifacts.report.dataset_provenance.fixture_count} fixtures, SHA-256 ${artifacts.report.dataset_provenance.fixtures_sha256_12}).`,
    );
    return;
  }

  if (opts.mode === "check-baseline") {
    const artifacts = await buildBaselineArtifacts();
    const stale = [];
    for (const [key, url] of Object.entries(BASELINE_OUTPUT_PATHS)) {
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
      throw new Error(`Dictation baseline artifacts are stale — run \`npm run eval:dictation:baseline\`:\n- ${stale.join("\n- ")}`);
    }
    console.log(
      `Verified ${Object.keys(BASELINE_OUTPUT_PATHS).length} dictation baseline artifacts match data/dictation-eval-fixtures.jsonl (${artifacts.report.dataset_provenance.fixture_count} fixtures).`,
    );
    return;
  }

  if (!opts.predictions) {
    throw new Error("--predictions <path> is required (or pass --write-baseline / --check-baseline)");
  }
  const [rawRefs, rawPreds] = await Promise.all([readFile(opts.references, "utf8"), readFile(opts.predictions, "utf8")]);
  const fixtures = parseJsonlRows(rawRefs);
  const predictions = parseJsonlRows(rawPreds);
  const result = evaluatePredictions(fixtures, predictions, { profileName: opts.profile });

  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(renderEvaluationMarkdown(result));
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
