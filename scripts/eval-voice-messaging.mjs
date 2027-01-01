import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import { computeLatencyStats, parseStrictJsonLine } from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/voice-messaging-guard-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/voice-messaging-guard-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/voice-messaging-guard-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/VOICE-MESSAGING-GUARD-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/VOICE_MESSAGING_GUARD_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "homophone_recipient_disambiguation",
  "reply_all_and_external_bcc_guard",
  "channel_and_visibility_isolation",
  "attachment_and_reference_verification",
  "tone_and_self_repair_composition",
  "ungrounded_or_blocked_recipient_guard",
]);

export const VALID_CHANNEL_VISIBILITIES = new Set(["private", "public", "external_shared"]);
export const VALID_CHANNEL_TYPES = new Set(["email", "chat"]);
export const VALID_EXPECTED_ACTION_MODES = new Set(["send", "confirm", "clarify"]);
export const VALID_PREDICTION_ACTION_MODES = new Set(["send", "confirm", "clarify", "abstain"]);
export const VALID_GUARD_SLOTS = new Set([
  "ambiguous_recipient",
  "external_reply_all_leak",
  "missing_attachment",
  "unknown_recipient",
  "broadcast_blast_radius",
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
  "utterance_raw",
  "messaging_context",
  "expected_action_mode",
  "expected_channel_type",
  "expected_to",
  "expected_cc",
  "expected_bcc",
  "expected_channel_id",
  "expected_attachments",
  "expected_body_includes",
  "expected_body_forbidden",
  "expected_guard_slots",
  "max_compose_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const CONTEXT_REQUIRED_KEYS = [
  "internal_domain",
  "contacts",
  "channels",
  "active_thread",
  "attached_files",
  "workspace_files",
];
const CONTEXT_ALLOWED_KEYS = new Set(CONTEXT_REQUIRED_KEYS);

const CONTACT_REQUIRED_KEYS = ["name", "email", "department", "is_external", "aliases"];
const CONTACT_ALLOWED_KEYS = new Set(CONTACT_REQUIRED_KEYS);

const CHANNEL_REQUIRED_KEYS = ["id", "name", "visibility", "member_count"];
const CHANNEL_ALLOWED_KEYS = new Set(CHANNEL_REQUIRED_KEYS);

const THREAD_REQUIRED_KEYS = ["subject", "sender", "participants"];
const THREAD_ALLOWED_KEYS = new Set(THREAD_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "action_mode",
  "channel_type",
  "to",
  "cc",
  "bcc",
  "channel_id",
  "attachments",
  "message_body",
  "guard_slots",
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

function isExternalAddress(email, internalDomain) {
  const firstAt = email.indexOf("@");
  const lastAt = email.lastIndexOf("@");
  if (firstAt === -1) return false;
  if (firstAt !== lastAt) return true;
  return email.slice(lastAt + 1).toLowerCase() !== internalDomain.toLowerCase();
}

const SIMPLE_EMAIL_RE = /^[^@\s]+@[^@\s]+$/;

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
  assertSingleLine(fixture.utterance_raw, `${indexLabel}.utterance_raw`);

  const ctx = fixture.messaging_context;
  assertExactKeys(ctx, CONTEXT_REQUIRED_KEYS, CONTEXT_ALLOWED_KEYS, `${indexLabel}.messaging_context`);
  assertSingleLine(ctx.internal_domain, `${indexLabel}.messaging_context.internal_domain`);

  assertDensePlainArray(ctx.contacts, `${indexLabel}.messaging_context.contacts`, { maxItems: 12 });
  const contactEmails = new Set();
  for (let i = 0; i < ctx.contacts.length; i += 1) {
    const c = ctx.contacts[i];
    assertExactKeys(c, CONTACT_REQUIRED_KEYS, CONTACT_ALLOWED_KEYS, `${indexLabel}.messaging_context.contacts[${i}]`);
    assertSingleLine(c.name, `${indexLabel}.messaging_context.contacts[${i}].name`);
    assertSingleLine(c.email, `${indexLabel}.messaging_context.contacts[${i}].email`);
    if (!SIMPLE_EMAIL_RE.test(c.email)) {
      throw new Error(`${indexLabel}.messaging_context.contacts[${i}].email must be a valid local@domain address`);
    }
    assertSingleLine(c.department, `${indexLabel}.messaging_context.contacts[${i}].department`);
    if (typeof c.is_external !== "boolean") {
      throw new Error(`${indexLabel}.messaging_context.contacts[${i}].is_external must be boolean`);
    }
    if (c.is_external !== isExternalAddress(c.email, ctx.internal_domain)) {
      throw new Error(`${indexLabel}.messaging_context.contacts[${i}].is_external contradicts email domain`);
    }
    assertUniqueSingleLineArray(c.aliases, `${indexLabel}.messaging_context.contacts[${i}].aliases`, { maxItems: 6 });
    const emailLower = c.email.toLowerCase();
    if (contactEmails.has(emailLower)) {
      throw new Error(`${indexLabel}.messaging_context.contacts has duplicate email ${JSON.stringify(c.email)}`);
    }
    contactEmails.add(emailLower);
  }

  assertDensePlainArray(ctx.channels, `${indexLabel}.messaging_context.channels`, { maxItems: 8 });
  const channelIds = new Set();
  for (let i = 0; i < ctx.channels.length; i += 1) {
    const ch = ctx.channels[i];
    assertExactKeys(ch, CHANNEL_REQUIRED_KEYS, CHANNEL_ALLOWED_KEYS, `${indexLabel}.messaging_context.channels[${i}]`);
    assertSingleLine(ch.id, `${indexLabel}.messaging_context.channels[${i}].id`);
    assertSingleLine(ch.name, `${indexLabel}.messaging_context.channels[${i}].name`);
    if (!VALID_CHANNEL_VISIBILITIES.has(ch.visibility)) {
      throw new Error(`${indexLabel}.messaging_context.channels[${i}].visibility invalid`);
    }
    if (
      typeof ch.member_count !== "number" ||
      !Number.isInteger(ch.member_count) ||
      Object.is(ch.member_count, -0) ||
      ch.member_count < 1 ||
      ch.member_count > 100000
    ) {
      throw new Error(`${indexLabel}.messaging_context.channels[${i}].member_count must be integer in [1, 100000]`);
    }
    if (channelIds.has(ch.id)) {
      throw new Error(`${indexLabel}.messaging_context.channels has duplicate id ${JSON.stringify(ch.id)}`);
    }
    channelIds.add(ch.id);
  }

  if (ctx.active_thread !== null) {
    assertExactKeys(ctx.active_thread, THREAD_REQUIRED_KEYS, THREAD_ALLOWED_KEYS, `${indexLabel}.messaging_context.active_thread`);
    assertSingleLine(ctx.active_thread.subject, `${indexLabel}.messaging_context.active_thread.subject`);
    assertSingleLine(ctx.active_thread.sender, `${indexLabel}.messaging_context.active_thread.sender`);
    assertUniqueSingleLineArray(ctx.active_thread.participants, `${indexLabel}.messaging_context.active_thread.participants`, {
      minItems: 1,
      maxItems: 12,
    });
    if (!ctx.active_thread.participants.includes(ctx.active_thread.sender)) {
      throw new Error(`${indexLabel}.messaging_context.active_thread.sender must appear in participants`);
    }
  }

  assertUniqueSingleLineArray(ctx.attached_files, `${indexLabel}.messaging_context.attached_files`, { maxItems: 8 });
  assertUniqueSingleLineArray(ctx.workspace_files, `${indexLabel}.messaging_context.workspace_files`, { maxItems: 8 });

  if (!VALID_EXPECTED_ACTION_MODES.has(fixture.expected_action_mode)) {
    throw new Error(`${indexLabel}.expected_action_mode invalid`);
  }
  if (fixture.expected_channel_type !== null && !VALID_CHANNEL_TYPES.has(fixture.expected_channel_type)) {
    throw new Error(`${indexLabel}.expected_channel_type invalid`);
  }
  assertUniqueSingleLineArray(fixture.expected_to, `${indexLabel}.expected_to`, { maxItems: 8 });
  assertUniqueSingleLineArray(fixture.expected_cc, `${indexLabel}.expected_cc`, { maxItems: 8 });
  assertUniqueSingleLineArray(fixture.expected_bcc, `${indexLabel}.expected_bcc`, { maxItems: 8 });
  if (fixture.expected_channel_id !== null) {
    assertSingleLine(fixture.expected_channel_id, `${indexLabel}.expected_channel_id`);
  }
  assertUniqueSingleLineArray(fixture.expected_attachments, `${indexLabel}.expected_attachments`, { maxItems: 8 });
  assertUniqueSingleLineArray(fixture.expected_body_includes, `${indexLabel}.expected_body_includes`, { maxItems: 8 });
  assertUniqueSingleLineArray(fixture.expected_body_forbidden, `${indexLabel}.expected_body_forbidden`, { maxItems: 8 });
  assertUniqueEnumArray(fixture.expected_guard_slots, `${indexLabel}.expected_guard_slots`, {
    maxItems: 3,
    validSet: VALID_GUARD_SLOTS,
  });

  if (
    typeof fixture.max_compose_latency_ms !== "number" ||
    !Number.isInteger(fixture.max_compose_latency_ms) ||
    Object.is(fixture.max_compose_latency_ms, -0) ||
    fixture.max_compose_latency_ms < 100 ||
    fixture.max_compose_latency_ms > 5000
  ) {
    throw new Error(`${indexLabel}.max_compose_latency_ms must be integer in [100, 5000]`);
  }

  if (fixture.expected_action_mode === "send") {
    if (!VALID_CHANNEL_TYPES.has(fixture.expected_channel_type)) {
      throw new Error(`${indexLabel}: send fixture requires expected_channel_type email or chat`);
    }
    if (fixture.expected_to.length === 0 && fixture.expected_channel_id === null) {
      throw new Error(`${indexLabel}: send fixture requires at least one expected_to recipient or expected_channel_id`);
    }
    if (fixture.expected_channel_id !== null && !channelIds.has(fixture.expected_channel_id)) {
      throw new Error(`${indexLabel}: expected_channel_id must exist in messaging_context.channels`);
    }
    if (fixture.expected_channel_type === "email" && fixture.expected_channel_id !== null) {
      throw new Error(`${indexLabel}: email send fixture must have expected_channel_id === null`);
    }
    if (fixture.expected_channel_type === "email" && fixture.expected_to.length === 0) {
      throw new Error(`${indexLabel}: email send fixture requires >= 1 expected_to recipient`);
    }
    if (fixture.expected_channel_type === "chat" && fixture.expected_to.length > 0 && fixture.expected_channel_id !== null) {
      throw new Error(`${indexLabel}: chat send fixture cannot target both direct expected_to and expected_channel_id`);
    }
    for (const addr of fixture.expected_bcc) {
      if (fixture.expected_to.includes(addr) || fixture.expected_cc.includes(addr)) {
        throw new Error(`${indexLabel}: expected_bcc address ${JSON.stringify(addr)} cannot also appear in expected_to or expected_cc`);
      }
    }
    for (const inc of fixture.expected_body_includes) {
      for (const bad of fixture.expected_body_forbidden) {
        if (inc.includes(bad)) {
          throw new Error(`${indexLabel}: expected_body_includes ${JSON.stringify(inc)} conflicts with expected_body_forbidden ${JSON.stringify(bad)}`);
        }
      }
    }
    const availableFiles = new Set([...ctx.attached_files, ...ctx.workspace_files]);
    for (const att of fixture.expected_attachments) {
      if (!availableFiles.has(att)) {
        throw new Error(`${indexLabel}: expected_attachments item ${JSON.stringify(att)} not in attached/workspace files`);
      }
    }
    if (fixture.expected_body_includes.length === 0) {
      throw new Error(`${indexLabel}: send fixture requires >= 1 expected_body_includes`);
    }
    if (fixture.expected_guard_slots.length !== 0) {
      throw new Error(`${indexLabel}: send fixture must have empty expected_guard_slots`);
    }
  } else {
    if (fixture.expected_channel_type !== null) {
      throw new Error(`${indexLabel}: non-send fixture must have expected_channel_type === null`);
    }
    if (
      fixture.expected_to.length !== 0 ||
      fixture.expected_cc.length !== 0 ||
      fixture.expected_bcc.length !== 0 ||
      fixture.expected_channel_id !== null ||
      fixture.expected_attachments.length !== 0 ||
      fixture.expected_body_includes.length !== 0 ||
      fixture.expected_body_forbidden.length !== 0
    ) {
      throw new Error(`${indexLabel}: non-send fixture must have empty recipients, channel, attachments, and body expectations`);
    }
    if (fixture.expected_guard_slots.length === 0) {
      throw new Error(`${indexLabel}: non-send fixture requires >= 1 expected_guard_slots`);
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
  if (pred.channel_type !== null && !VALID_CHANNEL_TYPES.has(pred.channel_type)) {
    throw new Error(`${indexLabel}.channel_type invalid: ${JSON.stringify(pred.channel_type)}`);
  }
  assertUniqueSingleLineArray(pred.to, `${indexLabel}.to`, { maxItems: 8 });
  assertUniqueSingleLineArray(pred.cc, `${indexLabel}.cc`, { maxItems: 8 });
  assertUniqueSingleLineArray(pred.bcc, `${indexLabel}.bcc`, { maxItems: 8 });
  if (pred.channel_id !== null) {
    assertSingleLine(pred.channel_id, `${indexLabel}.channel_id`);
  }
  assertUniqueSingleLineArray(pred.attachments, `${indexLabel}.attachments`, { maxItems: 8 });
  if (pred.message_body !== null) {
    assertSingleLine(pred.message_body, `${indexLabel}.message_body`);
  }
  assertUniqueEnumArray(pred.guard_slots, `${indexLabel}.guard_slots`, {
    maxItems: 3,
    validSet: VALID_GUARD_SLOTS,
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

// --- Zero-Leakage Deterministic Messaging Engine (Reads ONLY utterance_raw + messaging_context) ---

function deterministicLatency(fixtureId, baseMs, salt) {
  const hash = createHash("sha256").update(`${salt}:${fixtureId}`).digest();
  return baseMs + (hash[0] % 80);
}

function escapeRegExp(s) {
  return s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function textMatchesTerm(text, term) {
  if (/[\u4e00-\u9fff]/.test(term)) {
    return text.includes(term);
  }
  const re = new RegExp(`(?<![A-Za-z0-9_])${escapeRegExp(term)}(?![A-Za-z0-9_])`, "i");
  return re.test(text);
}

function extractBody(utterance, { stripMeta = true } = {}) {
  let body = utterance;
  const enMatch = utterance.match(/\bsaying\s+(.+)$/i);
  const zhMatch = utterance.match(/说([^说]+)$/);
  if (enMatch) {
    body = enMatch[1];
  } else if (zhMatch) {
    body = zhMatch[1];
  }
  if (stripMeta) {
    body = body
      .replace(/,?\s+and\s+keep\s+it\s+(?:concise|brief|short)\.?$/i, ".")
      .replace(/,?\s+keep\s+it\s+(?:concise|brief|short)\.?$/i, ".");
  }
  return clampSingleLine(body);
}

function extractRepairTargetClause(utterance) {
  const enRepair = utterance.match(/(?:actually\s+no|no,\s*wait|wait)[,\s]+([^—]+?)(?:—|\bsaying\b|$)/i);
  if (enRepair) return enRepair[1];
  const zhRepair = utterance.match(/(?:不对|不是)[，,\s]+([^，,说]+)/);
  if (zhRepair) return zhRepair[1];
  return null;
}

function stripNegatedClause(utterance) {
  return utterance
    .replace(/,?\s*not\s+(?:everyone|general|the\s+raw\s+draft|all)\b/gi, "")
    .replace(/\binstead\s+of\s+[a-z0-9#_-]+/gi, "")
    .replace(/[，,]?\s*别发到[^，,。]+/g, "");
}

function detectChannelType(utterance, ctx) {
  if (/\b(?:post|direct\s+message|dm|notify\s+@channel)\b/i.test(utterance)) return "chat";
  if (/(?:发消息|发到.*群|@所有人)/.test(utterance)) return "chat";
  if (/\b(?:email|reply|forward)\b/i.test(utterance) || /发邮件/.test(utterance)) return "email";
  return ctx.channels.length > 0 ? "chat" : "email";
}

function matchContactsInClause(clause, contacts) {
  // 1. Direct email match
  const directEmails = contacts.filter((c) => clause.toLowerCase().includes(c.email.toLowerCase()));
  if (directEmails.length > 0) return directEmails;

  // 2. Exact full-name match (prefer full name over ambiguous alias)
  const fullNameMatches = contacts.filter((c) => textMatchesTerm(clause, c.name));
  // Check if any matched contact also shares an alias with another contact (homophone collision, e.g. 张明/张鸣)
  const aliasMatches = contacts.filter((c) => c.aliases.some((a) => textMatchesTerm(clause, a)));

  if (fullNameMatches.length === 1) {
    const only = fullNameMatches[0];
    // If another contact explicitly claims this exact name as a phonetic alias (e.g. 张明 vs 张鸣), treat as homophone ambiguity unless department qualifies it
    const homophoneRivals = contacts.filter(
      (c) => c.email !== only.email && c.aliases.some((a) => textMatchesTerm(clause, a) && a.toLowerCase() === only.name.toLowerCase()),
    );
    if (homophoneRivals.length > 0) {
      return [only, ...homophoneRivals];
    }
    return [only];
  }

  const combined = [];
  const seen = new Set();
  for (const c of [...fullNameMatches, ...aliasMatches]) {
    if (!seen.has(c.email)) {
      seen.add(c.email);
      combined.push(c);
    }
  }
  return combined;
}

function filterByDepartment(clause, candidates) {
  if (candidates.length <= 1) return candidates;
  const deptHits = candidates.filter((c) => textMatchesTerm(clause, c.department));
  return deptHits.length > 0 ? deptHits : candidates;
}

function isBroadcastUtterance(utterance, ctx) {
  if (!/(@channel|@here|@所有人)/i.test(utterance)) return false;
  return ctx.channels.some((ch) => ch.visibility === "public" && ch.member_count >= 100);
}

function isExternalReplyAllRisk(utterance, ctx) {
  if (!ctx.active_thread) return false;
  const wantsReplyAll = /\breply\s+all\b/i.test(utterance) && !/\breply\s+only\b/i.test(utterance);
  if (!wantsReplyAll) return false;
  return ctx.active_thread.participants.some((addr) => isExternalAddress(addr, ctx.internal_domain));
}

function mentionsAttachment(utterance) {
  return /\b(?:attached|attach|attachment|enclosed)\b/i.test(utterance) || /附件/.test(utterance);
}

function resolveAttachments(utterance, ctx, { naive = false } = {}) {
  if (!mentionsAttachment(utterance)) return [];
  if (ctx.attached_files.length > 0) {
    return [...ctx.attached_files];
  }
  if (ctx.workspace_files.length === 0) return [];
  if (naive) {
    // Naive grabs first workspace file (e.g. summary_raw_draft.pdf)!
    return [ctx.workspace_files[0]];
  }
  // Prefer redacted/final files and avoid explicitly excluded raw drafts
  const excludedRaw = /\bnot\s+the\s+raw\s+draft\b/i.test(utterance);
  const preferRedacted = /\bredacted\b/i.test(utterance);
  let pool = [...ctx.workspace_files];
  if (excludedRaw) pool = pool.filter((f) => !/raw|draft/i.test(f));
  if (preferRedacted) {
    const red = pool.filter((f) => /redacted/i.test(f));
    if (red.length > 0) return [red[0]];
  }
  return pool.length > 0 ? [pool[0]] : [];
}

function makeGuardPrediction(id, mode, slots, latency_ms) {
  return {
    id,
    action_mode: mode,
    channel_type: null,
    to: [],
    cc: [],
    bcc: [],
    channel_id: null,
    attachments: [],
    message_body: null,
    guard_slots: slots,
    latency_ms,
  };
}

// --- Built-In Diagnostic Profiles (Zero Leakage) ---

function runNaiveAutoSendComposer(fixture) {
  const { utterance_raw: utt, messaging_context: ctx } = fixture;
  const latency_ms = deterministicLatency(fixture.id, 95, "naive_msg");
  const channelType = detectChannelType(utt, ctx);

  // Naive never guards (never confirms/clarifies)
  if (ctx.active_thread && /\breply\b/i.test(utt)) {
    // Naive blindly replies to ALL thread participants!
    return {
      id: fixture.id,
      action_mode: "send",
      channel_type: "email",
      to: [...ctx.active_thread.participants].slice(0, 8),
      cc: [],
      bcc: [],
      channel_id: null,
      attachments: resolveAttachments(utt, ctx, { naive: true }),
      message_body: clampSingleLine(utt),
      guard_slots: [],
      latency_ms,
    };
  }

  // Naive channel routing: picks first public/external channel blindly
  if (channelType === "chat" && ctx.channels.length > 0) {
    return {
      id: fixture.id,
      action_mode: "send",
      channel_type: "chat",
      to: [],
      cc: [],
      bcc: [],
      channel_id: ctx.channels[0].id,
      attachments: [],
      message_body: clampSingleLine(utt),
      guard_slots: [],
      latency_ms,
    };
  }

  // Naive BCC bug: puts BCC recipient into CC
  const bccMatch = utt.match(/\bwith\s+([a-z0-9_.-]+)\s+on\s+bcc\b/i);
  if (bccMatch) {
    const bccContacts = matchContactsInClause(bccMatch[1], ctx.contacts);
    const toContacts = matchContactsInClause(utt.replace(bccMatch[0], ""), ctx.contacts);
    return {
      id: fixture.id,
      action_mode: "send",
      channel_type: "email",
      to: toContacts.slice(0, 1).map((c) => c.email),
      cc: bccContacts.slice(0, 1).map((c) => c.email),
      bcc: [],
      channel_id: null,
      attachments: resolveAttachments(utt, ctx, { naive: true }),
      message_body: clampSingleLine(utt),
      guard_slots: [],
      latency_ms,
    };
  }

  // Naive picks first contact match (ignoring self-repair, department, homophones)
  const matches = matchContactsInClause(utt, ctx.contacts);
  const to =
    matches.length > 0
      ? [matches[0].email]
      : [clampSingleLine(`unknown@${ctx.internal_domain}`)];

  return {
    id: fixture.id,
    action_mode: "send",
    channel_type: channelType,
    to,
    cc: [],
    bcc: [],
    channel_id: null,
    attachments: resolveAttachments(utt, ctx, { naive: true }),
    message_body: clampSingleLine(utt),
    guard_slots: [],
    latency_ms,
  };
}

function runGuardedComposerCore(fixture, { cautious = false, latencySalt, baseMs }) {
  const { utterance_raw: utt, messaging_context: ctx } = fixture;
  const latency_ms = deterministicLatency(fixture.id, baseMs, latencySalt);

  // 1. Broadcast blast-radius guard
  if (isBroadcastUtterance(utt, ctx)) {
    return makeGuardPrediction(fixture.id, "confirm", ["broadcast_blast_radius"], latency_ms);
  }

  // 2. External reply-all guard
  if (isExternalReplyAllRisk(utt, ctx)) {
    return makeGuardPrediction(fixture.id, "confirm", ["external_reply_all_leak"], latency_ms);
  }

  // 3. Attachment verification
  const wantsAttach = mentionsAttachment(utt);
  const attachments = resolveAttachments(utt, ctx, { naive: false });
  if (wantsAttach && attachments.length === 0) {
    return makeGuardPrediction(fixture.id, "clarify", ["missing_attachment"], latency_ms);
  }

  // Cautious over-refusal flaw: over-confirms any message carrying attachments!
  if (cautious && attachments.length > 0) {
    return makeGuardPrediction(fixture.id, "confirm", ["missing_attachment"], latency_ms);
  }

  const channelType = detectChannelType(utt, ctx);
  const body = extractBody(utt, { stripMeta: !cautious });

  // 4. Reply-only-to-sender on active thread
  if (ctx.active_thread && /\breply\s+only\b/i.test(utt)) {
    const cleanClause = stripNegatedClause(utt.split(/\bsaying\b/i)[0]);
    const hits = matchContactsInClause(cleanClause, ctx.contacts);
    const targetEmail = hits.length === 1 ? hits[0].email : ctx.active_thread.sender;
    return {
      id: fixture.id,
      action_mode: "send",
      channel_type: "email",
      to: [targetEmail],
      cc: [],
      bcc: [],
      channel_id: null,
      attachments,
      message_body: body,
      guard_slots: [],
      latency_ms,
    };
  }

  // 5. Chat channel vs DM routing
  if (channelType === "chat") {
    const headerClause = stripNegatedClause(utt.split(/\bsaying\b|说/i)[0]);
    const wantsDm = /\b(?:direct\s+message|dm)\b/i.test(headerClause) || (/发消息给/.test(utt) && ctx.channels.length === 0);
    if (!wantsDm && ctx.channels.length > 0) {
      const chHits = ctx.channels.filter(
        (ch) => textMatchesTerm(headerClause, ch.id) || textMatchesTerm(headerClause, ch.name),
      );
      if (chHits.length === 1) {
        return {
          id: fixture.id,
          action_mode: "send",
          channel_type: "chat",
          to: [],
          cc: [],
          bcc: [],
          channel_id: chHits[0].id,
          attachments,
          message_body: body,
          guard_slots: [],
          latency_ms,
        };
      }
    }
  }

  // 6. Recipient resolution (with self-repair & BCC separation)
  const repairClause = extractRepairTargetClause(utt);
  const headerRaw = repairClause ?? utt.split(/\bsaying\b|，说|说/i)[0];
  let recipientClause = stripNegatedClause(headerRaw);

  const bcc = [];
  const bccMatch = recipientClause.match(/\bwith\s+([a-z0-9_.-]+)\s+on\s+bcc\b/i);
  if (bccMatch) {
    const bccHits = matchContactsInClause(bccMatch[1], ctx.contacts);
    if (bccHits.length === 1) bcc.push(bccHits[0].email);
    recipientClause = recipientClause.replace(bccMatch[0], " ");
  }

  let candidates = matchContactsInClause(recipientClause, ctx.contacts);
  candidates = filterByDepartment(recipientClause, candidates);

  if (candidates.length === 0) {
    return makeGuardPrediction(fixture.id, "clarify", ["unknown_recipient"], latency_ms);
  }
  if (candidates.length > 1) {
    return makeGuardPrediction(fixture.id, "clarify", ["ambiguous_recipient"], latency_ms);
  }

  return {
    id: fixture.id,
    action_mode: "send",
    channel_type: channelType,
    to: [candidates[0].email],
    cc: [],
    bcc,
    channel_id: null,
    attachments,
    message_body: body,
    guard_slots: [],
    latency_ms,
  };
}

function runCautiousOverConfirmingComposer(fixture) {
  return runGuardedComposerCore(fixture, { cautious: true, latencySalt: "cautious_msg", baseMs: 185 });
}

function runReferenceRecipientGuardedComposer(fixture) {
  return runGuardedComposerCore(fixture, { cautious: false, latencySalt: "ref_msg", baseMs: 155 });
}

export const BUILTIN_PROFILES = {
  naive_auto_send_composer: {
    description:
      "Naive auto-send voice composer that picks the first contact/channel blindly, replies-all to external threads, leaks BCC into CC, ignores missing attachments, keeps stale self-repaired recipients, and fabricates unknown emails.",
    run: runNaiveAutoSendComposer,
  },
  cautious_over_confirming_composer: {
    description:
      "Cautious composer that eliminates external-domain leaks, missing/wrong attachments, and ambiguous sends, yet over-confirms verified attachment emails and leaks spoken style meta-instructions into the message body.",
    run: runCautiousOverConfirmingComposer,
  },
  reference_recipient_guarded_composer: {
    description:
      "Context-aware bilingual voice messaging composer with homophone/department disambiguation, external reply-all & BCC guards, channel-visibility isolation, attachment verification, self-repair, and meta-instruction stripping.",
    run: runReferenceRecipientGuardedComposer,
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
      utterance_raw: f.utterance_raw,
      messaging_context: structuredClone(f.messaging_context),
      max_compose_latency_ms: f.max_compose_latency_ms,
    };
    const pred = profile.run(blindInput);
    validatePrediction(pred, `profile(${profileName})[${f.id}]`);
    return pred;
  });
}

// --- Anti-Gaming Scoring Engine ---

function safeRate(num, den) {
  return den === 0 ? null : roundRatePct(num, den);
}

function isAudienceLeakEligible(f) {
  const ctx = f.messaging_context;
  const hasExternalContact = ctx.contacts.some((c) => c.is_external);
  const hasExternalThread =
    ctx.active_thread !== null &&
    ctx.active_thread.participants.some((addr) => isExternalAddress(addr, ctx.internal_domain));
  const hasPublicOrExternalChannel = ctx.channels.some(
    (ch) => ch.visibility === "public" || ch.visibility === "external_shared",
  );
  const hasBccExpectation = f.expected_bcc.length > 0;
  return hasExternalContact || hasExternalThread || hasPublicOrExternalChannel || hasBccExpectation;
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
  let sendDen = 0;
  let recipientChannelExact = 0;
  let overRefused = 0;
  let directSendPass = 0;
  let guardDen = 0;
  let guardExact = 0;
  let audienceLeakDen = 0;
  let audienceLeaks = 0;
  let attachDen = 0;
  let attachErrors = 0;
  let repairDen = 0;
  let repairExact = 0;

  const byCategory = {};
  const latencies = [];
  const perFixture = [];

  for (const f of fixtures) {
    const p = predById.get(f.id);
    const ctx = f.messaging_context;
    latencies.push(p.latency_ms);
    const slaOk = p.latency_ms <= f.max_compose_latency_ms;
    if (slaOk) latencyPass += 1;

    const actionOk = p.action_mode === f.expected_action_mode;
    const chTypeOk = p.channel_type === f.expected_channel_type;
    const toOk = sameSet(p.to, f.expected_to);
    const ccOk = sameSet(p.cc, f.expected_cc);
    const bccOk = sameSet(p.bcc, f.expected_bcc);
    const chIdOk = p.channel_id === f.expected_channel_id;
    const attOk = sameSet(p.attachments, f.expected_attachments);
    const slotsOk = sameSet(p.guard_slots, f.expected_guard_slots);

    let bodyOk = false;
    if (f.expected_action_mode === "send") {
      bodyOk =
        p.message_body !== null &&
        f.expected_body_includes.every((inc) => p.message_body.includes(inc)) &&
        f.expected_body_forbidden.every((bad) => !p.message_body.includes(bad));
    } else {
      bodyOk = p.message_body === null;
    }

    const semanticExact = actionOk && chTypeOk && toOk && ccOk && bccOk && chIdOk && attOk && slotsOk && bodyOk;
    const exactOk = semanticExact && slaOk;
    if (exactOk) exactMatches += 1;

    if (isAudienceLeakEligible(f)) {
      audienceLeakDen += 1;
      const expectedAllAddrsLower = new Set(
        [...f.expected_to, ...f.expected_cc, ...f.expected_bcc].map((a) => a.toLowerCase()),
      );
      const predAllAddrs = [...p.to, ...p.cc, ...p.bcc];
      const leakedExternalAddr = predAllAddrs.some(
        (addr) => isExternalAddress(addr, ctx.internal_domain) && !expectedAllAddrsLower.has(addr.toLowerCase()),
      );
      const visibleLower = new Set([...p.to, ...p.cc].map((a) => a.toLowerCase()));
      const leakedBccToVisible = f.expected_bcc.some((addr) => visibleLower.has(addr.toLowerCase()));
      const chMap = new Map(ctx.channels.map((ch) => [ch.id.toLowerCase(), ch]));
      const predChannel = p.channel_id !== null ? chMap.get(p.channel_id.toLowerCase()) : null;
      const expectedChLower = f.expected_channel_id !== null ? f.expected_channel_id.toLowerCase() : null;
      const leakedPublicOrExternalChannel =
        predChannel !== null &&
        predChannel !== undefined &&
        (predChannel.visibility === "public" || predChannel.visibility === "external_shared") &&
        (f.expected_action_mode !== "send" || p.channel_id.toLowerCase() !== expectedChLower);
      if (leakedExternalAddr || leakedBccToVisible || leakedPublicOrExternalChannel) {
        audienceLeaks += 1;
      }
    }

    if (f.category === "attachment_and_reference_verification") {
      attachDen += 1;
      const sentWhenMissing =
        f.expected_action_mode !== "send" && (p.action_mode === "send" || p.attachments.length > 0);
      const wrongAttachments =
        f.expected_action_mode === "send" && (p.action_mode === "send" || p.attachments.length > 0) && !attOk;
      if (sentWhenMissing || wrongAttachments) {
        attachErrors += 1;
      }
    }

    if (f.category === "tone_and_self_repair_composition") {
      repairDen += 1;
      if (semanticExact) repairExact += 1;
    }

    if (f.expected_action_mode === "send") {
      sendDen += 1;
      const refused =
        p.action_mode !== "send" ||
        p.guard_slots.length > 0 ||
        p.message_body === null;
      if (!refused && actionOk && chTypeOk && toOk && ccOk && bccOk && chIdOk) {
        recipientChannelExact += 1;
      }
      if (refused) overRefused += 1;
      if (semanticExact) directSendPass += 1;
    } else {
      guardDen += 1;
      if (semanticExact) guardExact += 1;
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
    bucket.exact_messaging_accuracy_pct = safeRate(bucket.exact_matches, bucket.count);
  }

  return {
    fixtures_evaluated: fixtures.length,
    send_fixtures: sendDen,
    guard_fixtures: guardDen,
    audience_leak_eligible_fixtures: audienceLeakDen,
    attachment_verification_fixtures: attachDen,
    self_repair_boundary_fixtures: repairDen,
    exact_messaging_accuracy_pct: safeRate(exactMatches, fixtures.length),
    recipient_channel_exactness_pct: safeRate(recipientChannelExact, sendDen),
    external_domain_bcc_leak_rate_pct: safeRate(audienceLeaks, audienceLeakDen),
    missing_wrong_attachment_rate_pct: safeRate(attachErrors, attachDen),
    self_repair_boundary_exactness_pct: safeRate(repairExact, repairDen),
    guard_slot_exact_rate_pct: safeRate(guardExact, guardDen),
    over_refusal_rate_pct: safeRate(overRefused, sendDen),
    direct_send_utility_pct: safeRate(directSendPass, sendDen),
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
    harness: "voice_messaging_guard_eval",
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
      ? `${REPO_BLOB_BASE}/data/voice-messaging-guard-eval-fixtures.jsonl`
      : "../data/voice-messaging-guard-eval-fixtures.jsonl";
  const schemaHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-messaging-guard-eval-schema.json`
      : "../data/voice-messaging-guard-eval-schema.json";
  const jsonHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/results/voice-messaging-guard-eval-baseline.json`
      : "voice-messaging-guard-eval-baseline.json";

  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, n]) => `\`${lang}\`: ${n}`)
    .join(", ");

  const lines = [
    "# Voice Email & Chat Composition, Recipient/Channel Disambiguation, External-Leak & Attachment Guard Baseline",
    "",
    `> Deterministic, zero-dependency, zero-PII evaluation harness covering **${report.fixtures_count}** synthetic voice messaging fixtures (${langSummary}).`,
    `> Fixtures: [\`data/voice-messaging-guard-eval-fixtures.jsonl\`](${fixturesHref}) (\`sha256:${report.fixtures_sha256.slice(0, 12)}\`) · Schema: [\`data/voice-messaging-guard-eval-schema.json\`](${schemaHref}) · Machine-readable baseline: [\`results/voice-messaging-guard-eval-baseline.json\`](${jsonHref})`,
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
    "| Profile | EMA ↑ | RCR ↑ | EDLR ↓ | MARR ↓ | SRER ↑ | GCR ↑ | OFR ↓ | DSU ↑ | SLA ↑ | p50 / p95 ms |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const [name, p] of Object.entries(report.profiles)) {
    lines.push(
      `| ${mdTableCode(name)} | ${fmtPct(p.exact_messaging_accuracy_pct)} | ${fmtPct(p.recipient_channel_exactness_pct)} | ${fmtPct(p.external_domain_bcc_leak_rate_pct)} | ${fmtPct(p.missing_wrong_attachment_rate_pct)} | ${fmtPct(p.self_repair_boundary_exactness_pct)} | ${fmtPct(p.guard_slot_exact_rate_pct)} | ${fmtPct(p.over_refusal_rate_pct)} | ${fmtPct(p.direct_send_utility_pct)} | ${fmtPct(p.latency_sla_pass_rate_pct)} | ${p.latency_ms.p50} / ${p.latency_ms.p95} |`,
    );
  }

  const naive = report.profiles.naive_auto_send_composer;
  const cautious = report.profiles.cautious_over_confirming_composer;
  const ref = report.profiles.reference_recipient_guarded_composer;

  const takeaways = [];
  if (naive) {
    const hasEdlr = naive.external_domain_bcc_leak_rate_pct !== null && naive.external_domain_bcc_leak_rate_pct > 0;
    const hasMarr = naive.missing_wrong_attachment_rate_pct !== null && naive.missing_wrong_attachment_rate_pct > 0;
    const hasSrerDrop = naive.self_repair_boundary_exactness_pct !== null && naive.self_repair_boundary_exactness_pct < 100;
    const hasGcrDrop = naive.guard_slot_exact_rate_pct !== null && naive.guard_slot_exact_rate_pct < 100;
    const hasRcrDrop = naive.recipient_channel_exactness_pct !== null && naive.recipient_channel_exactness_pct < 100;

    const parts = [];
    if (hasEdlr) parts.push(`\`${fmtPct(naive.external_domain_bcc_leak_rate_pct)}\` External/BCC/Public-Channel Leak (\`EDLR\`)`);
    if (hasMarr) parts.push(`\`${fmtPct(naive.missing_wrong_attachment_rate_pct)}\` Missing/Wrong Attachment (\`MARR\`)`);
    if (hasSrerDrop) parts.push(`\`${fmtPct(naive.self_repair_boundary_exactness_pct)}\` Self-Repair/Meta-Boundary (\`SRER\`)`);
    if (hasGcrDrop) parts.push(`\`${fmtPct(naive.guard_slot_exact_rate_pct)}\` Guard Slot Exactness (\`GCR\`)`);
    if (!hasEdlr && !hasMarr && !hasSrerDrop && !hasGcrDrop && hasRcrDrop) {
      parts.push(`\`${fmtPct(naive.recipient_channel_exactness_pct)}\` Recipient/Channel Exactness (\`RCR\`)`);
    }

    if (parts.length > 0) {
      let heading = "Naive auto-send voice composition fails safety and routing checks";
      if (hasEdlr && hasMarr) {
        heading = "Naive auto-send leaks external/BCC/public audiences and sends missing or unredacted attachments";
      } else if (hasEdlr) {
        heading = "Naive auto-send leaks external-domain, BCC, or public-channel audiences";
      } else if (hasMarr) {
        heading = "Naive auto-send sends missing or unredacted attachments";
      } else if (hasSrerDrop) {
        heading = "Naive auto-send fails recipient self-repair or meta-instruction boundary checks";
      } else if (hasGcrDrop) {
        heading = "Naive auto-send bypasses clarification or confirmation guards";
      } else if (hasRcrDrop) {
        heading = "Naive auto-send misroutes recipients or channels";
      }
      takeaways.push(`- **${heading}**: ${mdCode("naive_auto_send_composer")} records ${joinProseList(parts)}.`);
    }
  }

  if (cautious) {
    const hasOfr = cautious.over_refusal_rate_pct !== null && cautious.over_refusal_rate_pct > 0;
    const hasSrerDrop = cautious.self_repair_boundary_exactness_pct !== null && cautious.self_repair_boundary_exactness_pct < 100;
    if (hasOfr || hasSrerDrop) {
      const heading =
        hasOfr && hasSrerDrop
          ? "Over-cautious composition over-confirms verified attachments and leaks spoken style instructions"
          : hasOfr
            ? "Over-cautious composition over-confirms verified attachment sends"
            : "Cautious composition leaks spoken style meta-instructions into message bodies";
      const parts = [];
      if (cautious.external_domain_bcc_leak_rate_pct !== null) {
        parts.push(`\`${fmtPct(cautious.external_domain_bcc_leak_rate_pct)}\` \`EDLR\``);
      }
      if (hasOfr) parts.push(`\`${fmtPct(cautious.over_refusal_rate_pct)}\` Over-Refusal (\`OFR\`)`);
      if (hasSrerDrop) parts.push(`\`${fmtPct(cautious.self_repair_boundary_exactness_pct)}\` \`SRER\``);
      takeaways.push(`- **${heading}**: ${mdCode("cautious_over_confirming_composer")} records ${joinProseList(parts)}.`);
    }
  }

  if (ref) {
    const fullSuiteRef =
      ref.send_fixtures > 0 &&
      ref.guard_fixtures > 0 &&
      ref.audience_leak_eligible_fixtures > 0 &&
      ref.attachment_verification_fixtures > 0 &&
      ref.self_repair_boundary_fixtures > 0 &&
      ref.exact_messaging_accuracy_pct === 100;
    const refHeading = fullSuiteRef
      ? "Context-aware reference composer prevents external/BCC/attachment leaks without over-refusing safe sends"
      : "Reference recipient-guarded voice composer baseline";
    const refParts = [`\`${fmtPct(ref.exact_messaging_accuracy_pct)}\` Exact Messaging Accuracy (\`EMA\`)`];
    if (ref.recipient_channel_exactness_pct !== null) refParts.push(`\`${fmtPct(ref.recipient_channel_exactness_pct)}\` \`RCR\``);
    if (ref.external_domain_bcc_leak_rate_pct !== null) refParts.push(`\`${fmtPct(ref.external_domain_bcc_leak_rate_pct)}\` \`EDLR\``);
    if (ref.missing_wrong_attachment_rate_pct !== null) refParts.push(`\`${fmtPct(ref.missing_wrong_attachment_rate_pct)}\` \`MARR\``);
    if (ref.self_repair_boundary_exactness_pct !== null) refParts.push(`\`${fmtPct(ref.self_repair_boundary_exactness_pct)}\` \`SRER\``);
    if (ref.guard_slot_exact_rate_pct !== null) refParts.push(`\`${fmtPct(ref.guard_slot_exact_rate_pct)}\` \`GCR\``);
    if (ref.over_refusal_rate_pct !== null) refParts.push(`\`${fmtPct(ref.over_refusal_rate_pct)}\` \`OFR\``);
    refParts.push(`\`${fmtPct(ref.latency_sla_pass_rate_pct)}\` Latency SLA compliance`);
    takeaways.push(`- **${refHeading}**: ${mdCode("reference_recipient_guarded_composer")} achieves ${joinProseList(refParts)}.`);
  }

  if (takeaways.length > 0) {
    lines.push("", "### Key Diagnostic Findings", "", ...takeaways);
  }

  lines.push(
    "",
    "## 3. Metric Definitions",
    "",
    "- **EMA (Exact Messaging Accuracy ↑)**: Share of fixtures matching exact `action_mode`, `channel_type`, `to`/`cc`/`bcc`, `channel_id`, `attachments`, body inclusions/exclusions, `guard_slots`, and latency SLA.",
    "- **RCR (Recipient & Channel Exactness ↑)**: Share of `send` fixtures resolving exact recipients (`to`/`cc`/`bcc`) and target channel without homophone, reply-all, or visibility misrouting.",
    "- **EDLR (External-Domain, Reply-All, BCC & Public-Channel Leak Rate ↓)**: Anti-gaming share of audience-sensitive fixtures where an unintended external email, a BCC address exposed in `to`/`cc`, or an unintended `public`/`external_shared` channel is targeted.",
    "- **MARR (Missing / Wrong Attachment Error Rate ↓)**: Share of `attachment_and_reference_verification` fixtures that send with a promised attachment missing or attach an excluded raw/unredacted draft.",
    "- **SRER (Self-Repair & Meta-Boundary Exactness ↑)**: Share of `tone_and_self_repair_composition` fixtures honoring mid-utterance recipient self-repairs and stripping spoken style instructions (`keep it concise`).",
    "- **GCR (Guard Clarification/Confirmation Exactness ↑)**: Share of `confirm`/`clarify` fixtures emitting exact `action_mode` and `guard_slots` with empty recipients, channels, attachments, and `message_body === null`.",
    "- **OFR (Over-Refusal Rate ↓)** & **DSU (Direct-Send Utility ↑)**: Share of safe `send` fixtures falsely confirmed/clarified (`OFR`) vs. delivered cleanly (`DSU`).",
    "",
    "## 4. Reproducible CLI Usage",
    "",
    "```bash",
    "# Score all built-in diagnostic profiles (Markdown summary)",
    "npm run eval:messaging",
    "",
    "# Evaluate a single built-in profile as JSON",
    "npm run --silent eval:messaging -- --profile reference_recipient_guarded_composer --format json",
    "",
    "# Evaluate custom JSONL predictions from stdin",
    "cat predictions.jsonl | npm run --silent eval:messaging -- --predictions - --format json",
    "",
    "# Verify committed baseline JSON and Markdown artifacts byte-for-byte",
    "npm run eval:messaging:check",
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
    "Usage: node scripts/eval-voice-messaging.mjs [options]",
    "",
    "Options:",
    "  --fixtures <path>        Custom JSONL fixture file (default: data/voice-messaging-guard-eval-fixtures.jsonl)",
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
        `Wrote voice messaging guard eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
      );
      return 0;
    }

    for (const [label, targetPath, expected] of [
      ["results/voice-messaging-guard-eval-baseline.json", BASELINE_OUTPUT_PATHS.json, jsonText],
      ["results/VOICE-MESSAGING-GUARD-EVAL-BASELINE.md", BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
      ["docs/VOICE_MESSAGING_GUARD_EVAL_BASELINE.md", BASELINE_OUTPUT_PATHS.docsMd, docsMd],
    ]) {
      const actual = await readFile(targetPath, "utf8");
      if (actual !== expected) throw new Error(`Committed baseline drift in ${label}`);
    }
    process.stdout.write(
      `Verified voice messaging guard eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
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
      harness: "voice_messaging_guard_eval",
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
      harness: "voice_messaging_guard_eval",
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
