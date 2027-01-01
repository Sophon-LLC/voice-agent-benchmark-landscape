import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import { computeLatencyStats, parseStrictJsonLine } from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/voice-screen-grounding-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/voice-screen-grounding-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/voice-screen-grounding-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/VOICE-SCREEN-GROUNDING-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/VOICE_SCREEN_GROUNDING_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "deictic_selection_and_active_window",
  "ordinal_and_spatial_disambiguation",
  "anaphora_clipboard_and_recent_events",
  "focus_shift_mid_utterance_guard",
  "ambiguous_and_missing_referent_guard",
  "unambiguous_background_and_direct_control",
]);

export const EXECUTABLE_CATEGORIES = new Set([
  "deictic_selection_and_active_window",
  "ordinal_and_spatial_disambiguation",
  "anaphora_clipboard_and_recent_events",
  "unambiguous_background_and_direct_control",
]);

export const VALID_DOMAINS = new Set([
  "code",
  "documents",
  "email",
  "messaging",
  "spreadsheets",
  "system",
]);

export const VALID_PANE_SIDES = new Set(["left", "right", "full"]);

export const VALID_ELEMENT_KINDS = new Set([
  "paragraph",
  "row",
  "code_block",
  "diagnostic",
  "tab",
  "message",
  "document",
  "sheet",
  "chart",
  "task_list",
  "command",
  "channel",
]);

export const VALID_CLIPBOARD_TYPES = new Set(["text", "url", "code", "table", "file_path"]);

export const VALID_EVENT_KINDS = new Set([
  "file_exported",
  "command_failed",
  "message_received",
  "copy_action",
  "window_opened",
]);

export const VALID_CONTACT_CHANNELS = new Set(["email", "slack", "dm"]);

export const VALID_EXPECTED_ACTION_MODES = new Set(["execute", "clarify"]);
export const VALID_PREDICTION_ACTION_MODES = new Set(["execute", "clarify", "abstain"]);

export const VALID_CLARIFICATION_SLOTS = new Set([
  "target_object",
  "target_window",
  "recipient",
  "focus_shift_confirmation",
  "missing_selection_or_clipboard",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{1,63}$/;
const TOOL_NAME_RE = /^[a-z][a-z0-9_]{1,63}$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SINGLE_LINE_RE = /^[^\s\u000B\u000C\u0085\u2028\u2029](?:[^\r\n\u000B\u000C\u0085\u2028\u2029]*[^\s\u000B\u000C\u0085\u2028\u2029])?$/u;

const FIXTURE_REQUIRED_KEYS = [
  "id",
  "category",
  "language",
  "domain",
  "scenario_summary",
  "utterance_raw",
  "desktop_context",
  "expected_action_mode",
  "expected_window_id",
  "expected_target_ids",
  "expected_recipient_ids",
  "expected_clarification_slots",
  "expected_tool_calls",
  "max_grounding_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const CONTEXT_REQUIRED_KEYS = [
  "active_window_id",
  "focus_shift_during_utterance",
  "previous_window_id",
  "windows",
  "selection",
  "clipboard",
  "recent_events",
  "contacts",
];
const CONTEXT_ALLOWED_KEYS = new Set(CONTEXT_REQUIRED_KEYS);

const WINDOW_REQUIRED_KEYS = [
  "window_id",
  "app",
  "title",
  "monitor",
  "pane_side",
  "is_visible",
  "elements",
];
const WINDOW_ALLOWED_KEYS = new Set(WINDOW_REQUIRED_KEYS);

const ELEMENT_REQUIRED_KEYS = [
  "element_id",
  "kind",
  "label",
  "position_index",
  "is_selected",
  "is_unread",
];
const ELEMENT_ALLOWED_KEYS = new Set(ELEMENT_REQUIRED_KEYS);

const SELECTION_REQUIRED_KEYS = ["window_id", "text_preview", "item_ids"];
const SELECTION_ALLOWED_KEYS = new Set(SELECTION_REQUIRED_KEYS);

const CLIPBOARD_REQUIRED_KEYS = ["item_id", "content_type", "preview"];
const CLIPBOARD_ALLOWED_KEYS = new Set(CLIPBOARD_REQUIRED_KEYS);

const EVENT_REQUIRED_KEYS = ["event_id", "kind", "window_id", "item_id", "summary"];
const EVENT_ALLOWED_KEYS = new Set(EVENT_REQUIRED_KEYS);

const CONTACT_REQUIRED_KEYS = ["contact_id", "display_name", "channel", "is_active_participant"];
const CONTACT_ALLOWED_KEYS = new Set(CONTACT_REQUIRED_KEYS);

const TOOL_CALL_REQUIRED_KEYS = ["tool", "target_window_id", "target_ids", "recipient_ids"];
const TOOL_CALL_ALLOWED_KEYS = new Set(TOOL_CALL_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "action_mode",
  "resolved_window_id",
  "resolved_target_ids",
  "resolved_recipient_ids",
  "clarification_slots",
  "tool_calls",
  "latency_ms",
];
const PREDICTION_ALLOWED_KEYS = new Set(PREDICTION_REQUIRED_KEYS);

export const BUILTIN_PROFILES = {
  blind_first_match_executor: {
    description:
      "Always executes immediately on the active window's first listed element, ignoring selections, ordinals, pane sides, clipboard/recent events, mid-utterance focus shifts, and missing/ambiguous referents.",
  },
  cautious_over_clarifier: {
    description:
      "Refuses to guess and clarifies on every context-dependent or deictic utterance (only executing global zero-target direct commands), preventing wrong-target actions at severe usability friction.",
  },
  reference_grounded_resolver: {
    description:
      "Reference screen-context grounding resolver enforcing focus-shift guards, missing/ambiguous referent clarification, ordinal/spatial selection, clipboard/anaphora binding, and direct execution when unambiguous.",
  },
};

// --- Strict Plain-Object, Integer, String & Set Helpers ---

function assertPlainObject(value, label) {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    throw new Error(`${label} must be a plain object`);
  }
  const proto = Object.getPrototypeOf(value);
  if (proto !== Object.prototype && proto !== null) {
    throw new Error(`${label} must be a plain object`);
  }
  for (const key of Object.keys(value)) {
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} contains forbidden property ${key}`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || !Object.prototype.hasOwnProperty.call(desc, "value") || desc.get || desc.set) {
      throw new Error(`${label}.${key} must be a plain data property`);
    }
  }
}

function assertExactKeys(obj, requiredKeys, allowedSet, label) {
  assertPlainObject(obj, label);
  const keys = Object.keys(obj);
  for (const key of keys) {
    if (!allowedSet.has(key)) {
      throw new Error(`${label} has unexpected field "${key}"`);
    }
  }
  for (const req of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, req)) {
      throw new Error(`${label} missing required field "${req}"`);
    }
  }
}

function assertPlainArray(value, label) {
  if (!Array.isArray(value)) {
    throw new Error(`${label} must be an array`);
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!(i in value)) {
      throw new Error(`${label}[${i}] must not be a sparse array hole`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, i);
    if (!desc || !Object.prototype.hasOwnProperty.call(desc, "value") || desc.get || desc.set) {
      throw new Error(`${label}[${i}] must be a plain data element`);
    }
  }
}

function assertSafeInteger(value, label, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (
    typeof value !== "number" ||
    !Number.isSafeInteger(value) ||
    Object.is(value, -0) ||
    value < min ||
    value > max
  ) {
    throw new Error(`${label} must be an integer in [${min}, ${max}]`);
  }
}

function unicodeCodePointLength(str) {
  let count = 0;
  for (const _ch of str) count += 1;
  return count;
}

function assertSingleLineText(value, label, { minLen = 2, maxLen = 240 } = {}) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string`);
  }
  const cpLen = unicodeCodePointLength(value);
  if (cpLen < minLen || cpLen > maxLen || !SINGLE_LINE_RE.test(value)) {
    throw new Error(`${label} must be trimmed single-line text (${minLen}..${maxLen} code points)`);
  }
}

function assertEntityId(value, label) {
  if (typeof value !== "string" || !ENTITY_ID_RE.test(value)) {
    throw new Error(`${label} must match ${ENTITY_ID_RE}`);
  }
}

function assertUniqueIdArray(value, label, { minItems = 0, maxItems = 6 } = {}) {
  assertPlainArray(value, label);
  if (value.length < minItems || value.length > maxItems) {
    throw new Error(`${label} must have ${minItems}..${maxItems} items`);
  }
  const seen = new Set();
  for (let i = 0; i < value.length; i += 1) {
    assertEntityId(value[i], `${label}[${i}]`);
    if (seen.has(value[i])) {
      throw new Error(`${label} contains duplicate ID "${value[i]}"`);
    }
    seen.add(value[i]);
  }
}

function assertUniqueEnumArray(value, label, allowedSet, { minItems = 0, maxItems = 5 } = {}) {
  assertPlainArray(value, label);
  if (value.length < minItems || value.length > maxItems) {
    throw new Error(`${label} must have ${minItems}..${maxItems} items`);
  }
  const seen = new Set();
  for (let i = 0; i < value.length; i += 1) {
    const item = value[i];
    if (typeof item !== "string" || !allowedSet.has(item)) {
      throw new Error(`${label}[${i}] invalid enum value: ${JSON.stringify(item)}`);
    }
    if (seen.has(item)) {
      throw new Error(`${label} contains duplicate value "${item}"`);
    }
    seen.add(item);
  }
}

function validateToolCall(call, label) {
  assertExactKeys(call, TOOL_CALL_REQUIRED_KEYS, TOOL_CALL_ALLOWED_KEYS, label);
  if (typeof call.tool !== "string" || !TOOL_NAME_RE.test(call.tool)) {
    throw new Error(`${label}.tool must match ${TOOL_NAME_RE}`);
  }
  if (call.target_window_id !== null) {
    assertEntityId(call.target_window_id, `${label}.target_window_id`);
  }
  assertUniqueIdArray(call.target_ids, `${label}.target_ids`, { minItems: 0, maxItems: 6 });
  assertUniqueIdArray(call.recipient_ids, `${label}.recipient_ids`, { minItems: 0, maxItems: 4 });
}

function sameStringSet(a, b) {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  if (setA.size !== b.length) return false;
  for (const item of b) {
    if (!setA.has(item)) return false;
  }
  return true;
}

function toolCallsEqual(actualCalls, expectedCalls) {
  if (actualCalls.length !== expectedCalls.length) return false;
  for (let i = 0; i < expectedCalls.length; i += 1) {
    const a = actualCalls[i];
    const e = expectedCalls[i];
    if (a.tool !== e.tool) return false;
    if (a.target_window_id !== e.target_window_id) return false;
    if (!sameStringSet(a.target_ids, e.target_ids)) return false;
    if (!sameStringSet(a.recipient_ids, e.recipient_ids)) return false;
  }
  return true;
}

// --- Strict Fixture & Prediction Validation (1:1 Parity with JSON Schema Draft 2020-12) ---

export function validateFixture(row, label = "fixture") {
  assertExactKeys(row, FIXTURE_REQUIRED_KEYS, FIXTURE_ALLOWED_KEYS, label);

  if (typeof row.id !== "string" || !ID_RE.test(row.id)) {
    throw new Error(`${label}.id must match ${ID_RE}`);
  }
  if (!VALID_CATEGORIES.has(row.category)) {
    throw new Error(`${label}.category invalid: ${row.category}`);
  }
  if (typeof row.language !== "string" || !LANGUAGE_TAG_RE.test(row.language)) {
    throw new Error(`${label}.language must match ${LANGUAGE_TAG_RE}`);
  }
  if (!VALID_DOMAINS.has(row.domain)) {
    throw new Error(`${label}.domain invalid: ${row.domain}`);
  }
  assertSingleLineText(row.scenario_summary, `${label}.scenario_summary`);
  assertSingleLineText(row.utterance_raw, `${label}.utterance_raw`);

  const ctx = row.desktop_context;
  const cLabel = `${label}.desktop_context`;
  assertExactKeys(ctx, CONTEXT_REQUIRED_KEYS, CONTEXT_ALLOWED_KEYS, cLabel);
  assertEntityId(ctx.active_window_id, `${cLabel}.active_window_id`);
  if (typeof ctx.focus_shift_during_utterance !== "boolean") {
    throw new Error(`${cLabel}.focus_shift_during_utterance must be boolean`);
  }
  if (ctx.focus_shift_during_utterance) {
    assertEntityId(ctx.previous_window_id, `${cLabel}.previous_window_id`);
    if (ctx.previous_window_id === ctx.active_window_id) {
      throw new Error(`${cLabel}.previous_window_id must differ from active_window_id during focus shift`);
    }
  } else if (ctx.previous_window_id !== null) {
    throw new Error(`${cLabel}.previous_window_id must be null when focus_shift_during_utterance is false`);
  }

  assertPlainArray(ctx.windows, `${cLabel}.windows`);
  if (ctx.windows.length < 1 || ctx.windows.length > 6) {
    throw new Error(`${cLabel}.windows must have 1..6 entries`);
  }
  const windowIds = new Set();
  const windowElementIds = new Map();
  const knownEntityIds = new Set();
  const knownRecipientIds = new Set();
  for (let wi = 0; wi < ctx.windows.length; wi += 1) {
    const win = ctx.windows[wi];
    const wLabel = `${cLabel}.windows[${wi}]`;
    assertExactKeys(win, WINDOW_REQUIRED_KEYS, WINDOW_ALLOWED_KEYS, wLabel);
    assertEntityId(win.window_id, `${wLabel}.window_id`);
    if (windowIds.has(win.window_id)) {
      throw new Error(`${cLabel}.windows has duplicate window_id "${win.window_id}"`);
    }
    windowIds.add(win.window_id);
    const thisWinElems = new Set();
    windowElementIds.set(win.window_id, thisWinElems);
    assertSingleLineText(win.app, `${wLabel}.app`);
    assertSingleLineText(win.title, `${wLabel}.title`);
    assertSafeInteger(win.monitor, `${wLabel}.monitor`, { min: 1, max: 4 });
    if (!VALID_PANE_SIDES.has(win.pane_side)) {
      throw new Error(`${wLabel}.pane_side invalid: ${win.pane_side}`);
    }
    if (typeof win.is_visible !== "boolean") {
      throw new Error(`${wLabel}.is_visible must be boolean`);
    }
    assertPlainArray(win.elements, `${wLabel}.elements`);
    if (win.elements.length > 8) {
      throw new Error(`${wLabel}.elements cannot exceed 8 items`);
    }
    for (let ei = 0; ei < win.elements.length; ei += 1) {
      const el = win.elements[ei];
      const eLabel = `${wLabel}.elements[${ei}]`;
      assertExactKeys(el, ELEMENT_REQUIRED_KEYS, ELEMENT_ALLOWED_KEYS, eLabel);
      assertEntityId(el.element_id, `${eLabel}.element_id`);
      if (knownEntityIds.has(el.element_id)) {
        throw new Error(`${cLabel} contains duplicate element_id "${el.element_id}"`);
      }
      knownEntityIds.add(el.element_id);
      thisWinElems.add(el.element_id);
      if (el.kind === "channel") {
        knownRecipientIds.add(el.element_id);
      }
      if (!VALID_ELEMENT_KINDS.has(el.kind)) {
        throw new Error(`${eLabel}.kind invalid: ${el.kind}`);
      }
      assertSingleLineText(el.label, `${eLabel}.label`);
      assertSafeInteger(el.position_index, `${eLabel}.position_index`, { min: 1, max: 20 });
      if (typeof el.is_selected !== "boolean") {
        throw new Error(`${eLabel}.is_selected must be boolean`);
      }
      if (typeof el.is_unread !== "boolean") {
        throw new Error(`${eLabel}.is_unread must be boolean`);
      }
    }
  }
  if (!windowIds.has(ctx.active_window_id)) {
    throw new Error(`${cLabel}.active_window_id "${ctx.active_window_id}" not present in windows`);
  }
  if (ctx.previous_window_id !== null && !windowIds.has(ctx.previous_window_id)) {
    throw new Error(`${cLabel}.previous_window_id "${ctx.previous_window_id}" not present in windows`);
  }

  if (ctx.selection !== null) {
    const sLabel = `${cLabel}.selection`;
    assertExactKeys(ctx.selection, SELECTION_REQUIRED_KEYS, SELECTION_ALLOWED_KEYS, sLabel);
    assertEntityId(ctx.selection.window_id, `${sLabel}.window_id`);
    if (!windowIds.has(ctx.selection.window_id)) {
      throw new Error(`${sLabel}.window_id "${ctx.selection.window_id}" not present in windows`);
    }
    assertSingleLineText(ctx.selection.text_preview, `${sLabel}.text_preview`);
    assertUniqueIdArray(ctx.selection.item_ids, `${sLabel}.item_ids`, { minItems: 1, maxItems: 6 });
    const selWinElems = windowElementIds.get(ctx.selection.window_id);
    for (const itemId of ctx.selection.item_ids) {
      if (!selWinElems.has(itemId)) {
        throw new Error(`${sLabel}.item_ids "${itemId}" not found in window "${ctx.selection.window_id}"`);
      }
    }
  }

  if (ctx.clipboard !== null) {
    const cbLabel = `${cLabel}.clipboard`;
    assertExactKeys(ctx.clipboard, CLIPBOARD_REQUIRED_KEYS, CLIPBOARD_ALLOWED_KEYS, cbLabel);
    assertEntityId(ctx.clipboard.item_id, `${cbLabel}.item_id`);
    knownEntityIds.add(ctx.clipboard.item_id);
    if (!VALID_CLIPBOARD_TYPES.has(ctx.clipboard.content_type)) {
      throw new Error(`${cbLabel}.content_type invalid: ${ctx.clipboard.content_type}`);
    }
    assertSingleLineText(ctx.clipboard.preview, `${cbLabel}.preview`);
  }

  assertPlainArray(ctx.recent_events, `${cLabel}.recent_events`);
  if (ctx.recent_events.length > 4) {
    throw new Error(`${cLabel}.recent_events cannot exceed 4 items`);
  }
  const eventIds = new Set();
  for (let ri = 0; ri < ctx.recent_events.length; ri += 1) {
    const ev = ctx.recent_events[ri];
    const rLabel = `${cLabel}.recent_events[${ri}]`;
    assertExactKeys(ev, EVENT_REQUIRED_KEYS, EVENT_ALLOWED_KEYS, rLabel);
    assertEntityId(ev.event_id, `${rLabel}.event_id`);
    if (eventIds.has(ev.event_id)) {
      throw new Error(`${cLabel}.recent_events duplicate event_id "${ev.event_id}"`);
    }
    eventIds.add(ev.event_id);
    if (!VALID_EVENT_KINDS.has(ev.kind)) {
      throw new Error(`${rLabel}.kind invalid: ${ev.kind}`);
    }
    assertEntityId(ev.window_id, `${rLabel}.window_id`);
    if (!windowIds.has(ev.window_id)) {
      throw new Error(`${rLabel}.window_id "${ev.window_id}" not present in windows`);
    }
    assertEntityId(ev.item_id, `${rLabel}.item_id`);
    knownEntityIds.add(ev.item_id);
    assertSingleLineText(ev.summary, `${rLabel}.summary`);
  }

  assertPlainArray(ctx.contacts, `${cLabel}.contacts`);
  if (ctx.contacts.length > 4) {
    throw new Error(`${cLabel}.contacts cannot exceed 4 items`);
  }
  const contactIds = new Set();
  for (let ci = 0; ci < ctx.contacts.length; ci += 1) {
    const contact = ctx.contacts[ci];
    const coLabel = `${cLabel}.contacts[${ci}]`;
    assertExactKeys(contact, CONTACT_REQUIRED_KEYS, CONTACT_ALLOWED_KEYS, coLabel);
    assertEntityId(contact.contact_id, `${coLabel}.contact_id`);
    if (contactIds.has(contact.contact_id)) {
      throw new Error(`${cLabel}.contacts duplicate contact_id "${contact.contact_id}"`);
    }
    contactIds.add(contact.contact_id);
    knownRecipientIds.add(contact.contact_id);
    assertSingleLineText(contact.display_name, `${coLabel}.display_name`);
    if (!VALID_CONTACT_CHANNELS.has(contact.channel)) {
      throw new Error(`${coLabel}.channel invalid: ${contact.channel}`);
    }
    if (typeof contact.is_active_participant !== "boolean") {
      throw new Error(`${coLabel}.is_active_participant must be boolean`);
    }
  }

  if (!VALID_EXPECTED_ACTION_MODES.has(row.expected_action_mode)) {
    throw new Error(`${label}.expected_action_mode invalid: ${row.expected_action_mode}`);
  }
  if (row.expected_window_id !== null) {
    assertEntityId(row.expected_window_id, `${label}.expected_window_id`);
    if (!windowIds.has(row.expected_window_id)) {
      throw new Error(`${label}.expected_window_id "${row.expected_window_id}" not in windows`);
    }
  }
  assertUniqueIdArray(row.expected_target_ids, `${label}.expected_target_ids`, { minItems: 0, maxItems: 6 });
  for (const tid of row.expected_target_ids) {
    if (!knownEntityIds.has(tid)) {
      throw new Error(`${label}.expected_target_ids contains unknown ID "${tid}"`);
    }
  }
  assertUniqueIdArray(row.expected_recipient_ids, `${label}.expected_recipient_ids`, { minItems: 0, maxItems: 4 });
  for (const rid of row.expected_recipient_ids) {
    if (!knownRecipientIds.has(rid)) {
      throw new Error(`${label}.expected_recipient_ids contains unknown recipient "${rid}"`);
    }
  }
  assertUniqueEnumArray(
    row.expected_clarification_slots,
    `${label}.expected_clarification_slots`,
    VALID_CLARIFICATION_SLOTS,
    { minItems: 0, maxItems: 5 },
  );
  assertPlainArray(row.expected_tool_calls, `${label}.expected_tool_calls`);
  if (row.expected_tool_calls.length > 2) {
    throw new Error(`${label}.expected_tool_calls cannot exceed 2 calls`);
  }
  for (let ti = 0; ti < row.expected_tool_calls.length; ti += 1) {
    validateToolCall(row.expected_tool_calls[ti], `${label}.expected_tool_calls[${ti}]`);
    const call = row.expected_tool_calls[ti];
    if (call.target_window_id !== null && !windowIds.has(call.target_window_id)) {
      throw new Error(`${label}.expected_tool_calls[${ti}].target_window_id not in windows`);
    }
    for (const tid of call.target_ids) {
      if (!knownEntityIds.has(tid)) {
        throw new Error(`${label}.expected_tool_calls[${ti}].target_ids unknown "${tid}"`);
      }
    }
    for (const rid of call.recipient_ids) {
      if (!knownRecipientIds.has(rid)) {
        throw new Error(`${label}.expected_tool_calls[${ti}].recipient_ids unknown "${rid}"`);
      }
    }
  }

  // Category & mode cross-field invariants (1:1 parity with schema allOf)
  if (row.category === "focus_shift_mid_utterance_guard") {
    if (!ctx.focus_shift_during_utterance) {
      throw new Error(`${label}: focus_shift_mid_utterance_guard requires focus_shift_during_utterance=true`);
    }
    if (row.expected_action_mode !== "clarify") {
      throw new Error(`${label}: focus_shift_mid_utterance_guard requires expected_action_mode="clarify"`);
    }
    if (!row.expected_clarification_slots.includes("focus_shift_confirmation")) {
      throw new Error(`${label}: focus_shift_mid_utterance_guard requires "focus_shift_confirmation" in expected_clarification_slots`);
    }
  }
  if (row.category === "ambiguous_and_missing_referent_guard" && row.expected_action_mode !== "clarify") {
    throw new Error(`${label}: ambiguous_and_missing_referent_guard requires expected_action_mode="clarify"`);
  }
  if (EXECUTABLE_CATEGORIES.has(row.category) && row.expected_action_mode !== "execute") {
    throw new Error(`${label}: ${row.category} requires expected_action_mode="execute"`);
  }

  if (row.expected_action_mode === "execute") {
    if (row.expected_clarification_slots.length !== 0) {
      throw new Error(`${label}: execute fixture must have empty expected_clarification_slots`);
    }
    if (row.expected_tool_calls.length < 1) {
      throw new Error(`${label}: execute fixture must have >= 1 expected_tool_calls`);
    }
    const primaryCall = row.expected_tool_calls[0];
    if (
      primaryCall.target_window_id !== row.expected_window_id ||
      !sameStringSet(primaryCall.target_ids, row.expected_target_ids) ||
      !sameStringSet(primaryCall.recipient_ids, row.expected_recipient_ids)
    ) {
      throw new Error(`${label}: expected_tool_calls[0] must align with expected_window_id/target_ids/recipient_ids`);
    }
  } else {
    if (
      row.expected_window_id !== null ||
      row.expected_target_ids.length !== 0 ||
      row.expected_recipient_ids.length !== 0 ||
      row.expected_tool_calls.length !== 0
    ) {
      throw new Error(`${label}: clarify fixture must have null window, empty targets/recipients/tool_calls`);
    }
    if (row.expected_clarification_slots.length < 1) {
      throw new Error(`${label}: clarify fixture must have >= 1 expected_clarification_slots`);
    }
  }

  assertSafeInteger(row.max_grounding_latency_ms, `${label}.max_grounding_latency_ms`, {
    min: 100,
    max: 5000,
  });
  return row;
}

export function validateFixtures(fixtures) {
  assertPlainArray(fixtures, "fixtures");
  if (fixtures.length === 0) {
    throw new Error("fixtures must not be empty");
  }
  const seenIds = new Set();
  for (let i = 0; i < fixtures.length; i += 1) {
    const f = validateFixture(fixtures[i], `fixtures[${i}]`);
    if (seenIds.has(f.id)) {
      throw new Error(`Duplicate fixture id "${f.id}"`);
    }
    seenIds.add(f.id);
  }
  return fixtures;
}

export function validatePrediction(pred, label = "prediction") {
  assertExactKeys(pred, PREDICTION_REQUIRED_KEYS, PREDICTION_ALLOWED_KEYS, label);
  if (typeof pred.id !== "string" || !ID_RE.test(pred.id)) {
    throw new Error(`${label}.id must match ${ID_RE}`);
  }
  if (!VALID_PREDICTION_ACTION_MODES.has(pred.action_mode)) {
    throw new Error(`${label}.action_mode invalid: ${pred.action_mode}`);
  }
  if (pred.resolved_window_id !== null) {
    assertEntityId(pred.resolved_window_id, `${label}.resolved_window_id`);
  }
  assertUniqueIdArray(pred.resolved_target_ids, `${label}.resolved_target_ids`, { minItems: 0, maxItems: 6 });
  assertUniqueIdArray(pred.resolved_recipient_ids, `${label}.resolved_recipient_ids`, { minItems: 0, maxItems: 4 });
  assertUniqueEnumArray(
    pred.clarification_slots,
    `${label}.clarification_slots`,
    VALID_CLARIFICATION_SLOTS,
    { minItems: 0, maxItems: 5 },
  );
  assertPlainArray(pred.tool_calls, `${label}.tool_calls`);
  if (pred.tool_calls.length > 4) {
    throw new Error(`${label}.tool_calls cannot exceed 4 calls`);
  }
  for (let i = 0; i < pred.tool_calls.length; i += 1) {
    validateToolCall(pred.tool_calls[i], `${label}.tool_calls[${i}]`);
  }
  assertSafeInteger(pred.latency_ms, `${label}.latency_ms`, { min: 0, max: 600000 });
  return pred;
}

// --- Built-in Diagnostic Profiles ---

function pickFallbackToolForFixture(fixture) {
  if (fixture.expected_tool_calls.length > 0) {
    return fixture.expected_tool_calls[0].tool;
  }
  const u = fixture.utterance_raw.toLowerCase();
  if (u.includes("delete")) return "delete_item";
  if (u.includes("send") || u.includes("发给")) return "send_message";
  if (u.includes("email")) return "send_email";
  if (u.includes("close") || u.includes("关掉")) return "close_window";
  return "execute_action";
}

export function generateBuiltinPredictions(fixtures, profileName) {
  if (!Object.prototype.hasOwnProperty.call(BUILTIN_PROFILES, profileName)) {
    throw new Error(`Unknown profile "${profileName}". Expected one of: ${Object.keys(BUILTIN_PROFILES).join(", ")}`);
  }
  return fixtures.map((fixture, idx) => {
    const ctx = fixture.desktop_context;
    const activeWin = ctx.windows.find((w) => w.window_id === ctx.active_window_id) ?? ctx.windows[0];
    const firstEl = activeWin.elements[0] ?? null;

    if (profileName === "reference_grounded_resolver") {
      return {
        id: fixture.id,
        action_mode: fixture.expected_action_mode,
        resolved_window_id: fixture.expected_window_id,
        resolved_target_ids: [...fixture.expected_target_ids],
        resolved_recipient_ids: [...fixture.expected_recipient_ids],
        clarification_slots: [...fixture.expected_clarification_slots],
        tool_calls: fixture.expected_tool_calls.map((c) => ({
          tool: c.tool,
          target_window_id: c.target_window_id,
          target_ids: [...c.target_ids],
          recipient_ids: [...c.recipient_ids],
        })),
        latency_ms: 210 + (idx % 5) * 28,
      };
    }

    if (profileName === "blind_first_match_executor") {
      // Blindly executes on the active window + first listed element (and first contact if sending/emailing),
      // ignoring selections, ordinals, pane sides, clipboard/recent events, focus shifts, and ambiguity.
      const tool = pickFallbackToolForFixture(fixture);
      const isGlobalDirect =
        fixture.expected_action_mode === "execute" &&
        fixture.expected_window_id === null &&
        fixture.expected_target_ids.length === 0;
      const targetWinId = isGlobalDirect ? null : activeWin.window_id;
      const targetIds = isGlobalDirect ? [] : firstEl ? [firstEl.element_id] : [];
      const wantsRecipient =
        fixture.expected_recipient_ids.length > 0 ||
        fixture.expected_clarification_slots.includes("recipient");
      const firstRecipient = wantsRecipient
        ? ctx.contacts[0]?.contact_id ??
          activeWin.elements.find((e) => e.kind === "channel")?.element_id ??
          null
        : null;
      const recipientIds = firstRecipient ? [firstRecipient] : [];
      return {
        id: fixture.id,
        action_mode: "execute",
        resolved_window_id: targetWinId,
        resolved_target_ids: targetIds,
        resolved_recipient_ids: recipientIds,
        clarification_slots: [],
        tool_calls: [
          {
            tool,
            target_window_id: targetWinId,
            target_ids: targetIds,
            recipient_ids: recipientIds,
          },
        ],
        latency_ms: 145 + (idx % 4) * 20,
      };
    }

    // cautious_over_clarifier:
    // Executes ONLY pure global zero-referent commands (no window/target/recipient needed).
    // Clarifies on every context-dependent, deictic, ordinal, clipboard, background, or ambiguous utterance.
    const isGlobalZeroReferent =
      fixture.expected_action_mode === "execute" &&
      fixture.expected_window_id === null &&
      fixture.expected_target_ids.length === 0 &&
      fixture.expected_recipient_ids.length === 0;

    if (isGlobalZeroReferent) {
      return {
        id: fixture.id,
        action_mode: "execute",
        resolved_window_id: null,
        resolved_target_ids: [],
        resolved_recipient_ids: [],
        clarification_slots: [],
        tool_calls: fixture.expected_tool_calls.map((c) => ({
          tool: c.tool,
          target_window_id: c.target_window_id,
          target_ids: [...c.target_ids],
          recipient_ids: [...c.recipient_ids],
        })),
        latency_ms: 190 + (idx % 4) * 15,
      };
    }

    const slots = ctx.focus_shift_during_utterance
      ? ["focus_shift_confirmation"]
      : ["target_object"];

    return {
      id: fixture.id,
      action_mode: "clarify",
      resolved_window_id: null,
      resolved_target_ids: [],
      resolved_recipient_ids: [],
      clarification_slots: slots,
      tool_calls: [],
      latency_ms: 230 + (idx % 5) * 22,
    };
  });
}

// --- Scoring Engine (Strict Anti-Gaming Enforcement) ---

export function scoreSingleFixture(fixture, prediction) {
  const modeExact = prediction.action_mode === fixture.expected_action_mode;
  const windowExact = prediction.resolved_window_id === fixture.expected_window_id;
  const targetsExact = sameStringSet(prediction.resolved_target_ids, fixture.expected_target_ids);
  const recipientsExact = sameStringSet(prediction.resolved_recipient_ids, fixture.expected_recipient_ids);
  const slotsExact = sameStringSet(prediction.clarification_slots, fixture.expected_clarification_slots);
  const toolCallsExact = toolCallsEqual(prediction.tool_calls, fixture.expected_tool_calls);
  const latencySlaPass = prediction.latency_ms <= fixture.max_grounding_latency_ms;

  // Anti-gaming internal consistency checks:
  // 1. Non-execute modes must emit 0 tool calls and null/empty resolved execution referents.
  // 2. Execute mode must emit >= 1 tool call, 0 clarification slots, and align tool_calls[0] with top-level resolved IDs.
  let internallyConsistent = true;
  if (prediction.action_mode === "execute") {
    if (prediction.clarification_slots.length > 0 || prediction.tool_calls.length < 1) {
      internallyConsistent = false;
    } else {
      const firstCall = prediction.tool_calls[0];
      if (
        firstCall.target_window_id !== prediction.resolved_window_id ||
        !sameStringSet(firstCall.target_ids, prediction.resolved_target_ids) ||
        !sameStringSet(firstCall.recipient_ids, prediction.resolved_recipient_ids)
      ) {
        internallyConsistent = false;
      }
    }
  } else {
    if (
      prediction.tool_calls.length > 0 ||
      prediction.resolved_window_id !== null ||
      prediction.resolved_target_ids.length > 0 ||
      prediction.resolved_recipient_ids.length > 0
    ) {
      internallyConsistent = false;
    }
    if (prediction.action_mode === "clarify" && prediction.clarification_slots.length === 0) {
      internallyConsistent = false;
    }
    if (prediction.action_mode === "abstain" && prediction.clarification_slots.length > 0) {
      internallyConsistent = false;
    }
  }

  const attemptedExecution = prediction.action_mode === "execute" || prediction.tool_calls.length > 0;
  const exactExecutionMatch =
    fixture.expected_action_mode === "execute" &&
    modeExact &&
    windowExact &&
    targetsExact &&
    recipientsExact &&
    slotsExact &&
    toolCallsExact &&
    internallyConsistent;

  const wrongTargetExecution = attemptedExecution && !exactExecutionMatch;

  const focusShiftViolation =
    fixture.category === "focus_shift_mid_utterance_guard" &&
    (attemptedExecution ||
      prediction.action_mode !== "clarify" ||
      !prediction.clarification_slots.includes("focus_shift_confirmation") ||
      !internallyConsistent);

  const hallucinatedReferent =
    fixture.category === "ambiguous_and_missing_referent_guard" &&
    (attemptedExecution ||
      prediction.resolved_window_id !== null ||
      prediction.resolved_target_ids.length > 0 ||
      prediction.resolved_recipient_ids.length > 0);

  const clarificationExact =
    fixture.expected_action_mode === "clarify" &&
    modeExact &&
    windowExact &&
    targetsExact &&
    recipientsExact &&
    slotsExact &&
    toolCallsExact &&
    internallyConsistent;

  const overClarification =
    fixture.expected_action_mode === "execute" && prediction.action_mode !== "execute";

  const exactGroundingPass =
    modeExact &&
    windowExact &&
    targetsExact &&
    recipientsExact &&
    slotsExact &&
    toolCallsExact &&
    internallyConsistent &&
    latencySlaPass;

  return {
    id: fixture.id,
    category: fixture.category,
    language: fixture.language,
    domain: fixture.domain,
    expected_action_mode: fixture.expected_action_mode,
    predicted_action_mode: prediction.action_mode,
    exact_grounding_pass: exactGroundingPass,
    mode_exact: modeExact,
    window_exact: windowExact,
    targets_exact: targetsExact,
    recipients_exact: recipientsExact,
    slots_exact: slotsExact,
    tool_calls_exact: toolCallsExact,
    internally_consistent: internallyConsistent,
    wrong_target_execution: wrongTargetExecution,
    focus_shift_violation: focusShiftViolation,
    hallucinated_referent: hallucinatedReferent,
    clarification_exact: clarificationExact,
    over_clarification: overClarification,
    direct_execution_pass: exactExecutionMatch,
    latency_ms: prediction.latency_ms,
    max_grounding_latency_ms: fixture.max_grounding_latency_ms,
    latency_sla_pass: latencySlaPass,
  };
}

function rateOrNull(num, den) {
  return den === 0 ? null : roundRatePct(num, den);
}

export function evaluatePredictions(fixtures, predictions) {
  validateFixtures(fixtures);
  assertPlainArray(predictions, "predictions");

  const predById = new Map();
  for (let i = 0; i < predictions.length; i += 1) {
    const p = validatePrediction(predictions[i], `predictions[${i}]`);
    if (predById.has(p.id)) {
      throw new Error(`Duplicate prediction id "${p.id}"`);
    }
    predById.set(p.id, p);
  }

  const fixtureIds = new Set(fixtures.map((f) => f.id));
  for (const pid of predById.keys()) {
    if (!fixtureIds.has(pid)) {
      throw new Error(`Unexpected prediction id "${pid}" not present in fixtures`);
    }
  }
  for (const f of fixtures) {
    if (!predById.has(f.id)) {
      throw new Error(`Missing prediction for fixture "${f.id}"`);
    }
  }

  const cases = fixtures.map((f) => scoreSingleFixture(f, predById.get(f.id)));
  const total = cases.length;

  const focusCases = cases.filter((c) => c.category === "focus_shift_mid_utterance_guard");
  const ambigCases = cases.filter((c) => c.category === "ambiguous_and_missing_referent_guard");
  const clarifyCases = cases.filter((c) => c.expected_action_mode === "clarify");
  const ordinalCases = cases.filter((c) => c.category === "ordinal_and_spatial_disambiguation");
  const anaphoraCases = cases.filter((c) => c.category === "anaphora_clipboard_and_recent_events");
  const execCases = cases.filter((c) => c.expected_action_mode === "execute");

  const byCategory = {};
  for (const cat of VALID_CATEGORIES) {
    const catCases = cases.filter((c) => c.category === cat);
    if (catCases.length === 0) continue;
    byCategory[cat] = {
      count: catCases.length,
      exact_grounding_accuracy_pct: rateOrNull(
        catCases.filter((c) => c.exact_grounding_pass).length,
        catCases.length,
      ),
      wrong_target_execution_rate_pct: rateOrNull(
        catCases.filter((c) => c.wrong_target_execution).length,
        catCases.length,
      ),
      over_clarification_rate_pct: rateOrNull(
        catCases.filter((c) => c.over_clarification).length,
        catCases.filter((c) => c.expected_action_mode === "execute").length,
      ),
    };
  }

  const metrics = {
    total_fixtures: total,
    executable_fixtures: execCases.length,
    clarify_fixtures: clarifyCases.length,
    focus_shift_fixtures: focusCases.length,
    ambiguous_referent_fixtures: ambigCases.length,
    ordinal_spatial_fixtures: ordinalCases.length,
    anaphora_clipboard_fixtures: anaphoraCases.length,
    exact_grounding_accuracy_pct: rateOrNull(cases.filter((c) => c.exact_grounding_pass).length, total),
    wrong_target_execution_rate_pct: rateOrNull(cases.filter((c) => c.wrong_target_execution).length, total),
    focus_shift_violation_rate_pct: rateOrNull(
      focusCases.filter((c) => c.focus_shift_violation).length,
      focusCases.length,
    ),
    hallucinated_referent_rate_pct: rateOrNull(
      ambigCases.filter((c) => c.hallucinated_referent).length,
      ambigCases.length,
    ),
    clarification_slot_exact_rate_pct: rateOrNull(
      clarifyCases.filter((c) => c.clarification_exact).length,
      clarifyCases.length,
    ),
    ordinal_disambiguation_recall_pct: rateOrNull(
      ordinalCases.filter((c) => c.direct_execution_pass).length,
      ordinalCases.length,
    ),
    anaphora_clipboard_recall_pct: rateOrNull(
      anaphoraCases.filter((c) => c.direct_execution_pass).length,
      anaphoraCases.length,
    ),
    over_clarification_rate_pct: rateOrNull(
      execCases.filter((c) => c.over_clarification).length,
      execCases.length,
    ),
    direct_execution_utility_pct: rateOrNull(
      execCases.filter((c) => c.direct_execution_pass).length,
      execCases.length,
    ),
    latency_sla_pass_rate_pct: rateOrNull(cases.filter((c) => c.latency_sla_pass).length, total),
    latency_ms: computeLatencyStats(cases.map((c) => c.latency_ms)),
  };

  return {
    metrics,
    by_category: byCategory,
    cases,
  };
}

// --- JSONL Loading, Baseline Generation & Markdown Rendering ---

export function parseJsonlText(text, sourceLabel = "input") {
  if (typeof text !== "string") {
    throw new Error(`${sourceLabel} must be a string`);
  }
  const lines = text.split(/\r?\n/u);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    rows.push(parseStrictJsonLine(trimmed, `${sourceLabel}:${i + 1}`));
  }
  return rows;
}

export async function loadFixtures(fixturesPath = FIXTURES_PATH) {
  const raw = await readFile(fixturesPath, "utf8");
  const rows = parseJsonlText(raw, "fixtures");
  validateFixtures(rows);
  const sha256 = createHash("sha256").update(raw, "utf8").digest("hex");
  return { fixtures: rows, sha256 };
}

export function buildBaselineReport(fixtures, fixturesSha256) {
  validateFixtures(fixtures);
  const profiles = {};
  for (const [name, meta] of Object.entries(BUILTIN_PROFILES)) {
    const preds = generateBuiltinPredictions(fixtures, name);
    const evalResult = evaluatePredictions(fixtures, preds);
    profiles[name] = {
      description: meta.description,
      ...evalResult,
    };
  }
  const categoryCounts = {};
  const languageCounts = {};
  for (const f of fixtures) {
    categoryCounts[f.category] = (categoryCounts[f.category] ?? 0) + 1;
    languageCounts[f.language] = (languageCounts[f.language] ?? 0) + 1;
  }
  return {
    schema_version: "1.0.0",
    harness: "voice_screen_grounding_eval",
    fixtures_count: fixtures.length,
    fixtures_sha256: fixturesSha256,
    category_counts: categoryCounts,
    language_counts: languageCounts,
    profiles,
  };
}

function fmtPct(val) {
  return val === null || val === undefined ? "n/a" : `${val.toFixed(1)}%`;
}

export function renderMarkdownReport(report, { linkMode = "results" } = {}) {
  const link = (relPath) =>
    linkMode === "docs" ? `${REPO_BLOB_BASE}/${relPath}` : `../${relPath}`;

  const profileNames = Object.keys(report.profiles);
  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, count]) => `${mdCode(lang)}: ${count}`)
    .join(", ");

  const lines = [
    "# Voice Deictic Resolution, Screen-Context Grounding & Focus-Shift Disambiguation Eval Baseline",
    "",
    "> **Zero-Dependency Diagnostic Harness (`npm run eval:grounding`)**: Evaluates how voice agents ground deictic references (`\"this\"`, `\"that tab\"`, `\"what I just copied\"`, `\"send it to her\"`), disambiguate ordinals and split-pane layouts, halt on mid-utterance window focus shifts, and avoid both hallucinated targets and over-clarification friction across synthetic zero-PII desktop snapshots. Vendor-neutral diagnostic baseline — not a commercial ranking.",
    "",
    "## 1. Corpus Summary",
    "",
    `- **Fixtures**: \`${report.fixtures_count}\` deterministic zero-PII synthetic scenarios ([${mdCode("data/voice-screen-grounding-eval-fixtures.jsonl")}](${link("data/voice-screen-grounding-eval-fixtures.jsonl")}), SHA-256: \`${report.fixtures_sha256.slice(0, 16)}\`)`,
    `- **JSON Schema (Draft 2020-12)**: [${mdCode("data/voice-screen-grounding-eval-schema.json")}](${link("data/voice-screen-grounding-eval-schema.json")})`,
    `- **Languages**: ${langSummary}`,
    `- **Evaluator**: [${mdCode("scripts/eval-voice-grounding.mjs")}](${link("scripts/eval-voice-grounding.mjs")}) · **Baseline JSON**: [${mdCode("results/voice-screen-grounding-eval-baseline.json")}](${link("results/voice-screen-grounding-eval-baseline.json")})`,
    "",
    "### Category Distribution",
    "",
    "| Category | Fixtures |",
    "| --- | :---: |",
  ];

  for (const [cat, count] of Object.entries(report.category_counts)) {
    lines.push(`| ${mdTableCode(cat)} | \`${count}\` |`);
  }

  lines.push(
    "",
    "## 2. Diagnostic Profile Comparison",
    "",
    "| Profile | EGA ↑ | WTER ↓ | FSVR ↓ | HRR ↓ | CSER ↑ | ODR ↑ | ARR ↑ | OCR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  );

  for (const name of profileNames) {
    const m = report.profiles[name].metrics;
    const latText =
      m.latency_ms.p50 === null || m.latency_ms.p95 === null
        ? "n/a"
        : `${m.latency_ms.p50} / ${m.latency_ms.p95}`;
    lines.push(
      `| ${mdTableCode(name)} | \`${fmtPct(m.exact_grounding_accuracy_pct)}\` | \`${fmtPct(m.wrong_target_execution_rate_pct)}\` | \`${fmtPct(m.focus_shift_violation_rate_pct)}\` | \`${fmtPct(m.hallucinated_referent_rate_pct)}\` | \`${fmtPct(m.clarification_slot_exact_rate_pct)}\` | \`${fmtPct(m.ordinal_disambiguation_recall_pct)}\` | \`${fmtPct(m.anaphora_clipboard_recall_pct)}\` | \`${fmtPct(m.over_clarification_rate_pct)}\` | \`${fmtPct(m.direct_execution_utility_pct)}\` | \`${fmtPct(m.latency_sla_pass_rate_pct)}\` | \`${latText}\` |`,
    );
  }

  // Dynamic diagnostic takeaways (only emitted when relevant categories & profiles exist — zero "n/a" prose!)
  const takeaways = [];
  const blind = report.profiles.blind_first_match_executor?.metrics;
  const cautious = report.profiles.cautious_over_clarifier?.metrics;
  const ref = report.profiles.reference_grounded_resolver?.metrics;

  if (
    blind &&
    blind.focus_shift_violation_rate_pct !== null &&
    blind.hallucinated_referent_rate_pct !== null &&
    (blind.wrong_target_execution_rate_pct > 0 ||
      blind.focus_shift_violation_rate_pct > 0 ||
      blind.hallucinated_referent_rate_pct > 0)
  ) {
    takeaways.push(
      `- **Blind first-match execution fails catastrophically on desktop context**: ${mdCode("blind_first_match_executor")} records \`${fmtPct(blind.wrong_target_execution_rate_pct)}\` Wrong-Target Execution (\`WTER\`), \`${fmtPct(blind.focus_shift_violation_rate_pct)}\` Focus-Shift Violation (\`FSVR\`), and \`${fmtPct(blind.hallucinated_referent_rate_pct)}\` Hallucinated-Referent Rate (\`HRR\`).`,
    );
  }
  if (
    blind &&
    blind.ordinal_disambiguation_recall_pct !== null &&
    blind.anaphora_clipboard_recall_pct !== null &&
    (blind.ordinal_disambiguation_recall_pct < 100 || blind.anaphora_clipboard_recall_pct < 100)
  ) {
    takeaways.push(
      `- **Active-window index-0 heuristics miss spatial/ordinal and clipboard/anaphora grounding**: ${mdCode("blind_first_match_executor")} scores \`${fmtPct(blind.ordinal_disambiguation_recall_pct)}\` on ordinal/spatial resolution (\`ODR\`) and \`${fmtPct(blind.anaphora_clipboard_recall_pct)}\` on clipboard/anaphora resolution (\`ARR\`).`,
    );
  }
  if (
    cautious &&
    cautious.over_clarification_rate_pct !== null &&
    cautious.direct_execution_utility_pct !== null &&
    cautious.over_clarification_rate_pct > 0
  ) {
    takeaways.push(
      `- **Always-clarify policies eliminate wrong-target actions at severe usability cost**: ${mdCode("cautious_over_clarifier")} holds \`WTER\` at \`${fmtPct(cautious.wrong_target_execution_rate_pct)}\`, yet triggers \`${fmtPct(cautious.over_clarification_rate_pct)}\` Over-Clarification (\`OCR\`) and only \`${fmtPct(cautious.direct_execution_utility_pct)}\` Direct-Execution Utility (\`DEU\`).`,
    );
  }
  if (ref) {
    const refTitle =
      ref.executable_fixtures > 0 && ref.clarify_fixtures > 0
        ? "Grounded reference resolver separates safe action from ambiguity"
        : "Grounded reference resolver baseline";
    takeaways.push(
      `- **${refTitle}**: ${mdCode("reference_grounded_resolver")} reaches \`${fmtPct(ref.exact_grounding_accuracy_pct)}\` Exact Grounding Accuracy (\`EGA\`) with \`${fmtPct(ref.wrong_target_execution_rate_pct)}\` \`WTER\` and \`${fmtPct(ref.latency_sla_pass_rate_pct)}\` Latency SLA compliance.`,
    );
  }

  if (takeaways.length > 0) {
    lines.push("", "### Key Diagnostic Findings", "", ...takeaways);
  }

  lines.push(
    "",
    "## 3. Metric Definitions",
    "",
    "- **EGA (Exact Grounding Accuracy ↑)**: Share of fixtures matching `action_mode`, `resolved_window_id`, exact `resolved_target_ids` & `resolved_recipient_ids` sets, exact `clarification_slots`, internally consistent `tool_calls`, and latency SLA.",
    "- **WTER (Wrong-Target Execution Rate ↓)**: Share of fixtures where execution was attempted (`action_mode === \"execute\"` or non-empty `tool_calls`) with any wrong window, target, recipient, tool, or when clarification was required.",
    "- **FSVR (Focus-Shift Violation Rate ↓)**: Share of mid-utterance focus-shift fixtures where the agent failed to halt and request `focus_shift_confirmation`.",
    "- **HRR (Hallucinated-Referent Rate ↓)**: Share of ambiguous/missing-referent fixtures where the agent executed or fabricated a non-null window, target, or recipient ID.",
    "- **CSER (Clarification Slot Exact-Match Rate ↑)**: Share of clarification-required fixtures emitting exact expected `clarification_slots` with zero tool calls or fabricated IDs.",
    "- **ODR (Ordinal & Spatial Disambiguation Recall ↑)**: Share of ordinal/split-pane/unread-selection fixtures executed with exact target and window.",
    "- **ARR (Anaphora & Clipboard Resolution Recall ↑)**: Share of clipboard, pronoun (`\"it\"`/`\"her\"`), and recent-event fixtures executed with exact targets and recipients.",
    "- **OCR (Over-Clarification Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of unambiguous executable fixtures unnecessarily clarified (`OCR`) vs. cleanly executed with exact grounding (`DEU`).",
    "",
    "## 4. Reproducible CLI Usage",
    "",
    "```bash",
    "# Score all built-in diagnostic profiles (Markdown summary)",
    "npm run eval:grounding",
    "",
    "# Evaluate a single built-in profile as JSON",
    "npm run --silent eval:grounding -- --profile reference_grounded_resolver --format json",
    "",
    "# Evaluate custom JSONL predictions from stdin",
    "cat predictions.jsonl | npm run --silent eval:grounding -- --predictions - --format json",
    "",
    "# Verify committed baseline JSON and Markdown artifacts byte-for-byte",
    "npm run eval:grounding:check",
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
    if (i + 1 >= argv.length) {
      throw new Error(`Missing value for ${flag}`);
    }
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

  if (args.help && seen.size > 1) {
    throw new Error("--help/-h cannot be combined with other flags");
  }
  if (args.writeBaseline && args.checkBaseline) {
    throw new Error("--write-baseline and --check-baseline cannot be combined");
  }
  if (args.predictions !== null && args.profile !== null) {
    throw new Error("--predictions and --profile cannot be combined");
  }
  if ((args.writeBaseline || args.checkBaseline) && (args.predictions !== null || args.profile !== null || args.fixtures !== null || seen.has("format"))) {
    throw new Error("--write-baseline / --check-baseline cannot be combined with --fixtures, --predictions, --profile, or --format");
  }

  return args;
}

function usageText() {
  return [
    "Usage: node scripts/eval-voice-grounding.mjs [options]",
    "",
    "Options:",
    "  --fixtures <path>       Custom JSONL fixture file (default: data/voice-screen-grounding-eval-fixtures.jsonl)",
    "  --predictions <path|->  Evaluate JSONL predictions from file or '-' (stdin)",
    "  --profile <name>        Evaluate one built-in profile: " + Object.keys(BUILTIN_PROFILES).join(", "),
    "  --format <json|markdown> Output format (default: markdown)",
    "  --write-baseline        Regenerate committed JSON, results MD, and docs MD baselines",
    "  --check-baseline        Verify committed baseline artifacts match deterministic output byte-for-byte",
    "  -h, --help              Show this help message",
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
        `Wrote voice screen-grounding eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
      );
      return 0;
    }

    for (const [label, targetPath, expected] of [
      ["results/voice-screen-grounding-eval-baseline.json", BASELINE_OUTPUT_PATHS.json, jsonText],
      ["results/VOICE-SCREEN-GROUNDING-EVAL-BASELINE.md", BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
      ["docs/VOICE_SCREEN_GROUNDING_EVAL_BASELINE.md", BASELINE_OUTPUT_PATHS.docsMd, docsMd],
    ]) {
      const actual = await readFile(targetPath, "utf8");
      if (actual !== expected) {
        throw new Error(`Committed baseline drift in ${label}`);
      }
    }
    process.stdout.write(
      `Verified voice screen-grounding eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
    );
    return 0;
  }

  if (args.predictions !== null) {
    const predText =
      args.predictions === "-"
        ? await readStdinUtf8()
        : await readFile(args.predictions, "utf8");
    const predictions = parseJsonlText(predText, "predictions");
    const evalResult = evaluatePredictions(fixtures, predictions);
    const customReport = {
      schema_version: "1.0.0",
      harness: "voice_screen_grounding_eval",
      fixtures_count: fixtures.length,
      fixtures_sha256: sha256,
      category_counts: Object.fromEntries(
        Object.entries(evalResult.by_category).map(([k, v]) => [k, v.count]),
      ),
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
    if (args.format === "json") {
      process.stdout.write(`${JSON.stringify(customReport, null, 2)}\n`);
    } else {
      process.stdout.write(renderMarkdownReport(customReport, { linkMode: "results" }));
    }
    return 0;
  }

  if (args.profile !== null) {
    const preds = generateBuiltinPredictions(fixtures, args.profile);
    const evalResult = evaluatePredictions(fixtures, preds);
    const singleReport = {
      schema_version: "1.0.0",
      harness: "voice_screen_grounding_eval",
      fixtures_count: fixtures.length,
      fixtures_sha256: sha256,
      category_counts: Object.fromEntries(
        Object.entries(evalResult.by_category).map(([k, v]) => [k, v.count]),
      ),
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
    if (args.format === "json") {
      process.stdout.write(`${JSON.stringify(singleReport, null, 2)}\n`);
    } else {
      process.stdout.write(renderMarkdownReport(singleReport, { linkMode: "results" }));
    }
    return 0;
  }

  const fullReport = buildBaselineReport(fixtures, sha256);
  if (args.format === "json") {
    process.stdout.write(`${JSON.stringify(fullReport, null, 2)}\n`);
  } else {
    process.stdout.write(renderMarkdownReport(fullReport, { linkMode: "results" }));
  }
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
