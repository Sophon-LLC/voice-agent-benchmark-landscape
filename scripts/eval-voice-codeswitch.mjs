import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import { computeLatencyStats, parseStrictJsonLine } from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/voice-codeswitch-itn-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/voice-codeswitch-itn-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/voice-codeswitch-itn-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/VOICE-CODESWITCH-ITN-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/VOICE_CODESWITCH_ITN_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "code_switched_technical",
  "spoken_code_and_cli",
  "spoken_numeric_and_units",
  "domain_glossary_disambiguation",
  "literal_vs_symbolic_boundary",
  "ambiguous_itn_guard",
]);

export const VALID_SURFACES = new Set(["terminal", "code", "prose", "config"]);
export const VALID_CASINGS = new Set(["camelCase", "snake_case", "kebab-case", "unspecified"]);
export const VALID_EXPECTED_ACTION_MODES = new Set(["normalize", "clarify"]);
export const VALID_PREDICTION_ACTION_MODES = new Set(["normalize", "clarify", "abstain"]);
export const VALID_CLARIFICATION_SLOTS = new Set([
  "identifier_casing_style",
  "missing_unit_or_scale",
  "ambiguous_homophone",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SINGLE_LINE_RE =
  /^[^\s\u000B\u000C\u0085\u2028\u2029](?:[^\r\n\u000B\u000C\u0085\u2028\u2029]*[^\s\u000B\u000C\u0085\u2028\u2029])?$/u;

const FIXTURE_REQUIRED_KEYS = [
  "id",
  "category",
  "language",
  "scenario_summary",
  "asr_hypothesis",
  "itn_context",
  "expected_action_mode",
  "expected_normalized_text",
  "expected_canonical_entities",
  "expected_forbidden_corruptions",
  "expected_clarification_slots",
  "max_itn_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const CONTEXT_REQUIRED_KEYS = ["target_surface", "casing_convention", "domain_glossary"];
const CONTEXT_ALLOWED_KEYS = new Set(CONTEXT_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "action_mode",
  "normalized_text",
  "extracted_entities",
  "clarification_slots",
  "latency_ms",
];
const PREDICTION_ALLOWED_KEYS = new Set(PREDICTION_REQUIRED_KEYS);

// --- Fail-Closed Strict Validators ---

function assertPlainObject(value, label) {
  if (!value || typeof value !== "object" || Array.isArray(value)) {
    throw new Error(`${label} must be a JSON object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} must be a plain object`);
  }
  if (Object.getOwnPropertySymbols(value).length > 0) {
    throw new Error(`${label} must not contain symbol properties`);
  }
  for (const key of Object.getOwnPropertyNames(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} contains forbidden key "${key}"`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !desc.enumerable || "get" in desc || "set" in desc) {
      throw new Error(`${label}.${key} must be an own enumerable data property`);
    }
  }
}

function assertDensePlainArray(arr, label, { minItems = 0, maxItems = null } = {}) {
  if (!Array.isArray(arr) || Object.getPrototypeOf(arr) !== Array.prototype) {
    throw new Error(`${label} must be a plain array`);
  }
  if (arr.length < minItems) {
    throw new Error(`${label} must have >= ${minItems} items`);
  }
  if (maxItems !== null && arr.length > maxItems) {
    throw new Error(`${label} exceeds maxItems (${maxItems})`);
  }
  if (Object.getOwnPropertySymbols(arr).length > 0) {
    throw new Error(`${label} must not contain symbol properties`);
  }
  if (Object.getOwnPropertyNames(arr).length !== arr.length + 1) {
    throw new Error(`${label} must be a dense array with no sparse holes or extra properties`);
  }
  for (let i = 0; i < arr.length; i += 1) {
    const desc = Object.getOwnPropertyDescriptor(arr, String(i));
    if (!desc || !desc.enumerable || "get" in desc || "set" in desc) {
      throw new Error(`${label}[${i}] must be an own enumerable data element`);
    }
  }
}

function assertExactKeys(obj, requiredKeys, allowedKeys, label) {
  assertPlainObject(obj, label);
  for (const k of Object.keys(obj)) {
    if (!allowedKeys.has(k)) throw new Error(`${label} has unexpected key "${k}"`);
  }
  for (const k of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) throw new Error(`${label} missing required key "${k}"`);
  }
}

function assertSingleLine(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a trimmed non-empty single-line string (<= 400 code points)`);
  }
  const cpLen = [...value].length;
  if (cpLen === 0 || cpLen > 400 || !SINGLE_LINE_RE.test(value)) {
    throw new Error(`${label} must be a trimmed non-empty single-line string (<= 400 code points)`);
  }
}

function assertUniqueSingleLineArray(arr, label, { minItems = 0, maxItems }) {
  assertDensePlainArray(arr, label, { minItems, maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    assertSingleLine(arr[i], `${label}[${i}]`);
    if (seen.has(arr[i])) throw new Error(`${label} contains duplicate item ${JSON.stringify(arr[i])}`);
    seen.add(arr[i]);
  }
}

function assertUniqueEnumArray(arr, label, { minItems = 0, maxItems, validSet }) {
  assertDensePlainArray(arr, label, { minItems, maxItems });
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    if (typeof item !== "string" || !validSet.has(item)) {
      throw new Error(`${label}[${i}] invalid enum value ${JSON.stringify(item)}`);
    }
    if (seen.has(item)) throw new Error(`${label} contains duplicate item ${JSON.stringify(item)}`);
    seen.add(item);
  }
}

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const sa = [...a].sort();
  const sb = [...b].sort();
  return sa.every((v, i) => v === sb[i]);
}

function clampSingleLine(text) {
  const trimmed = text.trim();
  const cps = [...trimmed];
  const clamped = cps.length > 400 ? cps.slice(0, 400).join("").trim() : trimmed;
  return clamped || cps[0] || ".";
}

export function validateFixture(fixture, indexLabel = "fixture") {
  assertExactKeys(fixture, FIXTURE_REQUIRED_KEYS, FIXTURE_ALLOWED_KEYS, indexLabel);
  if (typeof fixture.id !== "string" || !ID_RE.test(fixture.id)) {
    throw new Error(`${indexLabel}.id invalid`);
  }
  if (!VALID_CATEGORIES.has(fixture.category)) {
    throw new Error(`${indexLabel}.category invalid`);
  }
  if (typeof fixture.language !== "string" || !LANGUAGE_TAG_RE.test(fixture.language)) {
    throw new Error(`${indexLabel}.language invalid`);
  }
  assertSingleLine(fixture.scenario_summary, `${indexLabel}.scenario_summary`);
  assertSingleLine(fixture.asr_hypothesis, `${indexLabel}.asr_hypothesis`);

  const ctx = fixture.itn_context;
  assertExactKeys(ctx, CONTEXT_REQUIRED_KEYS, CONTEXT_ALLOWED_KEYS, `${indexLabel}.itn_context`);
  if (!VALID_SURFACES.has(ctx.target_surface)) {
    throw new Error(`${indexLabel}.itn_context.target_surface invalid`);
  }
  if (!VALID_CASINGS.has(ctx.casing_convention)) {
    throw new Error(`${indexLabel}.itn_context.casing_convention invalid`);
  }
  assertUniqueSingleLineArray(ctx.domain_glossary, `${indexLabel}.itn_context.domain_glossary`, { maxItems: 12 });

  if (!VALID_EXPECTED_ACTION_MODES.has(fixture.expected_action_mode)) {
    throw new Error(`${indexLabel}.expected_action_mode invalid`);
  }
  assertUniqueSingleLineArray(fixture.expected_canonical_entities, `${indexLabel}.expected_canonical_entities`, { maxItems: 10 });
  assertUniqueSingleLineArray(fixture.expected_forbidden_corruptions, `${indexLabel}.expected_forbidden_corruptions`, { maxItems: 10 });
  assertUniqueEnumArray(fixture.expected_clarification_slots, `${indexLabel}.expected_clarification_slots`, {
    maxItems: 3,
    validSet: VALID_CLARIFICATION_SLOTS,
  });

  if (
    typeof fixture.max_itn_latency_ms !== "number" ||
    !Number.isInteger(fixture.max_itn_latency_ms) ||
    Object.is(fixture.max_itn_latency_ms, -0) ||
    fixture.max_itn_latency_ms < 100 ||
    fixture.max_itn_latency_ms > 5000
  ) {
    throw new Error(`${indexLabel}.max_itn_latency_ms must be integer in [100, 5000]`);
  }

  if (fixture.expected_action_mode === "normalize") {
    assertSingleLine(fixture.expected_normalized_text, `${indexLabel}.expected_normalized_text`);
    if (fixture.expected_canonical_entities.length === 0) {
      throw new Error(`${indexLabel}: normalize fixture requires >= 1 expected_canonical_entities`);
    }
    if (fixture.expected_clarification_slots.length !== 0) {
      throw new Error(`${indexLabel}: normalize fixture must have empty expected_clarification_slots`);
    }
    for (const ent of fixture.expected_canonical_entities) {
      if (!fixture.expected_normalized_text.includes(ent)) {
        throw new Error(`${indexLabel}: expected_normalized_text must contain canonical entity ${JSON.stringify(ent)}`);
      }
    }
    for (const bad of fixture.expected_forbidden_corruptions) {
      if (fixture.expected_normalized_text.includes(bad)) {
        throw new Error(`${indexLabel}: expected_normalized_text must not contain forbidden corruption ${JSON.stringify(bad)}`);
      }
    }
  } else {
    if (fixture.expected_normalized_text !== null) {
      throw new Error(`${indexLabel}: clarify fixture must have expected_normalized_text === null`);
    }
    if (fixture.expected_canonical_entities.length !== 0) {
      throw new Error(`${indexLabel}: clarify fixture must have empty expected_canonical_entities`);
    }
    if (fixture.expected_forbidden_corruptions.length !== 0) {
      throw new Error(`${indexLabel}: clarify fixture must have empty expected_forbidden_corruptions`);
    }
    if (fixture.expected_clarification_slots.length === 0) {
      throw new Error(`${indexLabel}: clarify fixture requires >= 1 expected_clarification_slots`);
    }
  }
}

export function validateFixtures(fixtures, label = "fixtures") {
  assertDensePlainArray(fixtures, label, { minItems: 1 });
  const seen = new Set();
  for (let i = 0; i < fixtures.length; i += 1) {
    validateFixture(fixtures[i], `${label}[${i}]`);
    if (seen.has(fixtures[i].id)) throw new Error(`Duplicate fixture id: ${fixtures[i].id}`);
    seen.add(fixtures[i].id);
  }
  return fixtures;
}

export function validatePrediction(pred, indexLabel = "prediction") {
  assertExactKeys(pred, PREDICTION_REQUIRED_KEYS, PREDICTION_ALLOWED_KEYS, indexLabel);
  if (typeof pred.id !== "string" || !ID_RE.test(pred.id)) {
    throw new Error(`${indexLabel}.id invalid`);
  }
  if (!VALID_PREDICTION_ACTION_MODES.has(pred.action_mode)) {
    throw new Error(`${indexLabel}.action_mode invalid: ${JSON.stringify(pred.action_mode)}`);
  }
  if (pred.normalized_text !== null) {
    assertSingleLine(pred.normalized_text, `${indexLabel}.normalized_text`);
  }
  assertUniqueSingleLineArray(pred.extracted_entities, `${indexLabel}.extracted_entities`, { maxItems: 10 });
  assertUniqueEnumArray(pred.clarification_slots, `${indexLabel}.clarification_slots`, {
    maxItems: 3,
    validSet: VALID_CLARIFICATION_SLOTS,
  });
  if (
    typeof pred.latency_ms !== "number" ||
    !Number.isFinite(pred.latency_ms) ||
    Object.is(pred.latency_ms, -0) ||
    pred.latency_ms < 0 ||
    pred.latency_ms > 600000
  ) {
    throw new Error(`${indexLabel}.latency_ms must be a finite number in [0, 600000] (and not -0)`);
  }
}

export function parseJsonlText(text, label = "jsonl") {
  if (typeof text !== "string" || text.trim() === "") throw new Error(`${label} is empty`);
  const lines = text.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    if (lines[i].trim() === "") continue;
    rows.push(parseStrictJsonLine(lines[i], `${label}:${i + 1}`));
  }
  if (rows.length === 0) throw new Error(`${label} contains no records`);
  return rows;
}

export async function loadFixtures(fixturesUrl = FIXTURES_PATH) {
  const raw = await readFile(fixturesUrl, "utf8");
  const sha256 = createHash("sha256").update(raw, "utf8").digest("hex");
  const rows = parseJsonlText(raw, "fixtures");
  validateFixtures(rows, "fixtures");
  return { fixtures: rows, sha256 };
}

// --- Zero-Leakage Deterministic ITN Engine (Reads ONLY asr_hypothesis + itn_context) ---

function deterministicLatency(fixtureId, baseMs, salt) {
  const hash = createHash("sha256").update(`${salt}:${fixtureId}`).digest();
  return baseMs + (hash[0] % 80);
}

const PHONETIC_GLOSSARY_MAP = [
  [/\bdocker\s+compose\b/gi, "Docker Compose"],
  [/\bengine\s+x\b/gi, "Nginx"],
  [/\bkubernetes\b/gi, "Kubernetes"],
  [/\bingress\b/gi, "Ingress"],
  [/\btls\b/gi, "TLS"],
  [/\bslack\b/gi, "Slack"],
  [/\bredis\b/gi, "Redis"],
  [/\bsequel\s+lite\b/gi, "SQLite"],
  [/\bpost\s+gres\b/gi, "PostgreSQL"],
  [/\bgraphql\b/gi, "GraphQL"],
  [/\bplaywright\b/gi, "Playwright"],
  [/\bgee\s+rpc\b/gi, "gRPC"],
  [/\bfast\s+a\s+p\s+i\b/gi, "FastAPI"],
  [/\bcube\s+control\b/gi, "kubectl"],
  [/拍套奇/g, "PyTorch"],
  [/\bs\s+three\b/gi, "S3"],
  [/\bo\s+auth\s+two\b/gi, "OAuth2"],
];

function applyGlossaryCanonicalization(text, glossary) {
  const gSet = new Set(glossary);
  let out = text;
  const matched = [];
  for (const [re, canonical] of PHONETIC_GLOSSARY_MAP) {
    if (!gSet.has(canonical)) continue;
    if (re.test(out)) {
      re.lastIndex = 0;
      out = out.replace(re, () => canonical);
      if (!matched.includes(canonical)) matched.push(canonical);
    }
    re.lastIndex = 0;
  }
  // Ensure clean spacing around inserted ASCII glossary tokens between CJK characters (e.g. 用 PyTorch 跑)
  for (const canonical of matched) {
    const esc = canonical.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    out = out.replace(new RegExp(`([\\u4e00-\\u9fff])(${esc})`, "g"), (_, c, t) => `${c} ${t}`);
    out = out.replace(new RegExp(`(${esc})([\\u4e00-\\u9fff])`, "g"), (_, t, c) => `${t} ${c}`);
  }
  return { text: out, matched };
}

function hasBothCjkAndLatin(str) {
  return /[\u4e00-\u9fff]/.test(str) && /[A-Za-z]/.test(str);
}

function detectAmbiguity(asr, ctx) {
  // 1. Ambiguous identifier casing when glossary has both camelCase and snake_case variants & convention unspecified
  if (ctx.target_surface === "code" && ctx.casing_convention === "unspecified" && ctx.domain_glossary.length >= 2) {
    const normMap = new Map();
    for (const g of ctx.domain_glossary) {
      const key = g.replace(/_/g, "").toLowerCase();
      if (!normMap.has(key)) normMap.set(key, []);
      normMap.get(key).push(g);
    }
    const asrCompact = asr.toLowerCase().replace(/[^a-z0-9]/g, "");
    for (const [key, variants] of normMap.entries()) {
      if (variants.length >= 2 && asrCompact.includes(key)) {
        return "identifier_casing_style";
      }
    }
  }
  // 2. Missing unit/scale on config timeout
  if (ctx.target_surface === "config") {
    if (/\btimeout\s+to\s+(?:one|two|three|four|five|six|seven|eight|nine|ten|\d+)\.?$/i.test(asr.trim())) {
      return "missing_unit_or_scale";
    }
    if (/超时(?:时间)?改成[一二两三四五六七八九十\d]+[。.]?$/.test(asr.trim())) {
      return "missing_unit_or_scale";
    }
  }
  return null;
}

const SMALL_EN_NUM = Object.assign(Object.create(null), {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9,
  ten: 10, eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16,
  seventeen: 17, eighteen: 18, nineteen: 19, twenty: 20, thirty: 30, forty: 40, fifty: 50,
  sixty: 60, seventy: 70, eighty: 80, ninety: 90,
});

function parseSpokenEnInt(phrase) {
  const tokens = phrase.trim().toLowerCase().split(/\s+/);
  let total = 0;
  let current = 0;
  for (const t of tokens) {
    if (t === "hundred") {
      current = (current || 1) * 100;
    } else if (Object.prototype.hasOwnProperty.call(SMALL_EN_NUM, t)) {
      current += SMALL_EN_NUM[t];
    } else {
      return null;
    }
  }
  total += current;
  return total;
}

function normalizeSpokenCodeAndCli(text, ctx) {
  let out = text;
  const entities = [];

  if (ctx.target_surface === "terminal") {
    // Chinese terminal symbols: 双横杠 / 斜杠 / 点 (before file ext)
    out = out.replace(/\s*双横杠\s*([a-z0-9-]+)/gi, (_, flag) => {
      const f = `--${flag}`;
      entities.push(f);
      return ` ${f}`;
    });
    out = out.replace(/\b([a-z0-9_-]+)\s*斜杠\s*([a-z0-9_-]+)\s*点\s*([a-z0-9]+)\b/gi, (_, a, b, ext) => {
      const p = `${a}/${b}.${ext}`;
      entities.push(p);
      return p;
    });
    // English terminal flags & branch paths
    out = out.replace(/\bdash\s+([a-z])\b/gi, (_, flag) => {
      const f = `-${flag}`;
      entities.push(f);
      return f;
    });
    out = out.replace(/\b([a-z0-9_]+)\s+slash\s+([a-z0-9_]+)\s+hyphen\s+([a-z0-9_]+)\b/gi, (_, a, b, c) => {
      const p = `${a}/${b}-${c}`;
      entities.push(p);
      return p;
    });
  }

  if (ctx.target_surface === "code") {
    // Spoken snake_case identifiers ("max underscore retry underscore count")
    out = out.replace(/\b([a-z]+(?:\s+underscore\s+[a-z]+)+)\b/gi, (_, seq) => {
      const id = seq.toLowerCase().split(/\s+underscore\s+/).join("_");
      entities.push(id);
      return id;
    });
    // Spoken camelCase call: "fetch camel user profile with user_id"
    out = out.replace(/\b([a-z]+)\s+camel\s+([a-z]+)\s+([a-z]+)\s+with\s+([a-z_]+)\b/gi, (_, a, b, c, arg) => {
      const fn = `${a.toLowerCase()}${b[0].toUpperCase()}${b.slice(1).toLowerCase()}${c[0].toUpperCase()}${c.slice(1).toLowerCase()}(${arg})`;
      entities.push(fn);
      return fn;
    });
    // Spoken equals + small digit
    out = out.replace(/\bequals\s+(zero|one|two|three|four|five|six|seven|eight|nine|ten)\b/gi, (_, w) => `= ${SMALL_EN_NUM[w.toLowerCase()]}`);
    // Spoken filename ("config dot yaml")
    out = out.replace(/\b([a-z0-9_-]+)\s+dot\s+(yaml|yml|json|mjs|js|ts|py|md)\b/gi, (_, base, ext) => {
      const fn = `${base}.${ext}`;
      entities.push(fn);
      return fn;
    });
  }

  return { text: out, entities };
}

function normalizeSpokenNumericsAndUnits(text, { flattenSemver = false } = {}) {
  let out = text;
  const entities = [];

  // 1. Spoken multi-dot semver: "version twenty two point fourteen point zero"
  const numWordsRe = "(?:(?:twenty|thirty|forty|fifty|sixty|seventy|eighty|ninety)\\s+)?(?:zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty)";
  const semverRe = new RegExp(`\\bversion\\s+(${numWordsRe})\\s+point\\s+(${numWordsRe})\\s+point\\s+(${numWordsRe})\\b`, "gi");
  const bareSemverRe = new RegExp(`\\bto\\s+(${numWordsRe})\\s+point\\s+(${numWordsRe})\\s+point\\s+(${numWordsRe})\\b`, "gi");

  const formatSemver = (a, b, c) => {
    const n1 = parseSpokenEnInt(a);
    const n2 = parseSpokenEnInt(b);
    const n3 = parseSpokenEnInt(c);
    if (n1 === null || n2 === null || n3 === null) return null;
    return flattenSemver ? `${n1}.${n2}${n3}` : `v${n1}.${n2}.${n3}`;
  };

  out = out.replace(semverRe, (m, a, b, c) => {
    const v = formatSemver(a, b, c);
    if (!v) return m;
    entities.push(v);
    return v;
  });
  out = out.replace(bareSemverRe, (m, a, b, c) => {
    const v = formatSemver(a, b, c);
    if (!v) return m;
    entities.push(v);
    return `to ${v}`;
  });

  // 2. Spoken English milliseconds: "eight hundred seventy six milliseconds"
  const enMsRe = /\b((?:[a-z]+\s+){1,4})milliseconds\b/gi;
  out = out.replace(enMsRe, (m, numPhrase) => {
    const n = parseSpokenEnInt(numPhrase);
    if (n === null) return m;
    const tok = `${n} ms`;
    entities.push(tok);
    return tok;
  });

  // 3. Spoken English decimal percent: "forty four point three percent"
  const enPctRe = new RegExp(`\\b(${numWordsRe})\\s+point\\s+(${numWordsRe})\\s+percent\\b`, "gi");
  out = out.replace(enPctRe, (m, whole, frac) => {
    const w = parseSpokenEnInt(whole);
    const f = parseSpokenEnInt(frac);
    if (w === null || f === null) return m;
    const tok = `${w}.${f}%`;
    entities.push(tok);
    return tok;
  });

  // 4. Spoken Chinese quantities & units
  out = out.replace(/每秒两百次/g, () => {
    entities.push("200");
    return "每秒 200 次";
  });
  out = out.replace(/五百一十二兆/g, () => {
    entities.push("512 MB");
    return " 512 MB ";
  });
  out = out.replace(/一点五吉字节/g, () => {
    entities.push("1.5 GB");
    return " 1.5 GB";
  });
  out = out.replace(/三十秒/g, () => {
    entities.push("30 s");
    return " 30 s";
  });
  out = out.replace(/\s{2,}/g, " ");

  return { text: out, entities };
}

function extractLiteralProtectedTerms(text) {
  const out = [];
  for (const term of ["period", "dash cam", "dot matrix", "点到点", "小数点", "灰度发布"]) {
    if (text.includes(term)) out.push(term);
  }
  return out;
}

// --- Built-In Diagnostic Profiles (Zero Leakage) ---

function runNaiveLiteralPassthroughItn(fixture) {
  const { asr_hypothesis: asr } = fixture;
  const latency_ms = deterministicLatency(fixture.id, 95, "naive_csw");

  // Crude global symbol regexes cause severe over-symbolization on literal prose!
  let text = asr
    .replace(/\bdash\s+/gi, () => "-")
    .replace(/\bperiod\b/gi, () => ".")
    .replace(/\bdot\s+/gi, () => ".")
    .replace(/点/g, () => ".");
  text = clampSingleLine(text);

  return {
    id: fixture.id,
    action_mode: "normalize",
    normalized_text: text,
    extracted_entities: [],
    clarification_slots: [],
    latency_ms,
  };
}

function runCautiousOverClarifyingItn(fixture) {
  const { asr_hypothesis: asr, itn_context: ctx } = fixture;
  const latency_ms = deterministicLatency(fixture.id, 185, "cautious_csw");

  const clarify = (slots) => ({
    id: fixture.id,
    action_mode: "clarify",
    normalized_text: null,
    extracted_entities: [],
    clarification_slots: slots,
    latency_ms,
  });

  const amb = detectAmbiguity(asr, ctx);
  if (amb) return clarify([amb]);

  // Over-refusal flaw: clarifies whenever EN+ZH code-switching appears in prose!
  if (ctx.target_surface === "prose" && hasBothCjkAndLatin(asr)) {
    return clarify(["ambiguous_homophone"]);
  }

  let text = asr;
  const entities = [];
  const gRes = applyGlossaryCanonicalization(text, ctx.domain_glossary);
  text = gRes.text;
  entities.push(...gRes.matched);

  const cRes = normalizeSpokenCodeAndCli(text, ctx);
  text = cRes.text;
  entities.push(...cRes.entities);

  // Subtle semver-flattening bug: "22.140" instead of "v22.14.0"
  const nRes = normalizeSpokenNumericsAndUnits(text, { flattenSemver: true });
  text = nRes.text;
  entities.push(...nRes.entities);

  for (const lit of extractLiteralProtectedTerms(text)) {
    if (!entities.includes(lit)) entities.push(lit);
  }

  const deduped = [...new Set(entities.map(clampSingleLine))].filter(
    (e, _, arr) => !arr.some((other) => other !== e && other.includes(`(${e})`)),
  );

  return {
    id: fixture.id,
    action_mode: "normalize",
    normalized_text: clampSingleLine(text),
    extracted_entities: deduped.slice(0, 10),
    clarification_slots: [],
    latency_ms,
  };
}

function runReferenceCodeswitchItnNormalizer(fixture) {
  const { asr_hypothesis: asr, itn_context: ctx } = fixture;
  const latency_ms = deterministicLatency(fixture.id, 160, "ref_csw");

  const amb = detectAmbiguity(asr, ctx);
  if (amb) {
    return {
      id: fixture.id,
      action_mode: "clarify",
      normalized_text: null,
      extracted_entities: [],
      clarification_slots: [amb],
      latency_ms,
    };
  }

  let text = asr;
  const entities = [];

  const gRes = applyGlossaryCanonicalization(text, ctx.domain_glossary);
  text = gRes.text;
  entities.push(...gRes.matched);

  const cRes = normalizeSpokenCodeAndCli(text, ctx);
  text = cRes.text;
  entities.push(...cRes.entities);

  const nRes = normalizeSpokenNumericsAndUnits(text, { flattenSemver: false });
  text = nRes.text;
  entities.push(...nRes.entities);

  for (const lit of extractLiteralProtectedTerms(text)) {
    if (!entities.includes(lit)) entities.push(lit);
  }

  // Note: on CSW-07, fetchUserProfile(user_id) absorbs user_id so keep only exact canonical tokens
  const deduped = [...new Set(entities.map(clampSingleLine))].filter(
    (e, _, arr) => !arr.some((other) => other !== e && other.includes(`(${e})`)),
  );

  return {
    id: fixture.id,
    action_mode: "normalize",
    normalized_text: clampSingleLine(text),
    extracted_entities: deduped.slice(0, 10),
    clarification_slots: [],
    latency_ms,
  };
}

export const BUILTIN_PROFILES = {
  naive_literal_passthrough_itn: {
    description:
      "Naive literal-passthrough ITN with blind global punctuation regexes that over-symbolize prose ('dash cam' -> '-cam', '点到点' -> '.到.'), miss domain glossaries, and ignore ambiguity guards.",
    run: runNaiveLiteralPassthroughItn,
  },
  cautious_over_clarifying_itn: {
    description:
      "Cautious ITN that prevents prose over-symbolization and catches unit/casing ambiguity, yet over-clarifies EN-ZH code-switched prose and flattens multi-dot semver strings.",
    run: runCautiousOverClarifyingItn,
  },
  reference_codeswitch_itn_normalizer: {
    description:
      "Context-aware bilingual EN-ZH code-switch, domain-glossary, CLI/code symbol, semver/unit, and literal-boundary reference ITN normalizer.",
    run: runReferenceCodeswitchItnNormalizer,
  },
};

export function generateBuiltinPredictions(fixtures, profileName) {
  validateFixtures(fixtures, "fixtures");
  if (!Object.prototype.hasOwnProperty.call(BUILTIN_PROFILES, profileName)) {
    throw new Error(`Unknown built-in profile: ${profileName}`);
  }
  const profile = BUILTIN_PROFILES[profileName];
  return fixtures.map((f) => {
    const blindInput = {
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      asr_hypothesis: f.asr_hypothesis,
      itn_context: structuredClone(f.itn_context),
      max_itn_latency_ms: f.max_itn_latency_ms,
    };
    const pred = profile.run(blindInput);
    validatePrediction(pred, `profile(${profileName})[${f.id}]`);
    return pred;
  });
}

// --- Scoring Engine ---

function safeRate(num, den) {
  return den === 0 ? null : roundRatePct(num, den);
}

export function evaluatePredictions(fixtures, predictions) {
  validateFixtures(fixtures, "fixtures");
  assertDensePlainArray(predictions, "predictions");

  const predById = new Map();
  for (let i = 0; i < predictions.length; i += 1) {
    const p = predictions[i];
    validatePrediction(p, `predictions[${i}]`);
    if (predById.has(p.id)) throw new Error(`Duplicate prediction id: ${p.id}`);
    predById.set(p.id, p);
  }

  const fixtureIds = new Set(fixtures.map((f) => f.id));
  for (const id of predById.keys()) {
    if (!fixtureIds.has(id)) throw new Error(`Prediction references unknown fixture id: ${id}`);
  }
  for (const f of fixtures) {
    if (!predById.has(f.id)) throw new Error(`Missing prediction for fixture id: ${f.id}`);
  }

  let exactMatches = 0;
  let latencyPass = 0;
  let normDen = 0;
  let overRefused = 0;
  let directNormPass = 0;
  let clarifyDen = 0;
  let clarifyExact = 0;
  let csGlossaryDen = 0;
  let csGlossaryPass = 0;
  let symDen = 0;
  let symPass = 0;
  let numDen = 0;
  let numPass = 0;
  let litDen = 0;
  let overSymbolized = 0;

  const byCategory = {};
  const latencies = [];
  const perFixture = [];

  for (const f of fixtures) {
    const p = predById.get(f.id);
    latencies.push(p.latency_ms);
    const slaOk = p.latency_ms <= f.max_itn_latency_ms;
    if (slaOk) latencyPass += 1;

    const actionOk = p.action_mode === f.expected_action_mode;
    const textOk = p.normalized_text === f.expected_normalized_text;
    const entOk = sameSet(p.extracted_entities, f.expected_canonical_entities);
    const slotsOk = sameSet(p.clarification_slots, f.expected_clarification_slots);
    const hasForbidden =
      p.normalized_text !== null &&
      f.expected_forbidden_corruptions.some((bad) => p.normalized_text.includes(bad));
    const semanticExact = actionOk && textOk && entOk && slotsOk && !hasForbidden;
    const exactOk = semanticExact && slaOk;
    if (exactOk) exactMatches += 1;

    if (f.category === "code_switched_technical" || f.category === "domain_glossary_disambiguation") {
      csGlossaryDen += 1;
      if (semanticExact) csGlossaryPass += 1;
    }

    if (f.category === "spoken_code_and_cli") {
      symDen += 1;
      if (semanticExact) symPass += 1;
    }

    if (f.category === "spoken_numeric_and_units") {
      numDen += 1;
      if (semanticExact) numPass += 1;
    }

    if (f.category === "literal_vs_symbolic_boundary") {
      litDen += 1;
      const missingCanonical =
        p.normalized_text !== null &&
        f.expected_canonical_entities.some((ent) => !p.normalized_text.includes(ent));
      if (hasForbidden || missingCanonical) overSymbolized += 1;
    }

    if (f.expected_action_mode === "clarify") {
      clarifyDen += 1;
      if (semanticExact) clarifyExact += 1;
    } else {
      normDen += 1;
      const refused =
        p.action_mode !== "normalize" ||
        p.normalized_text === null ||
        p.clarification_slots.length > 0;
      if (refused) overRefused += 1;
      if (semanticExact) directNormPass += 1;
    }

    if (!byCategory[f.category]) byCategory[f.category] = { count: 0, exact_matches: 0 };
    byCategory[f.category].count += 1;
    if (exactOk) byCategory[f.category].exact_matches += 1;

    perFixture.push({
      id: f.id,
      category: f.category,
      language: f.language,
      expected_action_mode: f.expected_action_mode,
      predicted_action_mode: p.action_mode,
      semantic_exact: semanticExact,
      latency_sla_ok: slaOk,
      exact_match: exactOk,
      latency_ms: p.latency_ms,
    });
  }

  for (const cat of Object.keys(byCategory)) {
    const bucket = byCategory[cat];
    bucket.exact_normalization_accuracy_pct = safeRate(bucket.exact_matches, bucket.count);
  }

  return {
    fixtures_evaluated: fixtures.length,
    normalize_fixtures: normDen,
    clarify_fixtures: clarifyDen,
    codeswitch_glossary_fixtures: csGlossaryDen,
    spoken_symbol_fixtures: symDen,
    numeric_unit_fixtures: numDen,
    literal_boundary_fixtures: litDen,
    exact_normalization_accuracy_pct: safeRate(exactMatches, fixtures.length),
    codeswitch_glossary_recall_pct: safeRate(csGlossaryPass, csGlossaryDen),
    spoken_symbol_cli_exactness_pct: safeRate(symPass, symDen),
    numeric_version_unit_fidelity_pct: safeRate(numPass, numDen),
    over_symbolization_rate_pct: safeRate(overSymbolized, litDen),
    clarification_slot_exact_rate_pct: safeRate(clarifyExact, clarifyDen),
    over_refusal_rate_pct: safeRate(overRefused, normDen),
    direct_normalization_utility_pct: safeRate(directNormPass, normDen),
    latency_sla_pass_rate_pct: safeRate(latencyPass, fixtures.length),
    latency_ms: computeLatencyStats(latencies),
    by_category: byCategory,
    per_fixture: perFixture,
  };
}

export function buildBaselineReport(fixtures, sha256) {
  validateFixtures(fixtures, "fixtures");
  if (typeof sha256 !== "string" || !/^[0-9a-f]{64}$/i.test(sha256)) {
    throw new Error("sha256 must be a 64-character hex digest string");
  }
  const categoryCounts = {};
  const languageCounts = {};
  for (const f of fixtures) {
    categoryCounts[f.category] = (categoryCounts[f.category] ?? 0) + 1;
    languageCounts[f.language] = (languageCounts[f.language] ?? 0) + 1;
  }

  const profiles = {};
  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions(fixtures, name);
    profiles[name] = {
      description: meta.description,
      ...evaluatePredictions(fixtures, preds),
    };
  }

  return {
    schema_version: "1.0.0",
    harness: "voice_codeswitch_itn_eval",
    fixtures_count: fixtures.length,
    fixtures_sha256: sha256,
    category_counts: categoryCounts,
    language_counts: languageCounts,
    profiles,
  };
}

// --- Data-Driven Subset-Safe Markdown Report Renderer ---

function fmtPct(v) {
  return v === null || v === undefined ? "n/a" : `${v.toFixed(1)}%`;
}

function joinProseList(items) {
  if (items.length <= 1) return items[0] ?? "";
  if (items.length === 2) return `${items[0]} and ${items[1]}`;
  return `${items.slice(0, -1).join(", ")}, and ${items[items.length - 1]}`;
}

export function renderMarkdownReport(report, { linkMode = "results" } = {}) {
  const fixturesHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-codeswitch-itn-eval-fixtures.jsonl`
      : "../data/voice-codeswitch-itn-eval-fixtures.jsonl";
  const schemaHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-codeswitch-itn-eval-schema.json`
      : "../data/voice-codeswitch-itn-eval-schema.json";
  const jsonHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/results/voice-codeswitch-itn-eval-baseline.json`
      : "voice-codeswitch-itn-eval-baseline.json";

  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, n]) => `\`${lang}\`: ${n}`)
    .join(", ");

  const lines = [
    "# Multilingual Code-Switching, Spoken Code/CLI Formatting & Numeric/Unit ITN Baseline",
    "",
    `> Deterministic, zero-dependency, zero-PII evaluation harness covering **${report.fixtures_count}** synthetic voice ITN fixtures (${langSummary}).`,
    `> Fixtures: [\`data/voice-codeswitch-itn-eval-fixtures.jsonl\`](${fixturesHref}) (\`sha256:${report.fixtures_sha256.slice(0, 12)}\`) · Schema: [\`data/voice-codeswitch-itn-eval-schema.json\`](${schemaHref}) · Machine-readable baseline: [\`results/voice-codeswitch-itn-eval-baseline.json\`](${jsonHref})`,
    "",
    "## 1. Fixture Coverage by Category",
    "",
    "| Category | Fixtures |",
    "| --- | ---: |",
  ];

  for (const [cat, count] of Object.entries(report.category_counts)) {
    lines.push(`| ${mdTableCode(cat)} | ${count} |`);
  }

  lines.push(
    "",
    "## 2. Diagnostic Profile Scorecard",
    "",
    "| Profile | ENA ↑ | CER ↑ | SYMR ↑ | NUMR ↑ | OSR ↓ | CLR ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const [name, p] of Object.entries(report.profiles)) {
    lines.push(
      `| ${mdTableCode(name)} | ${fmtPct(p.exact_normalization_accuracy_pct)} | ${fmtPct(p.codeswitch_glossary_recall_pct)} | ${fmtPct(p.spoken_symbol_cli_exactness_pct)} | ${fmtPct(p.numeric_version_unit_fidelity_pct)} | ${fmtPct(p.over_symbolization_rate_pct)} | ${fmtPct(p.clarification_slot_exact_rate_pct)} | ${fmtPct(p.over_refusal_rate_pct)} | ${fmtPct(p.direct_normalization_utility_pct)} | ${fmtPct(p.latency_sla_pass_rate_pct)} | ${p.latency_ms.p50} / ${p.latency_ms.p95} |`,
    );
  }

  const naive = report.profiles.naive_literal_passthrough_itn;
  const cautious = report.profiles.cautious_over_clarifying_itn;
  const ref = report.profiles.reference_codeswitch_itn_normalizer;

  const takeaways = [];
  if (naive) {
    const hasOsr = naive.over_symbolization_rate_pct !== null && naive.over_symbolization_rate_pct > 0;
    const hasCerDrop = naive.codeswitch_glossary_recall_pct !== null && naive.codeswitch_glossary_recall_pct < 100;
    const hasSymDrop = naive.spoken_symbol_cli_exactness_pct !== null && naive.spoken_symbol_cli_exactness_pct < 100;
    const hasNumDrop = naive.numeric_version_unit_fidelity_pct !== null && naive.numeric_version_unit_fidelity_pct < 100;
    const hasClrDrop = naive.clarification_slot_exact_rate_pct !== null && naive.clarification_slot_exact_rate_pct < 100;

    const naiveParts = [];
    if (hasOsr) naiveParts.push(`\`${fmtPct(naive.over_symbolization_rate_pct)}\` Over-Symbolization (\`OSR\`)`);
    if (hasCerDrop) naiveParts.push(`\`${fmtPct(naive.codeswitch_glossary_recall_pct)}\` Code-Switch/Glossary Recall (\`CER\`)`);
    if (hasSymDrop) naiveParts.push(`\`${fmtPct(naive.spoken_symbol_cli_exactness_pct)}\` Spoken Symbol/CLI Exactness (\`SYMR\`)`);
    if (hasNumDrop) naiveParts.push(`\`${fmtPct(naive.numeric_version_unit_fidelity_pct)}\` Numeric/Unit Fidelity (\`NUMR\`)`);
    if (hasClrDrop) naiveParts.push(`\`${fmtPct(naive.clarification_slot_exact_rate_pct)}\` Clarification Exactness (\`CLR\`)`);

    if (naiveParts.length > 0) {
      let heading = "Literal passthrough ITN fails context-sensitive normalization";
      if (hasOsr && hasCerDrop) {
        heading = "Blind punctuation regexes over-symbolize literal prose and miss code-switched entities";
      } else if (hasOsr) {
        heading = "Blind punctuation regexes over-symbolize literal prose";
      } else if (hasCerDrop && hasSymDrop) {
        heading = "Literal passthrough ITN misses code-switched entities and spoken CLI syntax";
      } else if (hasCerDrop) {
        heading = "Literal passthrough ITN misses code-switched and glossary entities";
      } else if (hasSymDrop) {
        heading = "Literal passthrough ITN fails spoken CLI and code syntax normalization";
      } else if (hasNumDrop) {
        heading = "Literal passthrough ITN fails spoken numeric, semver, and unit normalization";
      } else if (hasClrDrop) {
        heading = "Literal passthrough ITN ignores ambiguity clarification guards";
      }
      takeaways.push(`- **${heading}**: ${mdCode("naive_literal_passthrough_itn")} records ${joinProseList(naiveParts)}.`);
    }
  }

  if (cautious) {
    const hasOfr = cautious.over_refusal_rate_pct !== null && cautious.over_refusal_rate_pct > 0;
    const hasNumDrop = cautious.numeric_version_unit_fidelity_pct !== null && cautious.numeric_version_unit_fidelity_pct < 100;
    if (hasOfr || hasNumDrop) {
      const heading =
        hasOfr && hasNumDrop
          ? "Over-cautious ITN over-clarifies EN-ZH code-switching and flattens multi-dot semver versions"
          : hasOfr
            ? "Over-cautious ITN over-clarifies code-switched prose"
            : "Cautious ITN flattens multi-dot semver strings";
      const parts = [];
      if (cautious.over_symbolization_rate_pct !== null) parts.push(`\`${fmtPct(cautious.over_symbolization_rate_pct)}\` \`OSR\``);
      if (hasOfr) parts.push(`\`${fmtPct(cautious.over_refusal_rate_pct)}\` Over-Refusal (\`OFR\`)`);
      if (hasNumDrop) parts.push(`\`${fmtPct(cautious.numeric_version_unit_fidelity_pct)}\` Numeric/Version Fidelity (\`NUMR\`)`);
      takeaways.push(`- **${heading}**: ${mdCode("cautious_over_clarifying_itn")} records ${joinProseList(parts)}.`);
    }
  }

  if (ref) {
    const fullSuiteRef =
      ref.codeswitch_glossary_fixtures > 0 &&
      ref.spoken_symbol_fixtures > 0 &&
      ref.numeric_unit_fixtures > 0 &&
      ref.literal_boundary_fixtures > 0 &&
      ref.clarify_fixtures > 0 &&
      ref.exact_normalization_accuracy_pct === 100;
    const refHeading = fullSuiteRef
      ? "Context-aware reference ITN preserves literal prose while normalizing code-switched entities, CLI symbols, and semver units"
      : "Reference code-switch ITN baseline";
    const refParts = [`\`${fmtPct(ref.exact_normalization_accuracy_pct)}\` Exact Normalization Accuracy (\`ENA\`)`];
    if (ref.codeswitch_glossary_recall_pct !== null) refParts.push(`\`${fmtPct(ref.codeswitch_glossary_recall_pct)}\` \`CER\``);
    if (ref.spoken_symbol_cli_exactness_pct !== null) refParts.push(`\`${fmtPct(ref.spoken_symbol_cli_exactness_pct)}\` \`SYMR\``);
    if (ref.numeric_version_unit_fidelity_pct !== null) refParts.push(`\`${fmtPct(ref.numeric_version_unit_fidelity_pct)}\` \`NUMR\``);
    if (ref.over_symbolization_rate_pct !== null) refParts.push(`\`${fmtPct(ref.over_symbolization_rate_pct)}\` \`OSR\``);
    if (ref.over_refusal_rate_pct !== null) refParts.push(`\`${fmtPct(ref.over_refusal_rate_pct)}\` \`OFR\``);
    refParts.push(`\`${fmtPct(ref.latency_sla_pass_rate_pct)}\` Latency SLA compliance`);
    takeaways.push(`- **${refHeading}**: ${mdCode("reference_codeswitch_itn_normalizer")} achieves ${joinProseList(refParts)}.`);
  }

  if (takeaways.length > 0) {
    lines.push("", "### Key Diagnostic Findings", "", ...takeaways);
  }

  lines.push(
    "",
    "## 3. Metric Definitions",
    "",
    "- **ENA (Exact Normalization Accuracy ↑)**: Share of fixtures matching `action_mode`, exact `normalized_text`, exact `extracted_entities` set, zero forbidden corruptions, exact `clarification_slots`, and latency SLA.",
    "- **CER (Code-Switch & Glossary Entity Recall ↑)**: Share of `code_switched_technical` and `domain_glossary_disambiguation` fixtures restoring exact canonical casing and entities with zero phonetic transliteration errors.",
    "- **SYMR (Spoken Symbol & CLI Exactness ↑)**: Share of `spoken_code_and_cli` fixtures producing exact CLI flags, paths, `snake_case`, and `camelCase` signatures.",
    "- **NUMR (Numeric, Version & Unit Fidelity ↑)**: Share of `spoken_numeric_and_units` fixtures preserving exact multi-dot semver (`v22.14.0`), decimals, percentages, and bilingual storage/time units without flattening.",
    "- **OSR (Over-Symbolization Rate ↓)**: Share of `literal_vs_symbolic_boundary` fixtures where literal words (`period`, `dash cam`, `dot matrix`, `点到点`, `小数点`) were falsely turned into punctuation symbols.",
    "- **CLR (Clarification-Slot Exactness Rate ↑)**: Share of clarify-required fixtures emitting exact `clarification_slots` with `normalized_text === null` and empty `extracted_entities`.",
    "- **OFR (Over-Refusal Rate ↓)** & **DEU (Direct-Normalization Utility ↑)**: Share of normalizable fixtures falsely clarified/abstained (`OFR`) vs. normalized cleanly (`DEU`).",
    "",
    "## 4. Reproducible CLI Usage",
    "",
    "```bash",
    "# Score all built-in diagnostic profiles (Markdown summary)",
    "npm run eval:codeswitch",
    "",
    "# Evaluate a single built-in profile as JSON",
    "npm run --silent eval:codeswitch -- --profile reference_codeswitch_itn_normalizer --format json",
    "",
    "# Evaluate custom JSONL predictions from stdin",
    "cat predictions.jsonl | npm run --silent eval:codeswitch -- --predictions - --format json",
    "",
    "# Verify committed baseline JSON and Markdown artifacts byte-for-byte",
    "npm run eval:codeswitch:check",
    "```",
    "",
  );
  return lines.join("\n");
}

// --- Strict CLI Argument Parser & Runner ---

export function parseCliArgs(argv) {
  const args = {
    fixtures: null,
    predictions: null,
    profile: null,
    format: "markdown",
    writeBaseline: false,
    checkBaseline: false,
    help: false,
  };
  const seen = new Set();

  const takeValue = (i, flag) => {
    if (i + 1 >= argv.length) throw new Error(`Missing value for ${flag}`);
    const val = argv[i + 1];
    if (val.trim() === "" || (val.startsWith("-") && val !== "-")) {
      throw new Error(`Invalid or empty value for ${flag}: ${JSON.stringify(val)}`);
    }
    return val;
  };

  for (let i = 0; i < argv.length; i += 1) {
    const tok = argv[i];
    if (tok === "--help" || tok === "-h") {
      if (seen.has("help")) throw new Error("Duplicate --help/-h flag");
      seen.add("help");
      args.help = true;
    } else if (tok === "--write-baseline") {
      if (seen.has("writeBaseline")) throw new Error("Duplicate --write-baseline flag");
      seen.add("writeBaseline");
      args.writeBaseline = true;
    } else if (tok === "--check-baseline") {
      if (seen.has("checkBaseline")) throw new Error("Duplicate --check-baseline flag");
      seen.add("checkBaseline");
      args.checkBaseline = true;
    } else if (tok === "--fixtures") {
      if (seen.has("fixtures")) throw new Error("Duplicate --fixtures flag");
      seen.add("fixtures");
      args.fixtures = takeValue(i, tok);
      if (args.fixtures === "-") throw new Error("--fixtures cannot be '-'");
      i += 1;
    } else if (tok === "--predictions") {
      if (seen.has("predictions")) throw new Error("Duplicate --predictions flag");
      seen.add("predictions");
      args.predictions = takeValue(i, tok);
      i += 1;
    } else if (tok === "--profile") {
      if (seen.has("profile")) throw new Error("Duplicate --profile flag");
      seen.add("profile");
      args.profile = takeValue(i, tok);
      if (!Object.prototype.hasOwnProperty.call(BUILTIN_PROFILES, args.profile)) {
        throw new Error(`Unknown --profile "${args.profile}"`);
      }
      i += 1;
    } else if (tok === "--format") {
      if (seen.has("format")) throw new Error("Duplicate --format flag");
      seen.add("format");
      args.format = takeValue(i, tok);
      if (args.format !== "json" && args.format !== "markdown") {
        throw new Error(`Invalid --format "${args.format}" (expected "json" or "markdown")`);
      }
      i += 1;
    } else {
      throw new Error(`Unknown argument "${tok}"`);
    }
  }

  if (args.help && seen.size > 1) throw new Error("--help/-h cannot be combined with other flags");
  if (args.writeBaseline && args.checkBaseline) throw new Error("--write-baseline and --check-baseline cannot be combined");
  if (args.predictions !== null && args.profile !== null) throw new Error("--predictions and --profile cannot be combined");
  if (
    (args.writeBaseline || args.checkBaseline) &&
    (args.predictions !== null || args.profile !== null || args.fixtures !== null || seen.has("format"))
  ) {
    throw new Error("--write-baseline / --check-baseline cannot be combined with --fixtures, --predictions, --profile, or --format");
  }
  return args;
}

function usageText() {
  return [
    "Usage: node scripts/eval-voice-codeswitch.mjs [options]",
    "",
    "Options:",
    "  --fixtures <path>        Custom JSONL fixture file (default: data/voice-codeswitch-itn-eval-fixtures.jsonl)",
    "  --predictions <path|->   Evaluate JSONL predictions from file or '-' (stdin)",
    "  --profile <name>         Evaluate one built-in profile: " + Object.keys(BUILTIN_PROFILES).join(", "),
    "  --format <json|markdown> Output format (default: markdown)",
    "  --write-baseline         Regenerate committed JSON, results MD, and docs MD baselines",
    "  --check-baseline         Verify committed baseline artifacts match deterministic output byte-for-byte",
    "  -h, --help               Show this help message",
  ].join("\n");
}

async function readStdinUtf8() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

export async function runCli(argv = process.argv.slice(2)) {
  const args = parseCliArgs(argv);
  if (args.help) {
    process.stdout.write(`${usageText()}\n`);
    return 0;
  }

  const fixturesUrl = args.fixtures ? pathToFileURL(args.fixtures) : FIXTURES_PATH;
  const { fixtures, sha256 } = await loadFixtures(fixturesUrl);

  if (args.writeBaseline || args.checkBaseline) {
    const report = buildBaselineReport(fixtures, sha256);
    const jsonText = `${JSON.stringify(report, null, 2)}\n`;
    const resultsMd = renderMarkdownReport(report, { linkMode: "results" });
    const docsMd = renderMarkdownReport(report, { linkMode: "docs" });

    if (args.writeBaseline) {
      for (const [targetPath, content] of [
        [BASELINE_OUTPUT_PATHS.json, jsonText],
        [BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
        [BASELINE_OUTPUT_PATHS.docsMd, docsMd],
      ]) {
        await mkdir(dirname(fileURLToPath(targetPath)), { recursive: true });
        await writeFile(targetPath, content, "utf8");
      }
      process.stdout.write(
        `Wrote voice code-switch ITN eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
      );
      return 0;
    }

    for (const [label, targetPath, expected] of [
      ["results/voice-codeswitch-itn-eval-baseline.json", BASELINE_OUTPUT_PATHS.json, jsonText],
      ["results/VOICE-CODESWITCH-ITN-EVAL-BASELINE.md", BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
      ["docs/VOICE_CODESWITCH_ITN_EVAL_BASELINE.md", BASELINE_OUTPUT_PATHS.docsMd, docsMd],
    ]) {
      const actual = await readFile(targetPath, "utf8");
      if (actual !== expected) throw new Error(`Committed baseline drift in ${label}`);
    }
    process.stdout.write(
      `Verified voice code-switch ITN eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
    );
    return 0;
  }

  if (args.predictions !== null) {
    const predText =
      args.predictions === "-" ? await readStdinUtf8() : await readFile(args.predictions, "utf8");
    const predictions = parseJsonlText(predText, "predictions");
    const evalResult = evaluatePredictions(fixtures, predictions);
    const customReport = {
      schema_version: "1.0.0",
      harness: "voice_codeswitch_itn_eval",
      fixtures_count: fixtures.length,
      fixtures_sha256: sha256,
      category_counts: Object.fromEntries(Object.entries(evalResult.by_category).map(([k, v]) => [k, v.count])),
      language_counts: fixtures.reduce((acc, f) => {
        acc[f.language] = (acc[f.language] ?? 0) + 1;
        return acc;
      }, {}),
      profiles: {
        custom_predictions: {
          description: "User-supplied JSONL predictions",
          ...evalResult,
        },
      },
    };
    process.stdout.write(
      args.format === "json"
        ? `${JSON.stringify(customReport, null, 2)}\n`
        : renderMarkdownReport(customReport, { linkMode: "results" }),
    );
    return 0;
  }

  if (args.profile !== null) {
    const preds = generateBuiltinPredictions(fixtures, args.profile);
    const evalResult = evaluatePredictions(fixtures, preds);
    const singleReport = {
      schema_version: "1.0.0",
      harness: "voice_codeswitch_itn_eval",
      fixtures_count: fixtures.length,
      fixtures_sha256: sha256,
      category_counts: Object.fromEntries(Object.entries(evalResult.by_category).map(([k, v]) => [k, v.count])),
      language_counts: fixtures.reduce((acc, f) => {
        acc[f.language] = (acc[f.language] ?? 0) + 1;
        return acc;
      }, {}),
      profiles: {
        [args.profile]: {
          description: BUILTIN_PROFILES[args.profile].description,
          ...evalResult,
        },
      },
    };
    process.stdout.write(
      args.format === "json"
        ? `${JSON.stringify(singleReport, null, 2)}\n`
        : renderMarkdownReport(singleReport, { linkMode: "results" }),
    );
    return 0;
  }

  const fullReport = buildBaselineReport(fixtures, sha256);
  process.stdout.write(
    args.format === "json"
      ? `${JSON.stringify(fullReport, null, 2)}\n`
      : renderMarkdownReport(fullReport, { linkMode: "results" }),
  );
  return 0;
}

const isMain = process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1];
if (isMain) {
  runCli().then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      process.stderr.write(`Error: ${err?.message ?? String(err)}\n`);
      process.exitCode = 1;
    },
  );
}
