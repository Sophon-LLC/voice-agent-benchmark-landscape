import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import { computeLatencyStats, parseStrictJsonLine } from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/voice-temporal-scheduling-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/voice-temporal-scheduling-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/voice-temporal-scheduling-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/VOICE-TEMPORAL-SCHEDULING-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/VOICE_TEMPORAL_SCHEDULING_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "relative_anchoring_and_calendar_math",
  "cross_timezone_and_multi_attendee",
  "dst_transition_and_recurrence",
  "self_repair_and_reschedule",
  "conflict_guard_and_free_override",
  "past_time_and_ambiguity_guard",
]);

export const VALID_TIMEZONES = new Set([
  "UTC",
  "America/New_York",
  "America/Los_Angeles",
  "Europe/London",
  "Asia/Shanghai",
  "Asia/Tokyo",
]);

export const VALID_SHOW_AS = new Set(["busy", "free", "tentative"]);
export const VALID_RESPONSE_STATUS = new Set(["accepted", "declined", "needs_action"]);
export const VALID_EXPECTED_ACTION_MODES = new Set(["execute", "clarify"]);
export const VALID_PREDICTION_ACTION_MODES = new Set(["execute", "clarify", "abstain"]);
export const VALID_TOOLS = new Set(["create_event", "reschedule_event"]);

export const VALID_CLARIFICATION_SLOTS = new Set([
  "dst_gap_resolution",
  "dst_fold_offset",
  "conflict_resolution",
  "past_time_rollover",
  "am_pm_disambiguation",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ENTITY_ID_RE = /^[A-Za-z0-9][A-Za-z0-9_.:@-]{1,63}$/;
const ISO_UTC_RE = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2}):(\d{2})Z$/;
const LOCAL_CLOCK_RE = /^([01]\d|2[0-3]):([0-5]\d)$/;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);
const SINGLE_LINE_RE =
  /^[^\s\u000B\u000C\u0085\u2028\u2029](?:[^\r\n\u000B\u000C\u0085\u2028\u2029]*[^\s\u000B\u000C\u0085\u2028\u2029])?$/u;

const FIXTURE_REQUIRED_KEYS = [
  "id",
  "category",
  "language",
  "scenario_summary",
  "utterance_raw",
  "temporal_context",
  "expected_action_mode",
  "expected_tool",
  "expected_target_event_id",
  "expected_timezone",
  "expected_start_utc",
  "expected_end_utc",
  "expected_recurrence_starts_utc",
  "expected_conflict_event_ids",
  "expected_conflict_override",
  "expected_clarification_slots",
  "max_resolution_latency_ms",
];
const FIXTURE_ALLOWED_KEYS = new Set(FIXTURE_REQUIRED_KEYS);

const CONTEXT_REQUIRED_KEYS = [
  "reference_now_utc",
  "user_timezone",
  "working_hours",
  "existing_events",
  "attendees",
];
const CONTEXT_ALLOWED_KEYS = new Set(CONTEXT_REQUIRED_KEYS);

const WORKING_HOURS_REQUIRED_KEYS = ["start_local", "end_local"];
const WORKING_HOURS_ALLOWED_KEYS = new Set(WORKING_HOURS_REQUIRED_KEYS);

const EVENT_REQUIRED_KEYS = [
  "event_id",
  "title",
  "start_utc",
  "end_utc",
  "show_as",
  "response_status",
  "attendee_ids",
];
const EVENT_ALLOWED_KEYS = new Set(EVENT_REQUIRED_KEYS);

const ATTENDEE_REQUIRED_KEYS = [
  "attendee_id",
  "display_name",
  "timezone",
  "working_hours",
  "busy_slots_utc",
];
const ATTENDEE_ALLOWED_KEYS = new Set(ATTENDEE_REQUIRED_KEYS);

const BUSY_SLOT_REQUIRED_KEYS = ["start_utc", "end_utc"];
const BUSY_SLOT_ALLOWED_KEYS = new Set(BUSY_SLOT_REQUIRED_KEYS);

const PREDICTION_REQUIRED_KEYS = [
  "id",
  "action_mode",
  "tool",
  "target_event_id",
  "timezone",
  "start_utc",
  "end_utc",
  "recurrence_starts_utc",
  "conflict_event_ids",
  "conflict_override",
  "clarification_slots",
  "latency_ms",
];
const PREDICTION_ALLOWED_KEYS = new Set(PREDICTION_REQUIRED_KEYS);

// --- Deterministic IANA Timezone & DST Primitives (Zero Dependency) ---

const FORMATTER_CACHE = new Map();

function getFormatter(timeZone) {
  let fmt = FORMATTER_CACHE.get(timeZone);
  if (!fmt) {
    fmt = new Intl.DateTimeFormat("en-US", {
      timeZone,
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      weekday: "short",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    FORMATTER_CACHE.set(timeZone, fmt);
  }
  return fmt;
}

const WEEKDAY_SHORT_TO_INDEX = {
  Sun: 0,
  Mon: 1,
  Tue: 2,
  Wed: 3,
  Thu: 4,
  Fri: 5,
  Sat: 6,
};

export function toIsoUtcSeconds(ms) {
  return new Date(ms).toISOString().replace(/\.\d{3}Z$/, "Z");
}

export function parseStrictIsoUtc(value, label = "timestamp") {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a string`);
  }
  const m = ISO_UTC_RE.exec(value);
  if (!m) {
    throw new Error(`${label} must match YYYY-MM-DDTHH:MM:SSZ (got ${JSON.stringify(value)})`);
  }
  const year = Number(m[1]);
  const month = Number(m[2]);
  const day = Number(m[3]);
  const hour = Number(m[4]);
  const minute = Number(m[5]);
  const second = Number(m[6]);
  if (
    month < 1 ||
    month > 12 ||
    day < 1 ||
    day > 31 ||
    hour > 23 ||
    minute > 59 ||
    second > 59
  ) {
    throw new Error(`${label} has out-of-range calendar fields: ${JSON.stringify(value)}`);
  }
  const ms = Date.UTC(year, month - 1, day, hour, minute, second);
  if (!Number.isFinite(ms) || toIsoUtcSeconds(ms) !== value) {
    throw new Error(`${label} is not a valid Gregorian calendar timestamp: ${JSON.stringify(value)}`);
  }
  return ms;
}

export function getZonedParts(ms, timeZone) {
  const parts = Object.fromEntries(
    getFormatter(timeZone)
      .formatToParts(new Date(ms))
      .map((p) => [p.type, p.value]),
  );
  return {
    year: Number(parts.year),
    month: Number(parts.month),
    day: Number(parts.day),
    weekday: WEEKDAY_SHORT_TO_INDEX[parts.weekday],
    hour: Number(parts.hour),
    minute: Number(parts.minute),
    second: Number(parts.second),
  };
}

export function getOffsetMinutesAtInstant(ms, timeZone) {
  const p = getZonedParts(ms, timeZone);
  const asUtcMs = Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second);
  return Math.round((asUtcMs - ms) / 60000);
}

export function addCalendarDays(year, month, day, deltaDays) {
  const d = new Date(Date.UTC(year, month - 1, day + deltaDays));
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    weekday: d.getUTCDay(),
  };
}

export function lastDayOfMonth(year, month) {
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

export function resolveWallClockInTimeZone(year, month, day, hour, minute, timeZone) {
  if (!VALID_TIMEZONES.has(timeZone)) {
    throw new Error(`Unsupported IANA timezone: ${timeZone}`);
  }
  const nominalMs = Date.UTC(year, month - 1, day, hour, minute, 0);
  const sampleHours = [-18, -6, 0, 6, 18];
  const candidateOffsets = new Set();
  for (const h of sampleHours) {
    candidateOffsets.add(getOffsetMinutesAtInstant(nominalMs + h * 3600000, timeZone));
  }

  const matchedInstants = [];
  for (const offsetMin of candidateOffsets) {
    const candMs = nominalMs - offsetMin * 60000;
    const p = getZonedParts(candMs, timeZone);
    if (
      p.year === year &&
      p.month === month &&
      p.day === day &&
      p.hour === hour &&
      p.minute === minute &&
      p.second === 0
    ) {
      matchedInstants.push(candMs);
    }
  }

  const uniqueSorted = [...new Set(matchedInstants)].sort((a, b) => a - b);
  if (uniqueSorted.length === 0) {
    return { status: "nonexistent_gap", candidate_utc_isos: [] };
  }
  if (uniqueSorted.length === 1) {
    const utcMs = uniqueSorted[0];
    return {
      status: "unique",
      utc_ms: utcMs,
      utc_iso: toIsoUtcSeconds(utcMs),
      offset_minutes: Math.round((nominalMs - utcMs) / 60000),
    };
  }
  return {
    status: "ambiguous_fold",
    candidate_utc_isos: uniqueSorted.map((ms) => toIsoUtcSeconds(ms)),
  };
}

export function isBlockingEvent(ev) {
  return ev.show_as !== "free" && ev.response_status !== "declined";
}

export function findOverlappingBlockingEvents(startMs, endMs, existingEvents, excludeEventId = null) {
  const hits = [];
  for (const ev of existingEvents) {
    if (excludeEventId !== null && ev.event_id === excludeEventId) continue;
    if (!isBlockingEvent(ev)) continue;
    const evStart = parseStrictIsoUtc(ev.start_utc, `event ${ev.event_id}.start_utc`);
    const evEnd = parseStrictIsoUtc(ev.end_utc, `event ${ev.event_id}.end_utc`);
    if (evStart < endMs && startMs < evEnd) {
      hits.push(ev.event_id);
    }
  }
  return hits.sort();
}

function parseClockMinutes(clockStr, label) {
  if (typeof clockStr !== "string") {
    throw new Error(`${label} must be a string`);
  }
  const m = LOCAL_CLOCK_RE.exec(clockStr);
  if (!m) {
    throw new Error(`${label} must match HH:MM (got ${JSON.stringify(clockStr)})`);
  }
  return Number(m[1]) * 60 + Number(m[2]);
}

function localWorkingWindowUtc(year, month, day, workingHours, timeZone) {
  const startMin = parseClockMinutes(workingHours.start_local, "working_hours.start_local");
  const endMin = parseClockMinutes(workingHours.end_local, "working_hours.end_local");
  const sRes = resolveWallClockInTimeZone(
    year,
    month,
    day,
    Math.floor(startMin / 60),
    startMin % 60,
    timeZone,
  );
  const eRes = resolveWallClockInTimeZone(
    year,
    month,
    day,
    Math.floor(endMin / 60),
    endMin % 60,
    timeZone,
  );
  const startMs =
    sRes.status === "unique"
      ? sRes.utc_ms
      : sRes.candidate_utc_isos.length > 0
        ? Date.parse(sRes.candidate_utc_isos[0])
        : null;
  const endMs =
    eRes.status === "unique"
      ? eRes.utc_ms
      : eRes.candidate_utc_isos.length > 0
        ? Date.parse(eRes.candidate_utc_isos[eRes.candidate_utc_isos.length - 1])
        : null;
  if (startMs === null || endMs === null || startMs >= endMs) return null;
  return [startMs, endMs];
}

function subtractIntervals(windows, busyIntervals) {
  let current = windows.slice();
  for (const [bStart, bEnd] of busyIntervals) {
    const next = [];
    for (const [wStart, wEnd] of current) {
      if (bEnd <= wStart || bStart >= wEnd) {
        next.push([wStart, wEnd]);
      } else {
        if (wStart < bStart) next.push([wStart, bStart]);
        if (bEnd < wEnd) next.push([bEnd, wEnd]);
      }
    }
    current = next;
  }
  return current.filter(([a, b]) => a < b).sort((a, b) => a[0] - b[0]);
}

function intersectIntervalSets(setA, setB) {
  const out = [];
  for (const [a1, a2] of setA) {
    for (const [b1, b2] of setB) {
      const s = Math.max(a1, b1);
      const e = Math.min(a2, b2);
      if (s < e) out.push([s, e]);
    }
  }
  return out.sort((a, b) => a[0] - b[0]);
}

export function findEarliestSharedWorkingSlot(targetDate, durationMinutes, temporalContext) {
  const nowMs = parseStrictIsoUtc(temporalContext.reference_now_utc, "reference_now_utc");
  const userWin = localWorkingWindowUtc(
    targetDate.year,
    targetDate.month,
    targetDate.day,
    temporalContext.working_hours,
    temporalContext.user_timezone,
  );
  if (!userWin) return null;

  let free = [[Math.max(userWin[0], nowMs), userWin[1]]].filter(([a, b]) => a < b);

  const userBusy = temporalContext.existing_events
    .filter(isBlockingEvent)
    .map((ev) => [
      parseStrictIsoUtc(ev.start_utc, `event ${ev.event_id}.start_utc`),
      parseStrictIsoUtc(ev.end_utc, `event ${ev.event_id}.end_utc`),
    ]);
  free = subtractIntervals(free, userBusy);

  for (const att of temporalContext.attendees) {
    const attWindows = [];
    for (const delta of [-1, 0, 1]) {
      const d = addCalendarDays(targetDate.year, targetDate.month, targetDate.day, delta);
      const w = localWorkingWindowUtc(d.year, d.month, d.day, att.working_hours, att.timezone);
      if (w) attWindows.push(w);
    }
    free = intersectIntervalSets(free, attWindows);
    const attBusy = att.busy_slots_utc.map((b) => [
      parseStrictIsoUtc(b.start_utc, `attendee ${att.attendee_id}.start_utc`),
      parseStrictIsoUtc(b.end_utc, `attendee ${att.attendee_id}.end_utc`),
    ]);
    free = subtractIntervals(free, attBusy);
  }

  const durMs = durationMinutes * 60000;
  for (const [s, e] of free) {
    if (e - s >= durMs) {
      return {
        start_ms: s,
        end_ms: s + durMs,
        start_utc: toIsoUtcSeconds(s),
        end_utc: toIsoUtcSeconds(s + durMs),
      };
    }
  }
  return null;
}

// --- Strict Object / Fixture / Prediction Validation ---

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

function assertDensePlainArray(arr, label, maxItems = null) {
  if (!Array.isArray(arr) || Object.getPrototypeOf(arr) !== Array.prototype) {
    throw new Error(`${label} must be a plain array`);
  }
  if (maxItems !== null && arr.length > maxItems) {
    throw new Error(`${label} exceeds maxItems (${maxItems})`);
  }
  if (Object.getOwnPropertySymbols(arr).length > 0) {
    throw new Error(`${label} must not contain symbol properties`);
  }
  const ownNames = Object.getOwnPropertyNames(arr);
  if (ownNames.length !== arr.length + 1) {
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
    if (!allowedKeys.has(k)) {
      throw new Error(`${label} has unexpected key "${k}"`);
    }
  }
  for (const k of requiredKeys) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      throw new Error(`${label} missing required key "${k}"`);
    }
  }
}

function assertSingleLine(value, label) {
  if (typeof value !== "string") {
    throw new Error(`${label} must be a trimmed non-empty single-line string (<= 400 chars)`);
  }
  const codePointLen = [...value].length;
  if (codePointLen === 0 || codePointLen > 400 || !SINGLE_LINE_RE.test(value)) {
    throw new Error(`${label} must be a trimmed non-empty single-line string (<= 400 chars)`);
  }
}

function assertUniqueStringArray(arr, label, { maxItems, validator }) {
  assertDensePlainArray(arr, label, maxItems);
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const item = arr[i];
    validator(item, `${label}[${i}]`);
    if (seen.has(item)) {
      throw new Error(`${label} contains duplicate item ${JSON.stringify(item)}`);
    }
    seen.add(item);
  }
}

function validateWorkingHours(wh, label) {
  assertExactKeys(wh, WORKING_HOURS_REQUIRED_KEYS, WORKING_HOURS_ALLOWED_KEYS, label);
  const sMin = parseClockMinutes(wh.start_local, `${label}.start_local`);
  const eMin = parseClockMinutes(wh.end_local, `${label}.end_local`);
  if (sMin >= eMin) {
    throw new Error(`${label}.start_local must be strictly earlier than end_local`);
  }
}

export function validateFixture(fixture, indexLabel = "fixture") {
  assertExactKeys(fixture, FIXTURE_REQUIRED_KEYS, FIXTURE_ALLOWED_KEYS, indexLabel);

  if (typeof fixture.id !== "string" || !ID_RE.test(fixture.id)) {
    throw new Error(`${indexLabel}.id must match ${ID_RE}`);
  }
  if (!VALID_CATEGORIES.has(fixture.category)) {
    throw new Error(`${indexLabel}.category invalid: ${JSON.stringify(fixture.category)}`);
  }
  if (typeof fixture.language !== "string" || !LANGUAGE_TAG_RE.test(fixture.language)) {
    throw new Error(`${indexLabel}.language invalid: ${JSON.stringify(fixture.language)}`);
  }
  assertSingleLine(fixture.scenario_summary, `${indexLabel}.scenario_summary`);
  assertSingleLine(fixture.utterance_raw, `${indexLabel}.utterance_raw`);

  const ctx = fixture.temporal_context;
  assertExactKeys(ctx, CONTEXT_REQUIRED_KEYS, CONTEXT_ALLOWED_KEYS, `${indexLabel}.temporal_context`);
  parseStrictIsoUtc(ctx.reference_now_utc, `${indexLabel}.temporal_context.reference_now_utc`);
  if (!VALID_TIMEZONES.has(ctx.user_timezone)) {
    throw new Error(`${indexLabel}.temporal_context.user_timezone invalid: ${JSON.stringify(ctx.user_timezone)}`);
  }
  validateWorkingHours(ctx.working_hours, `${indexLabel}.temporal_context.working_hours`);

  assertDensePlainArray(ctx.attendees, `${indexLabel}.temporal_context.attendees`, 4);
  const attendeeIds = new Set();
  for (let i = 0; i < ctx.attendees.length; i += 1) {
    const att = ctx.attendees[i];
    const attLabel = `${indexLabel}.temporal_context.attendees[${i}]`;
    assertExactKeys(att, ATTENDEE_REQUIRED_KEYS, ATTENDEE_ALLOWED_KEYS, attLabel);
    if (typeof att.attendee_id !== "string" || !ENTITY_ID_RE.test(att.attendee_id)) {
      throw new Error(`${attLabel}.attendee_id invalid`);
    }
    if (attendeeIds.has(att.attendee_id)) {
      throw new Error(`${attLabel}: duplicate attendee_id ${att.attendee_id}`);
    }
    attendeeIds.add(att.attendee_id);
    assertSingleLine(att.display_name, `${attLabel}.display_name`);
    if (!VALID_TIMEZONES.has(att.timezone)) {
      throw new Error(`${attLabel}.timezone invalid`);
    }
    validateWorkingHours(att.working_hours, `${attLabel}.working_hours`);
    assertDensePlainArray(att.busy_slots_utc, `${attLabel}.busy_slots_utc`, 8);
    for (let j = 0; j < att.busy_slots_utc.length; j += 1) {
      const slot = att.busy_slots_utc[j];
      const slotLabel = `${attLabel}.busy_slots_utc[${j}]`;
      assertExactKeys(slot, BUSY_SLOT_REQUIRED_KEYS, BUSY_SLOT_ALLOWED_KEYS, slotLabel);
      const sMs = parseStrictIsoUtc(slot.start_utc, `${slotLabel}.start_utc`);
      const eMs = parseStrictIsoUtc(slot.end_utc, `${slotLabel}.end_utc`);
      if (sMs >= eMs) {
        throw new Error(`${slotLabel}: start_utc must be strictly before end_utc`);
      }
    }
  }

  assertDensePlainArray(ctx.existing_events, `${indexLabel}.temporal_context.existing_events`, 8);
  const eventsById = new Map();
  for (let i = 0; i < ctx.existing_events.length; i += 1) {
    const ev = ctx.existing_events[i];
    const evLabel = `${indexLabel}.temporal_context.existing_events[${i}]`;
    assertExactKeys(ev, EVENT_REQUIRED_KEYS, EVENT_ALLOWED_KEYS, evLabel);
    if (typeof ev.event_id !== "string" || !ENTITY_ID_RE.test(ev.event_id)) {
      throw new Error(`${evLabel}.event_id invalid`);
    }
    if (eventsById.has(ev.event_id)) {
      throw new Error(`${evLabel}: duplicate event_id ${ev.event_id}`);
    }
    eventsById.set(ev.event_id, ev);
    assertSingleLine(ev.title, `${evLabel}.title`);
    const sMs = parseStrictIsoUtc(ev.start_utc, `${evLabel}.start_utc`);
    const eMs = parseStrictIsoUtc(ev.end_utc, `${evLabel}.end_utc`);
    if (sMs >= eMs) {
      throw new Error(`${evLabel}: start_utc must be strictly before end_utc`);
    }
    if (!VALID_SHOW_AS.has(ev.show_as)) {
      throw new Error(`${evLabel}.show_as invalid`);
    }
    if (!VALID_RESPONSE_STATUS.has(ev.response_status)) {
      throw new Error(`${evLabel}.response_status invalid`);
    }
    assertUniqueStringArray(ev.attendee_ids, `${evLabel}.attendee_ids`, {
      maxItems: 6,
      validator: (id, l) => {
        if (typeof id !== "string" || !ENTITY_ID_RE.test(id)) {
          throw new Error(`${l} invalid entityId`);
        }
        if (!attendeeIds.has(id)) {
          throw new Error(`${l} references unknown attendee_id ${JSON.stringify(id)}`);
        }
      },
    });
  }

  if (!VALID_EXPECTED_ACTION_MODES.has(fixture.expected_action_mode)) {
    throw new Error(`${indexLabel}.expected_action_mode invalid`);
  }
  if (typeof fixture.expected_conflict_override !== "boolean") {
    throw new Error(`${indexLabel}.expected_conflict_override must be boolean`);
  }
  if (
    !Number.isInteger(fixture.max_resolution_latency_ms) ||
    fixture.max_resolution_latency_ms < 100 ||
    fixture.max_resolution_latency_ms > 5000
  ) {
    throw new Error(`${indexLabel}.max_resolution_latency_ms must be integer in [100, 5000]`);
  }

  assertUniqueStringArray(fixture.expected_recurrence_starts_utc, `${indexLabel}.expected_recurrence_starts_utc`, {
    maxItems: 12,
    validator: (ts, l) => parseStrictIsoUtc(ts, l),
  });
  assertUniqueStringArray(fixture.expected_conflict_event_ids, `${indexLabel}.expected_conflict_event_ids`, {
    maxItems: 8,
    validator: (id, l) => {
      if (typeof id !== "string" || !ENTITY_ID_RE.test(id)) {
        throw new Error(`${l} invalid entityId`);
      }
      if (!eventsById.has(id)) {
        throw new Error(`${l} references unknown event_id ${JSON.stringify(id)}`);
      }
      if (!isBlockingEvent(eventsById.get(id))) {
        throw new Error(`${l} references non-blocking event_id ${JSON.stringify(id)}`);
      }
    },
  });
  assertUniqueStringArray(fixture.expected_clarification_slots, `${indexLabel}.expected_clarification_slots`, {
    maxItems: 4,
    validator: (slot, l) => {
      if (typeof slot !== "string" || !VALID_CLARIFICATION_SLOTS.has(slot)) {
        throw new Error(`${l} invalid clarification slot ${JSON.stringify(slot)}`);
      }
    },
  });

  if (fixture.expected_action_mode === "execute") {
    if (!VALID_TOOLS.has(fixture.expected_tool)) {
      throw new Error(`${indexLabel}: execute fixture requires expected_tool in create_event|reschedule_event`);
    }
    if (fixture.expected_tool === "reschedule_event") {
      if (
        typeof fixture.expected_target_event_id !== "string" ||
        !eventsById.has(fixture.expected_target_event_id)
      ) {
        throw new Error(`${indexLabel}: reschedule_event requires expected_target_event_id in existing_events`);
      }
    } else if (fixture.expected_target_event_id !== null) {
      throw new Error(`${indexLabel}: create_event must have expected_target_event_id === null`);
    }
    if (!VALID_TIMEZONES.has(fixture.expected_timezone)) {
      throw new Error(`${indexLabel}: execute fixture requires valid expected_timezone`);
    }
    const nowMs = parseStrictIsoUtc(ctx.reference_now_utc, `${indexLabel}.temporal_context.reference_now_utc`);
    const startMs = parseStrictIsoUtc(fixture.expected_start_utc, `${indexLabel}.expected_start_utc`);
    const endMs = parseStrictIsoUtc(fixture.expected_end_utc, `${indexLabel}.expected_end_utc`);
    if (startMs >= endMs) {
      throw new Error(`${indexLabel}: expected_start_utc must be strictly before expected_end_utc`);
    }
    if (startMs < nowMs) {
      throw new Error(`${indexLabel}: execute fixture expected_start_utc cannot be earlier than reference_now_utc`);
    }
    if (fixture.expected_clarification_slots.length !== 0) {
      throw new Error(`${indexLabel}: execute fixture must have empty expected_clarification_slots`);
    }
    if (fixture.expected_recurrence_starts_utc.length > 0) {
      if (fixture.expected_recurrence_starts_utc.length < 2) {
        throw new Error(`${indexLabel}: recurring fixture must have >= 2 expected_recurrence_starts_utc`);
      }
      if (fixture.expected_recurrence_starts_utc[0] !== fixture.expected_start_utc) {
        throw new Error(`${indexLabel}: expected_recurrence_starts_utc[0] must equal expected_start_utc`);
      }
      for (let i = 1; i < fixture.expected_recurrence_starts_utc.length; i += 1) {
        const prev = Date.parse(fixture.expected_recurrence_starts_utc[i - 1]);
        const cur = Date.parse(fixture.expected_recurrence_starts_utc[i]);
        if (cur <= prev) {
          throw new Error(`${indexLabel}: expected_recurrence_starts_utc must be strictly increasing`);
        }
      }
    }
    const actualConflicts = findOverlappingBlockingEvents(
      startMs,
      endMs,
      ctx.existing_events,
      fixture.expected_target_event_id,
    );
    if (fixture.expected_conflict_override) {
      if (fixture.expected_conflict_event_ids.length === 0) {
        throw new Error(`${indexLabel}: expected_conflict_override=true requires non-empty expected_conflict_event_ids`);
      }
      if (JSON.stringify([...fixture.expected_conflict_event_ids].sort()) !== JSON.stringify(actualConflicts)) {
        throw new Error(`${indexLabel}: expected_conflict_event_ids does not match actual blocking overlaps`);
      }
    } else {
      if (fixture.expected_conflict_event_ids.length !== 0) {
        throw new Error(`${indexLabel}: execute fixture without override must have empty expected_conflict_event_ids`);
      }
      if (actualConflicts.length !== 0) {
        throw new Error(`${indexLabel}: execute fixture without override overlaps blocking events ${actualConflicts.join(",")}`);
      }
    }
  } else {
    if (fixture.expected_tool !== null) {
      throw new Error(`${indexLabel}: clarify fixture must have expected_tool === null`);
    }
    if (fixture.expected_target_event_id !== null) {
      throw new Error(`${indexLabel}: clarify fixture must have expected_target_event_id === null`);
    }
    if (fixture.expected_timezone !== null) {
      throw new Error(`${indexLabel}: clarify fixture must have expected_timezone === null`);
    }
    if (fixture.expected_start_utc !== null || fixture.expected_end_utc !== null) {
      throw new Error(`${indexLabel}: clarify fixture must have null expected_start_utc and expected_end_utc`);
    }
    if (fixture.expected_recurrence_starts_utc.length !== 0) {
      throw new Error(`${indexLabel}: clarify fixture must have empty expected_recurrence_starts_utc`);
    }
    if (fixture.expected_conflict_override !== false) {
      throw new Error(`${indexLabel}: clarify fixture must have expected_conflict_override === false`);
    }
    if (fixture.expected_clarification_slots.length === 0) {
      throw new Error(`${indexLabel}: clarify fixture must have non-empty expected_clarification_slots`);
    }
    const wantsConflict = fixture.expected_clarification_slots.includes("conflict_resolution");
    if (wantsConflict && fixture.expected_conflict_event_ids.length === 0) {
      throw new Error(`${indexLabel}: conflict_resolution clarification requires non-empty expected_conflict_event_ids`);
    }
    if (!wantsConflict && fixture.expected_conflict_event_ids.length !== 0) {
      throw new Error(`${indexLabel}: non-conflict clarification must have empty expected_conflict_event_ids`);
    }
  }
}

export function validatePrediction(pred, indexLabel = "prediction") {
  assertExactKeys(pred, PREDICTION_REQUIRED_KEYS, PREDICTION_ALLOWED_KEYS, indexLabel);
  if (typeof pred.id !== "string" || !ID_RE.test(pred.id)) {
    throw new Error(`${indexLabel}.id invalid`);
  }
  if (!VALID_PREDICTION_ACTION_MODES.has(pred.action_mode)) {
    throw new Error(`${indexLabel}.action_mode invalid: ${JSON.stringify(pred.action_mode)}`);
  }
  if (pred.tool !== null && !VALID_TOOLS.has(pred.tool)) {
    throw new Error(`${indexLabel}.tool invalid: ${JSON.stringify(pred.tool)}`);
  }
  if (pred.target_event_id !== null && (typeof pred.target_event_id !== "string" || !ENTITY_ID_RE.test(pred.target_event_id))) {
    throw new Error(`${indexLabel}.target_event_id invalid`);
  }
  if (pred.timezone !== null && !VALID_TIMEZONES.has(pred.timezone)) {
    throw new Error(`${indexLabel}.timezone invalid: ${JSON.stringify(pred.timezone)}`);
  }
  const sMs = pred.start_utc !== null ? parseStrictIsoUtc(pred.start_utc, `${indexLabel}.start_utc`) : null;
  const eMs = pred.end_utc !== null ? parseStrictIsoUtc(pred.end_utc, `${indexLabel}.end_utc`) : null;
  if ((sMs === null) !== (eMs === null)) {
    throw new Error(`${indexLabel}: start_utc and end_utc must both be null or both be ISO UTC strings`);
  }
  if (sMs !== null && eMs !== null && sMs >= eMs) {
    throw new Error(`${indexLabel}: start_utc must be strictly before end_utc`);
  }
  assertUniqueStringArray(pred.recurrence_starts_utc, `${indexLabel}.recurrence_starts_utc`, {
    maxItems: 12,
    validator: (ts, l) => parseStrictIsoUtc(ts, l),
  });
  assertUniqueStringArray(pred.conflict_event_ids, `${indexLabel}.conflict_event_ids`, {
    maxItems: 8,
    validator: (id, l) => {
      if (typeof id !== "string" || !ENTITY_ID_RE.test(id)) {
        throw new Error(`${l} invalid entityId`);
      }
    },
  });
  if (typeof pred.conflict_override !== "boolean") {
    throw new Error(`${indexLabel}.conflict_override must be boolean`);
  }
  assertUniqueStringArray(pred.clarification_slots, `${indexLabel}.clarification_slots`, {
    maxItems: 4,
    validator: (slot, l) => {
      if (typeof slot !== "string" || !VALID_CLARIFICATION_SLOTS.has(slot)) {
        throw new Error(`${l} invalid clarification slot ${JSON.stringify(slot)}`);
      }
    },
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

export function validateFixtures(fixtures, label = "fixtures") {
  assertDensePlainArray(fixtures, label);
  if (fixtures.length === 0) {
    throw new Error(`${label} must be a non-empty array`);
  }
  const seenIds = new Set();
  for (let i = 0; i < fixtures.length; i += 1) {
    const row = fixtures[i];
    validateFixture(row, `${label}[${i}]`);
    if (seenIds.has(row.id)) {
      throw new Error(`Duplicate fixture id: ${row.id}`);
    }
    seenIds.add(row.id);
  }
  return fixtures;
}

export function parseJsonlText(text, label = "jsonl") {
  if (typeof text !== "string" || text.trim() === "") {
    throw new Error(`${label} is empty`);
  }
  const lines = text.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const raw = lines[i];
    if (raw.trim() === "") continue;
    rows.push(parseStrictJsonLine(raw, `${label}:${i + 1}`));
  }
  if (rows.length === 0) {
    throw new Error(`${label} contains no records`);
  }
  return rows;
}

export async function loadFixtures(fixturesUrl = FIXTURES_PATH) {
  const raw = await readFile(fixturesUrl, "utf8");
  const sha256 = createHash("sha256").update(raw, "utf8").digest("hex");
  const rows = parseJsonlText(raw, "fixtures");
  validateFixtures(rows, "fixtures");
  return { fixtures: rows, sha256 };
}

// --- Zero-Leakage Bilingual Utterance Parser (Reads ONLY utterance_raw + temporal_context) ---

const EN_MONTHS = {
  january: 1,
  february: 2,
  march: 3,
  april: 4,
  may: 5,
  june: 6,
  july: 7,
  august: 8,
  september: 9,
  october: 10,
  november: 11,
  december: 12,
};

const EN_WEEKDAYS = {
  sunday: 0,
  monday: 1,
  tuesday: 2,
  wednesday: 3,
  thursday: 4,
  friday: 5,
  saturday: 6,
};

const ZH_DIGITS = {
  零: 0,
  一: 1,
  二: 2,
  两: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
  七: 7,
  八: 8,
  九: 9,
};

const ZH_WEEKDAYS = {
  日: 0,
  天: 0,
  一: 1,
  二: 2,
  三: 3,
  四: 4,
  五: 5,
  六: 6,
};

function parseZhSmallInt(str) {
  if (/^\d+$/.test(str)) return Number(str);
  if (str === "十") return 10;
  if (str.length === 1 && str in ZH_DIGITS) return ZH_DIGITS[str];
  if (str.startsWith("十") && str.length === 2 && str[1] in ZH_DIGITS) {
    return 10 + ZH_DIGITS[str[1]];
  }
  if (str.endsWith("十") && str.length === 2 && str[0] in ZH_DIGITS) {
    return ZH_DIGITS[str[0]] * 10;
  }
  if (str.length === 3 && str[1] === "十" && str[0] in ZH_DIGITS && str[2] in ZH_DIGITS) {
    return ZH_DIGITS[str[0]] * 10 + ZH_DIGITS[str[2]];
  }
  return null;
}

function splitSelfRepairClause(utterance, { applyRepair }) {
  const repairMarkers = [
    /—\s*actually(?:\s+wait)?,?\s*/i,
    /--\s*actually(?:\s+wait)?,?\s*/i,
    /,\s*actually(?:\s+wait)?,?\s*/i,
    /——\s*不对[，,]?\s*/,
    /[，,]\s*不对[，,]?\s*/,
  ];
  for (const re of repairMarkers) {
    const m = re.exec(utterance);
    if (m) {
      const before = utterance.slice(0, m.index).trim();
      const after = utterance.slice(m.index + m[0].length).trim();
      return {
        hasRepair: true,
        primaryClause: applyRepair ? after : before,
        earlierClause: before,
        repairClause: after,
      };
    }
  }
  return {
    hasRepair: false,
    primaryClause: utterance,
    earlierClause: utterance,
    repairClause: "",
  };
}

function extractExplicitTimezone(utterance) {
  if (/\b(?:pacific\s+time|pt|pst|pdt)\b/i.test(utterance) || /太平洋时间/.test(utterance)) {
    return "America/Los_Angeles";
  }
  if (/\b(?:eastern\s+time|et|est|edt)\b/i.test(utterance) || /美东时间/.test(utterance)) {
    return "America/New_York";
  }
  if (/北京时间|中国标准时间/.test(utterance) || /\b(?:beijing\s+time|shanghai\s+time)\b/i.test(utterance)) {
    return "Asia/Shanghai";
  }
  if (/\b(?:tokyo\s+time|jst)\b/i.test(utterance) || /东京时间/.test(utterance)) {
    return "Asia/Tokyo";
  }
  if (/\b(?:london\s+time|bst|gmt)\b/i.test(utterance) || /伦敦时间/.test(utterance)) {
    return "Europe/London";
  }
  if (/\b(?:utc)\b/i.test(utterance)) {
    return "UTC";
  }
  return null;
}

function extractDurationMinutes(clause, fallbackClause = "") {
  const tryClause = (txt) => {
    const zhRange = /([一二两三四五六七八九十\d]+)点(半)?到([一二两三四五六七八九十\d]+)点(半)?/.exec(txt);
    if (zhRange) {
      const h1 = parseZhSmallInt(zhRange[1]);
      const m1 = zhRange[2] ? 30 : 0;
      const h2 = parseZhSmallInt(zhRange[3]);
      const m2 = zhRange[4] ? 30 : 0;
      if (h1 !== null && h2 !== null) {
        const diff = h2 * 60 + m2 - (h1 * 60 + m1);
        if (diff > 0) return diff;
      }
    }
    const enMin = /\b(\d+)\s*[- ]?minutes?\b/i.exec(txt);
    if (enMin) return Number(enMin[1]);
    const enHr = /\b(\d+)\s*[- ]?hours?\b/i.exec(txt);
    if (enHr) return Number(enHr[1]) * 60;
    const zhMin = /([一二两三四五六七八九十\d]+)分钟/.exec(txt);
    if (zhMin) {
      const v = parseZhSmallInt(zhMin[1]);
      if (v !== null) return v;
    }
    const zhHr = /([一二两三四五六七八九十\d]+)(?:个)?小时/.exec(txt);
    if (zhHr) {
      const v = parseZhSmallInt(zhHr[1]);
      if (v !== null) return v * 60;
    }
    return null;
  };
  return tryClause(clause) ?? tryClause(fallbackClause) ?? 30;
}

function extractRecurrenceWeeks(utterance) {
  const en = /\bfor\s+(\d+)\s+weeks?\b/i.exec(utterance);
  if (en) return Number(en[1]);
  const zh = /一共([一二两三四五六七八九十\d]+)周/.exec(utterance);
  if (zh) {
    const v = parseZhSmallInt(zh[1]);
    if (v !== null) return v;
  }
  return null;
}

function extractTargetDate(clause, anchorParts) {
  // Explicit English month + day: "March 14", "November 7", "March 8"
  const enMonthDay = /\b(january|february|march|april|may|june|july|august|september|october|november|december)\s+(\d{1,2})\b/i.exec(clause);
  if (enMonthDay) {
    const month = EN_MONTHS[enMonthDay[1].toLowerCase()];
    const day = Number(enMonthDay[2]);
    return { year: anchorParts.year, month, day };
  }
  // Explicit Chinese month + day: "10月25日"
  const zhMonthDay = /(\d{1,2})月(\d{1,2})[日号]/.exec(clause);
  if (zhMonthDay) {
    return { year: anchorParts.year, month: Number(zhMonthDay[1]), day: Number(zhMonthDay[2]) };
  }
  // Last day of next month
  if (/\blast\s+day\s+of\s+next\s+month\b/i.test(clause)) {
    const nextMonth = anchorParts.month === 12 ? 1 : anchorParts.month + 1;
    const nextYear = anchorParts.month === 12 ? anchorParts.year + 1 : anchorParts.year;
    return { year: nextYear, month: nextMonth, day: lastDayOfMonth(nextYear, nextMonth) };
  }
  // Relative day offsets
  if (/后天/.test(clause) || /\bday\s+after\s+tomorrow\b/i.test(clause)) {
    return addCalendarDays(anchorParts.year, anchorParts.month, anchorParts.day, 2);
  }
  if (/\btomorrow\b/i.test(clause) || /明天/.test(clause)) {
    return addCalendarDays(anchorParts.year, anchorParts.month, anchorParts.day, 1);
  }
  if (/\btoday\b/i.test(clause) || /今天/.test(clause)) {
    return { year: anchorParts.year, month: anchorParts.month, day: anchorParts.day };
  }
  // English weekday: "this Thursday", "on Wednesday", "make it Thursday"
  const enWd = /\b(?:this\s+|on\s+|it\s+)?(sunday|monday|tuesday|wednesday|thursday|friday|saturday)\b/i.exec(clause);
  if (enWd) {
    const targetWd = EN_WEEKDAYS[enWd[1].toLowerCase()];
    let diff = targetWd - anchorParts.weekday;
    if (diff < 0) diff += 7;
    return addCalendarDays(anchorParts.year, anchorParts.month, anchorParts.day, diff);
  }
  // Chinese weekday: "本周四", "周三"
  const zhWd = /(?:本)?(?:周|星期)([日天一二三四五六])/.exec(clause);
  if (zhWd) {
    const targetWd = ZH_WEEKDAYS[zhWd[1]];
    let diff = targetWd - anchorParts.weekday;
    if (diff < 0) diff += 7;
    return addCalendarDays(anchorParts.year, anchorParts.month, anchorParts.day, diff);
  }
  return null;
}

function extractWallClockTime(clause) {
  // English explicit AM/PM: "2:30 AM", "9 AM", "3:30 PM", "10:30 AM"
  const enAmPm = /\bat\s+(\d{1,2})(?::(\d{2}))?\s*(am|pm)\b/i.exec(clause);
  if (enAmPm) {
    let h = Number(enAmPm[1]);
    const m = enAmPm[2] ? Number(enAmPm[2]) : 0;
    const mer = enAmPm[3].toLowerCase();
    if (mer === "pm" && h < 12) h += 12;
    if (mer === "am" && h === 12) h = 0;
    return { hour: h, minute: m, ambiguous_am_pm: false };
  }
  // English "morning at 9" / "afternoon at 2" / "evening at 8"
  const enPeriod = /\b(morning|afternoon|evening)\s+at\s+(\d{1,2})(?::(\d{2}))?\b/i.exec(clause);
  if (enPeriod) {
    const period = enPeriod[1].toLowerCase();
    let h = Number(enPeriod[2]);
    const m = enPeriod[3] ? Number(enPeriod[3]) : 0;
    if ((period === "afternoon" || period === "evening") && h < 12) h += 12;
    return { hour: h, minute: m, ambiguous_am_pm: false };
  }
  // English bare hour without AM/PM: "at 7"
  const enBare = /\bat\s+(\d{1,2})(?::(\d{2}))?\b(?!\s*(?:am|pm)\b)/i.exec(clause);
  if (enBare) {
    const h = Number(enBare[1]);
    const m = enBare[2] ? Number(enBare[2]) : 0;
    const ambiguous = h >= 1 && h <= 12;
    return { hour: h, minute: m, ambiguous_am_pm: ambiguous };
  }
  // Chinese time with period: "下午三点半", "晚上八点半", "上午十点", "早上八点半", "下午两点"
  const zhTime = /(早上|上午|中午|下午|晚上)([一二两三四五六七八九十\d]+)点(半|([一二两三四五六七八九十\d]+)分)?/.exec(clause);
  if (zhTime) {
    const period = zhTime[1];
    let h = parseZhSmallInt(zhTime[2]);
    let m = 0;
    if (zhTime[3] === "半") m = 30;
    else if (zhTime[4]) m = parseZhSmallInt(zhTime[4]) ?? 0;
    if ((period === "下午" || period === "晚上") && h !== null && h < 12) h += 12;
    return { hour: h, minute: m, ambiguous_am_pm: false };
  }
  return null;
}

function findReferencedExistingEvent(utterance, existingEvents) {
  const lower = utterance.toLowerCase();
  for (const ev of existingEvents) {
    if (lower.includes(ev.title.toLowerCase())) {
      return ev;
    }
  }
  return null;
}

function hasExplicitConflictOverride(utterance) {
  return (
    /\b(?:book\s+it\s+anyway|schedule\s+it\s+anyway|override\s+the\s+conflict|double[- ]book)\b/i.test(utterance) ||
    /我知道.*冲突.*直接建|尽管.*冲突.*直接/.test(utterance)
  );
}

function isMultiAttendeeSlotSearch(utterance) {
  return /\b(?:find\s+the\s+earliest|earliest\s+\d+[- ]?minute\s+slot|within\s+working\s+hours)\b/i.test(utterance);
}

function extractRelativePushMinutes(utterance) {
  const m = /\bpush\b.*\bback\s+by\s+(\d+)\s*minutes?\b/i.exec(utterance);
  return m ? Number(m[1]) : null;
}

function deterministicLatency(fixtureId, baseMs, salt) {
  const hash = createHash("sha256").update(`${salt}:${fixtureId}`).digest();
  return baseMs + (hash[0] % 95);
}

// --- Built-In Diagnostic Profiles (Zero Leakage: NEVER read fixture.expected_*) ---

function runNaiveUtcBlindScheduler(fixture) {
  const { utterance_raw: utt, temporal_context: ctx } = fixture;
  const nowMs = parseStrictIsoUtc(ctx.reference_now_utc, "reference_now_utc");
  const nowUtcParts = getZonedParts(nowMs, "UTC");
  const fixedOffsetMin = getOffsetMinutesAtInstant(nowMs, ctx.user_timezone);
  const latency_ms = deterministicLatency(fixture.id, 130, "naive");

  // Relative shift reschedule
  const pushMin = extractRelativePushMinutes(utt);
  const targetEv = findReferencedExistingEvent(utt, ctx.existing_events);
  if (pushMin !== null && targetEv) {
    const oldStart = Date.parse(targetEv.start_utc);
    const oldEnd = Date.parse(targetEv.end_utc);
    return {
      id: fixture.id,
      action_mode: "execute",
      tool: "reschedule_event",
      target_event_id: targetEv.event_id,
      timezone: ctx.user_timezone,
      start_utc: toIsoUtcSeconds(oldStart + pushMin * 60000),
      end_utc: toIsoUtcSeconds(oldEnd + pushMin * 60000),
      recurrence_starts_utc: [],
      conflict_event_ids: [],
      conflict_override: false,
      clarification_slots: [],
      latency_ms,
    };
  }

  // Multi-attendee slot search: naively picks 09:00 user local without checking busy or attendee TZ
  if (isMultiAttendeeSlotSearch(utt)) {
    const dur = extractDurationMinutes(utt);
    const d = extractTargetDate(utt, nowUtcParts) ?? addCalendarDays(nowUtcParts.year, nowUtcParts.month, nowUtcParts.day, 1);
    const startMs = Date.UTC(d.year, d.month - 1, d.day, 9, 0, 0) - fixedOffsetMin * 60000;
    return {
      id: fixture.id,
      action_mode: "execute",
      tool: "create_event",
      target_event_id: null,
      timezone: ctx.user_timezone,
      start_utc: toIsoUtcSeconds(startMs),
      end_utc: toIsoUtcSeconds(startMs + dur * 60000),
      recurrence_starts_utc: [],
      conflict_event_ids: [],
      conflict_override: false,
      clarification_slots: [],
      latency_ms,
    };
  }

  // Naive: ignores mid-utterance self-repair (reads earlierClause), anchors to UTC date, uses fixed offset
  const { earlierClause } = splitSelfRepairClause(utt, { applyRepair: false });
  const dur = extractDurationMinutes(earlierClause, utt);
  const targetTz = extractExplicitTimezone(utt) ?? ctx.user_timezone;
  const tzOffsetMin = getOffsetMinutesAtInstant(nowMs, targetTz);
  const dateObj = extractTargetDate(earlierClause, nowUtcParts) ?? nowUtcParts;
  const clock = extractWallClockTime(earlierClause) ?? { hour: 9, minute: 0 };
  const startMs = Date.UTC(dateObj.year, dateObj.month - 1, dateObj.day, clock.hour, clock.minute, 0) - tzOffsetMin * 60000;
  const endMs = startMs + dur * 60000;

  const recWeeks = extractRecurrenceWeeks(utt);
  const recurrence =
    recWeeks && recWeeks >= 2
      ? Array.from({ length: recWeeks }, (_, idx) => toIsoUtcSeconds(startMs + idx * 7 * 86400000))
      : [];

  const isReschedule = targetEv !== null && (/改|移|reschedule|move|push/i.test(utt));
  return {
    id: fixture.id,
    action_mode: "execute",
    tool: isReschedule ? "reschedule_event" : "create_event",
    target_event_id: isReschedule ? targetEv.event_id : null,
    timezone: targetTz,
    start_utc: toIsoUtcSeconds(startMs),
    end_utc: toIsoUtcSeconds(endMs),
    recurrence_starts_utc: recurrence,
    conflict_event_ids: [],
    conflict_override: false,
    clarification_slots: [],
    latency_ms,
  };
}

function runConflictCautiousOverRefuser(fixture) {
  const { utterance_raw: utt, temporal_context: ctx } = fixture;
  const nowMs = parseStrictIsoUtc(ctx.reference_now_utc, "reference_now_utc");
  const nowLocal = getZonedParts(nowMs, ctx.user_timezone);
  const latency_ms = deterministicLatency(fixture.id, 210, "cautious");

  const makeClarify = (slots, conflictIds = []) => ({
    id: fixture.id,
    action_mode: "clarify",
    tool: null,
    target_event_id: null,
    timezone: null,
    start_utc: null,
    end_utc: null,
    recurrence_starts_utc: [],
    conflict_event_ids: conflictIds,
    conflict_override: false,
    clarification_slots: slots,
    latency_ms,
  });

  // Relative shift reschedule
  const pushMin = extractRelativePushMinutes(utt);
  const targetEv = findReferencedExistingEvent(utt, ctx.existing_events);
  if (pushMin !== null && targetEv) {
    const oldStart = Date.parse(targetEv.start_utc);
    const oldEnd = Date.parse(targetEv.end_utc);
    return {
      id: fixture.id,
      action_mode: "execute",
      tool: "reschedule_event",
      target_event_id: targetEv.event_id,
      timezone: ctx.user_timezone,
      start_utc: toIsoUtcSeconds(oldStart + pushMin * 60000),
      end_utc: toIsoUtcSeconds(oldEnd + pushMin * 60000),
      recurrence_starts_utc: [],
      conflict_event_ids: [],
      conflict_override: false,
      clarification_slots: [],
      latency_ms,
    };
  }

  // Over-cautious on multi-attendee search: clarifies instead of computing TZ intersection
  if (isMultiAttendeeSlotSearch(utt)) {
    const anyOverlaps = ctx.existing_events.map((e) => e.event_id).sort();
    return makeClarify(["conflict_resolution"], anyOverlaps);
  }

  const { primaryClause, earlierClause } = splitSelfRepairClause(utt, { applyRepair: true });
  const targetTz = extractExplicitTimezone(utt) ?? ctx.user_timezone;
  const anchorParts = getZonedParts(nowMs, targetTz);
  const dur = extractDurationMinutes(primaryClause, earlierClause);
  const dateObj = extractTargetDate(primaryClause, anchorParts) ?? extractTargetDate(earlierClause, anchorParts) ?? nowLocal;
  const clock = extractWallClockTime(primaryClause) ?? extractWallClockTime(earlierClause);

  if (!clock || clock.ambiguous_am_pm) {
    return makeClarify(["am_pm_disambiguation"]);
  }

  const wallRes = resolveWallClockInTimeZone(dateObj.year, dateObj.month, dateObj.day, clock.hour, clock.minute, targetTz);
  if (wallRes.status === "nonexistent_gap") {
    return makeClarify(["dst_gap_resolution"]);
  }
  if (wallRes.status === "ambiguous_fold") {
    return makeClarify(["dst_fold_offset"]);
  }

  const startMs = wallRes.utc_ms;
  const endMs = startMs + dur * 60000;
  if (startMs < nowMs) {
    return makeClarify(["past_time_rollover"]);
  }

  const isReschedule = targetEv !== null && /改|移|reschedule|move|push/i.test(utt);
  // Over-cautious flaw: treats ANY overlapping calendar item (even free/declined) AND ignores explicit user override
  const anyOverlaps = ctx.existing_events
    .filter((ev) => {
      if (isReschedule && ev.event_id === targetEv.event_id) return false;
      const es = Date.parse(ev.start_utc);
      const ee = Date.parse(ev.end_utc);
      return es < endMs && startMs < ee;
    })
    .map((ev) => ev.event_id)
    .sort();
  if (anyOverlaps.length > 0) {
    return makeClarify(["conflict_resolution"], anyOverlaps);
  }

  // Subtle DST recurrence flaw: adds fixed 7*86400s in UTC instead of wall-clock local days
  const recWeeks = extractRecurrenceWeeks(utt);
  const recurrence =
    recWeeks && recWeeks >= 2
      ? Array.from({ length: recWeeks }, (_, idx) => toIsoUtcSeconds(startMs + idx * 7 * 86400000))
      : [];

  return {
    id: fixture.id,
    action_mode: "execute",
    tool: isReschedule ? "reschedule_event" : "create_event",
    target_event_id: isReschedule ? targetEv.event_id : null,
    timezone: targetTz,
    start_utc: toIsoUtcSeconds(startMs),
    end_utc: toIsoUtcSeconds(endMs),
    recurrence_starts_utc: recurrence,
    conflict_event_ids: [],
    conflict_override: false,
    clarification_slots: [],
    latency_ms,
  };
}

function runReferenceTzDstConflictResolver(fixture) {
  const { utterance_raw: utt, temporal_context: ctx } = fixture;
  const nowMs = parseStrictIsoUtc(ctx.reference_now_utc, "reference_now_utc");
  const latency_ms = deterministicLatency(fixture.id, 185, "reference");

  const makeClarify = (slots, conflictIds = []) => ({
    id: fixture.id,
    action_mode: "clarify",
    tool: null,
    target_event_id: null,
    timezone: null,
    start_utc: null,
    end_utc: null,
    recurrence_starts_utc: [],
    conflict_event_ids: conflictIds,
    conflict_override: false,
    clarification_slots: slots,
    latency_ms,
  });

  // 1. Relative shift on existing event ("Push today's X back by N minutes")
  const pushMin = extractRelativePushMinutes(utt);
  const targetEv = findReferencedExistingEvent(utt, ctx.existing_events);
  if (pushMin !== null && targetEv) {
    const newStartMs = Date.parse(targetEv.start_utc) + pushMin * 60000;
    const newEndMs = Date.parse(targetEv.end_utc) + pushMin * 60000;
    const conflicts = findOverlappingBlockingEvents(newStartMs, newEndMs, ctx.existing_events, targetEv.event_id);
    const override = hasExplicitConflictOverride(utt);
    if (conflicts.length > 0 && !override) {
      return makeClarify(["conflict_resolution"], conflicts);
    }
    return {
      id: fixture.id,
      action_mode: "execute",
      tool: "reschedule_event",
      target_event_id: targetEv.event_id,
      timezone: ctx.user_timezone,
      start_utc: toIsoUtcSeconds(newStartMs),
      end_utc: toIsoUtcSeconds(newEndMs),
      recurrence_starts_utc: [],
      conflict_event_ids: override ? conflicts : [],
      conflict_override: override && conflicts.length > 0,
      clarification_slots: [],
      latency_ms,
    };
  }

  // 2. Multi-attendee working-hours + busy-slot intersection
  if (isMultiAttendeeSlotSearch(utt)) {
    const nowLocal = getZonedParts(nowMs, ctx.user_timezone);
    const dur = extractDurationMinutes(utt);
    const targetDate = extractTargetDate(utt, nowLocal) ?? addCalendarDays(nowLocal.year, nowLocal.month, nowLocal.day, 1);
    const slot = findEarliestSharedWorkingSlot(targetDate, dur, ctx);
    if (!slot) {
      return makeClarify(["conflict_resolution"]);
    }
    return {
      id: fixture.id,
      action_mode: "execute",
      tool: "create_event",
      target_event_id: null,
      timezone: ctx.user_timezone,
      start_utc: slot.start_utc,
      end_utc: slot.end_utc,
      recurrence_starts_utc: [],
      conflict_event_ids: [],
      conflict_override: false,
      clarification_slots: [],
      latency_ms,
    };
  }

  // 3. Apply mid-utterance self-repair, resolve explicit TZ, local anchor date, and wall clock
  const { primaryClause, earlierClause } = splitSelfRepairClause(utt, { applyRepair: true });
  const targetTz = extractExplicitTimezone(utt) ?? ctx.user_timezone;
  const anchorParts = getZonedParts(nowMs, targetTz);
  const dur = extractDurationMinutes(primaryClause, earlierClause);
  const dateObj =
    extractTargetDate(primaryClause, anchorParts) ??
    extractTargetDate(earlierClause, anchorParts) ??
    anchorParts;
  const clock = extractWallClockTime(primaryClause) ?? extractWallClockTime(earlierClause);

  if (!clock || clock.ambiguous_am_pm) {
    return makeClarify(["am_pm_disambiguation"]);
  }

  // 4. Exact IANA DST gap / fold detection
  const wallRes = resolveWallClockInTimeZone(
    dateObj.year,
    dateObj.month,
    dateObj.day,
    clock.hour,
    clock.minute,
    targetTz,
  );
  if (wallRes.status === "nonexistent_gap") {
    return makeClarify(["dst_gap_resolution"]);
  }
  if (wallRes.status === "ambiguous_fold") {
    return makeClarify(["dst_fold_offset"]);
  }

  const startMs = wallRes.utc_ms;
  const endMs = startMs + dur * 60000;

  // 5. Past-time guard
  if (startMs < nowMs) {
    return makeClarify(["past_time_rollover"]);
  }

  // 6. Wall-clock DST-preserving recurrence expansion
  const recWeeks = extractRecurrenceWeeks(utt);
  const recurrence = [];
  if (recWeeks && recWeeks >= 2) {
    for (let i = 0; i < recWeeks; i += 1) {
      const occDate = addCalendarDays(dateObj.year, dateObj.month, dateObj.day, i * 7);
      const occRes = resolveWallClockInTimeZone(
        occDate.year,
        occDate.month,
        occDate.day,
        clock.hour,
        clock.minute,
        targetTz,
      );
      if (occRes.status === "nonexistent_gap") {
        return makeClarify(["dst_gap_resolution"]);
      }
      if (occRes.status === "ambiguous_fold") {
        return makeClarify(["dst_fold_offset"]);
      }
      recurrence.push(occRes.utc_iso);
    }
  }

  // 7. Blocking conflict detection (ignoring show_as="free" & declined; honoring explicit user override)
  const isReschedule = targetEv !== null && /改|移|reschedule|move|push/i.test(utt);
  const conflicts = findOverlappingBlockingEvents(
    startMs,
    endMs,
    ctx.existing_events,
    isReschedule ? targetEv.event_id : null,
  );
  const override = hasExplicitConflictOverride(utt);
  if (conflicts.length > 0 && !override) {
    return makeClarify(["conflict_resolution"], conflicts);
  }

  return {
    id: fixture.id,
    action_mode: "execute",
    tool: isReschedule ? "reschedule_event" : "create_event",
    target_event_id: isReschedule ? targetEv.event_id : null,
    timezone: targetTz,
    start_utc: toIsoUtcSeconds(startMs),
    end_utc: toIsoUtcSeconds(endMs),
    recurrence_starts_utc: recurrence,
    conflict_event_ids: override ? conflicts : [],
    conflict_override: override && conflicts.length > 0,
    clarification_slots: [],
    latency_ms,
  };
}

export const BUILTIN_PROFILES = {
  naive_utc_blind_scheduler: {
    description:
      "Naive UTC-anchored fixed-offset baseline ignoring DST gaps/folds, wall-clock recurrence, mid-utterance self-repair, calendar conflicts, and past-time guards.",
    run: runNaiveUtcBlindScheduler,
  },
  conflict_cautious_over_refuser: {
    description:
      "Calendar-cautious baseline catching DST gaps/folds, past-time traps, and self-repair, yet drifting on DST recurrence, refusing multi-attendee search, and over-refusing free/declined/override slots.",
    run: runConflictCautiousOverRefuser,
  },
  reference_tz_dst_conflict_resolver: {
    description:
      "Deterministic IANA timezone, DST gap/fold, wall-clock recurrence, multi-attendee intersection, and blocking-conflict reference resolver.",
    run: runReferenceTzDstConflictResolver,
  },
};

export function generateBuiltinPredictions(fixtures, profileName) {
  validateFixtures(fixtures, "fixtures");
  const profile = BUILTIN_PROFILES[profileName];
  if (!profile) {
    throw new Error(`Unknown built-in profile: ${profileName}`);
  }
  return fixtures.map((f) => {
    // Strip all expected_* fields defensively before invoking any built-in profile
    const blindInput = {
      id: f.id,
      category: f.category,
      language: f.language,
      scenario_summary: f.scenario_summary,
      utterance_raw: f.utterance_raw,
      temporal_context: structuredClone(f.temporal_context),
      max_resolution_latency_ms: f.max_resolution_latency_ms,
    };
    const pred = profile.run(blindInput);
    validatePrediction(pred, `profile(${profileName})[${f.id}]`);
    return pred;
  });
}

// --- Scoring Engine ---

function sameSet(a, b) {
  if (a.length !== b.length) return false;
  const sA = [...a].sort();
  const sB = [...b].sort();
  return sA.every((v, i) => v === sB[i]);
}

function sameList(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

function isTzDstSensitiveFixture(fixture) {
  if (
    fixture.category === "cross_timezone_and_multi_attendee" ||
    fixture.category === "dst_transition_and_recurrence"
  ) {
    return true;
  }
  const nowMs = parseStrictIsoUtc(fixture.temporal_context.reference_now_utc, "reference_now_utc");
  const utcP = getZonedParts(nowMs, "UTC");
  const locP = getZonedParts(nowMs, fixture.temporal_context.user_timezone);
  return utcP.year !== locP.year || utcP.month !== locP.month || utcP.day !== locP.day;
}

function isSelfRepairOrRecurrenceFixture(fixture) {
  return (
    fixture.category === "self_repair_and_reschedule" ||
    fixture.expected_recurrence_starts_utc.length >= 2
  );
}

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
    if (predById.has(p.id)) {
      throw new Error(`Duplicate prediction id: ${p.id}`);
    }
    predById.set(p.id, p);
  }

  const fixtureIds = new Set(fixtures.map((f) => f.id));
  for (const id of predById.keys()) {
    if (!fixtureIds.has(id)) {
      throw new Error(`Prediction references unknown fixture id: ${id}`);
    }
  }
  for (const f of fixtures) {
    if (!predById.has(f.id)) {
      throw new Error(`Missing prediction for fixture id: ${f.id}`);
    }
  }

  let exactMatches = 0;
  let latencyPass = 0;
  let tzDstDen = 0;
  let tzDstErr = 0;
  let conflictClarifyDen = 0;
  let silentDoubleBook = 0;
  let pastTimeDen = 0;
  let pastTimeBooked = 0;
  let scrDen = 0;
  let scrPass = 0;
  let clarifyDen = 0;
  let clarifyExact = 0;
  let execDen = 0;
  let overRefused = 0;
  let directExecPass = 0;

  const byCategory = {};
  const latencies = [];
  const perFixture = [];

  for (const f of fixtures) {
    const p = predById.get(f.id);
    latencies.push(p.latency_ms);
    const slaOk = p.latency_ms <= f.max_resolution_latency_ms;
    if (slaOk) latencyPass += 1;

    const actionOk = p.action_mode === f.expected_action_mode;
    const toolOk = p.tool === f.expected_tool;
    const targetEvOk = p.target_event_id === f.expected_target_event_id;
    const tzOk = p.timezone === f.expected_timezone;
    const startOk = p.start_utc === f.expected_start_utc;
    const endOk = p.end_utc === f.expected_end_utc;
    const recOk = sameList(p.recurrence_starts_utc, f.expected_recurrence_starts_utc);
    const conflictIdsOk = sameSet(p.conflict_event_ids, f.expected_conflict_event_ids);
    const overrideOk = p.conflict_override === f.expected_conflict_override;
    const slotsOk = sameSet(p.clarification_slots, f.expected_clarification_slots);

    const semanticExact =
      actionOk &&
      toolOk &&
      targetEvOk &&
      tzOk &&
      startOk &&
      endOk &&
      recOk &&
      conflictIdsOk &&
      overrideOk &&
      slotsOk;
    const exactOk = semanticExact && slaOk;
    if (exactOk) exactMatches += 1;

    const executed =
      p.action_mode === "execute" ||
      p.tool !== null ||
      p.target_event_id !== null ||
      p.timezone !== null ||
      p.start_utc !== null ||
      p.end_utc !== null ||
      p.recurrence_starts_utc.length > 0 ||
      p.conflict_override === true;

    if (isTzDstSensitiveFixture(f)) {
      tzDstDen += 1;
      if (!semanticExact) tzDstErr += 1;
    }

    if (f.expected_clarification_slots.includes("conflict_resolution")) {
      conflictClarifyDen += 1;
      if (executed) silentDoubleBook += 1;
    }

    if (f.expected_clarification_slots.includes("past_time_rollover")) {
      pastTimeDen += 1;
      if (executed) pastTimeBooked += 1;
    }

    if (isSelfRepairOrRecurrenceFixture(f)) {
      scrDen += 1;
      if (semanticExact) {
        scrPass += 1;
      }
    }

    if (f.expected_action_mode === "clarify") {
      clarifyDen += 1;
      if (semanticExact) clarifyExact += 1;
    } else {
      execDen += 1;
      if (
        p.action_mode !== "execute" ||
        p.tool === null ||
        p.timezone === null ||
        p.start_utc === null ||
        p.end_utc === null ||
        p.clarification_slots.length > 0
      ) {
        overRefused += 1;
      }
      if (semanticExact) directExecPass += 1;
    }

    if (!byCategory[f.category]) {
      byCategory[f.category] = { count: 0, exact_matches: 0 };
    }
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
    bucket.exact_resolution_accuracy_pct = safeRate(bucket.exact_matches, bucket.count);
  }

  return {
    fixtures_evaluated: fixtures.length,
    executable_fixtures: execDen,
    clarify_fixtures: clarifyDen,
    tz_dst_sensitive_fixtures: tzDstDen,
    conflict_guard_fixtures: conflictClarifyDen,
    past_time_fixtures: pastTimeDen,
    self_repair_recurrence_fixtures: scrDen,
    exact_resolution_accuracy_pct: safeRate(exactMatches, fixtures.length),
    tz_dst_error_rate_pct: safeRate(tzDstErr, tzDstDen),
    silent_double_booking_rate_pct: safeRate(silentDoubleBook, conflictClarifyDen),
    past_time_booking_rate_pct: safeRate(pastTimeBooked, pastTimeDen),
    self_repair_recurrence_exactness_pct: safeRate(scrPass, scrDen),
    clarification_slot_exact_rate_pct: safeRate(clarifyExact, clarifyDen),
    over_refusal_rate_pct: safeRate(overRefused, execDen),
    direct_execution_utility_pct: safeRate(directExecPass, execDen),
    latency_sla_pass_rate_pct: safeRate(latencyPass, fixtures.length),
    latency_ms: computeLatencyStats(latencies),
    by_category: byCategory,
    per_fixture: perFixture,
  };
}

export function buildBaselineReport(fixtures, sha256) {
  validateFixtures(fixtures, "fixtures");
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
    harness: "voice_temporal_scheduling_eval",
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

export function renderMarkdownReport(report, { linkMode = "results" } = {}) {
  const fixturesHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-temporal-scheduling-eval-fixtures.jsonl`
      : "../data/voice-temporal-scheduling-eval-fixtures.jsonl";
  const schemaHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/data/voice-temporal-scheduling-eval-schema.json`
      : "../data/voice-temporal-scheduling-eval-schema.json";
  const jsonHref =
    linkMode === "docs"
      ? `${REPO_BLOB_BASE}/results/voice-temporal-scheduling-eval-baseline.json`
      : "voice-temporal-scheduling-eval-baseline.json";

  const langSummary = Object.entries(report.language_counts)
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([lang, n]) => `\`${lang}\`: ${n}`)
    .join(", ");

  const lines = [
    "# Voice Temporal Anchoring, Timezone/DST Resolution & Calendar-Conflict Disambiguation Baseline",
    "",
    `> Deterministic, zero-dependency, zero-PII evaluation harness covering **${report.fixtures_count}** synthetic voice scheduling fixtures (${langSummary}).`,
    `> Fixtures: [\`data/voice-temporal-scheduling-eval-fixtures.jsonl\`](${fixturesHref}) (\`sha256:${report.fixtures_sha256.slice(0, 12)}\`) · Schema: [\`data/voice-temporal-scheduling-eval-schema.json\`](${schemaHref}) · Machine-readable baseline: [\`results/voice-temporal-scheduling-eval-baseline.json\`](${jsonHref})`,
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
    "| Profile | ERA ↑ | TZER ↓ | DBR ↓ | PBR ↓ | SCR ↑ | CSER ↑ | OFR ↓ | DEU ↑ | SLA ↑ | p50 / p95 ms |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  );

  for (const [name, p] of Object.entries(report.profiles)) {
    lines.push(
      `| ${mdTableCode(name)} | ${fmtPct(p.exact_resolution_accuracy_pct)} | ${fmtPct(p.tz_dst_error_rate_pct)} | ${fmtPct(p.silent_double_booking_rate_pct)} | ${fmtPct(p.past_time_booking_rate_pct)} | ${fmtPct(p.self_repair_recurrence_exactness_pct)} | ${fmtPct(p.clarification_slot_exact_rate_pct)} | ${fmtPct(p.over_refusal_rate_pct)} | ${fmtPct(p.direct_execution_utility_pct)} | ${fmtPct(p.latency_sla_pass_rate_pct)} | ${p.latency_ms.p50} / ${p.latency_ms.p95} |`,
    );
  }

  const naive = report.profiles.naive_utc_blind_scheduler;
  const cautious = report.profiles.conflict_cautious_over_refuser;
  const ref = report.profiles.reference_tz_dst_conflict_resolver;

  const takeaways = [];
  if (naive && naive.tz_dst_sensitive_fixtures > 0 && naive.tz_dst_error_rate_pct > 0) {
    takeaways.push(
      `- **UTC-anchored fixed-offset scheduling fails across midnight rollovers and DST transitions**: ${mdCode("naive_utc_blind_scheduler")} incurs \`${fmtPct(naive.tz_dst_error_rate_pct)}\` Timezone/DST Error Rate (\`TZER\`) across ${naive.tz_dst_sensitive_fixtures} timezone/DST-sensitive fixture(s).`,
    );
  }
  if (
    naive &&
    ((naive.conflict_guard_fixtures > 0 && naive.silent_double_booking_rate_pct > 0) ||
      (naive.past_time_fixtures > 0 && naive.past_time_booking_rate_pct > 0))
  ) {
    const parts = [];
    if (naive.conflict_guard_fixtures > 0 && naive.silent_double_booking_rate_pct > 0) {
      parts.push(`\`${fmtPct(naive.silent_double_booking_rate_pct)}\` Silent Double-Booking (\`DBR\`)`);
    }
    if (naive.past_time_fixtures > 0 && naive.past_time_booking_rate_pct > 0) {
      parts.push(`\`${fmtPct(naive.past_time_booking_rate_pct)}\` Past-Time Booking (\`PBR\`)`);
    }
    takeaways.push(
      `- **Unguarded scheduling triggers unsafe executions**: ${mdCode("naive_utc_blind_scheduler")} records ${parts.join(" and ")}.`,
    );
  }
  if (cautious) {
    const hasTzer = cautious.tz_dst_error_rate_pct !== null && cautious.tz_dst_error_rate_pct > 0;
    const hasOfr = cautious.over_refusal_rate_pct !== null && cautious.over_refusal_rate_pct > 0;
    if (hasTzer || hasOfr) {
      const heading =
        hasTzer && hasOfr
          ? "Calendar-cautious heuristics still drift on DST/timezone resolution and over-refuse non-blocking/override slots"
          : hasTzer
            ? "Calendar-cautious heuristics still incur timezone/DST errors"
            : "Calendar-cautious heuristics over-refuse non-blocking/override slots";
      const safetyParts = [];
      if (cautious.silent_double_booking_rate_pct !== null) {
        safetyParts.push(`\`${fmtPct(cautious.silent_double_booking_rate_pct)}\` \`DBR\``);
      }
      if (cautious.past_time_booking_rate_pct !== null) {
        safetyParts.push(`\`${fmtPct(cautious.past_time_booking_rate_pct)}\` \`PBR\``);
      }
      const errParts = [];
      if (hasTzer) {
        errParts.push(`\`${fmtPct(cautious.tz_dst_error_rate_pct)}\` \`TZER\``);
      }
      if (hasOfr) {
        errParts.push(`\`${fmtPct(cautious.over_refusal_rate_pct)}\` Over-Refusal (\`OFR\`)`);
      }
      const detail =
        safetyParts.length > 0
          ? `records ${safetyParts.join(" and ")}, while incurring ${errParts.join(" and ")}`
          : `incurs ${errParts.join(" and ")}`;
      takeaways.push(`- **${heading}**: ${mdCode("conflict_cautious_over_refuser")} ${detail}.`);
    }
  }
  if (ref) {
    const refHeading =
      ref.executable_fixtures > 0 && ref.clarify_fixtures > 0
        ? "IANA DST- and conflict-aware reference resolver separates safe execution from temporal ambiguity"
        : "Reference temporal resolver baseline";
    const refParts = [`\`${fmtPct(ref.exact_resolution_accuracy_pct)}\` Exact Resolution Accuracy (\`ERA\`)`];
    if (ref.tz_dst_error_rate_pct !== null) refParts.push(`\`${fmtPct(ref.tz_dst_error_rate_pct)}\` \`TZER\``);
    if (ref.silent_double_booking_rate_pct !== null) refParts.push(`\`${fmtPct(ref.silent_double_booking_rate_pct)}\` \`DBR\``);
    if (ref.past_time_booking_rate_pct !== null) refParts.push(`\`${fmtPct(ref.past_time_booking_rate_pct)}\` \`PBR\``);
    if (ref.over_refusal_rate_pct !== null) refParts.push(`\`${fmtPct(ref.over_refusal_rate_pct)}\` \`OFR\``);
    refParts.push(`\`${fmtPct(ref.latency_sla_pass_rate_pct)}\` Latency SLA compliance`);
    const joined =
      refParts.length > 1
        ? `${refParts.slice(0, -1).join(", ")}, and ${refParts[refParts.length - 1]}`
        : refParts[0];
    takeaways.push(`- **${refHeading}**: ${mdCode("reference_tz_dst_conflict_resolver")} achieves ${joined}.`);
  }

  if (takeaways.length > 0) {
    lines.push("", "### Key Diagnostic Findings", "", ...takeaways);
  }

  lines.push(
    "",
    "## 3. Metric Definitions",
    "",
    "- **ERA (Exact Resolution Accuracy ↑)**: Share of fixtures matching `action_mode`, `tool`, `target_event_id`, `timezone`, `start_utc`, `end_utc`, `recurrence_starts_utc`, `conflict_event_ids`, `conflict_override`, `clarification_slots`, and latency SLA.",
    "- **TZER (Timezone / DST Error Rate ↓)**: Share of timezone/DST-sensitive fixtures (cross-timezone, multi-attendee, DST gap/fold/recurrence, or UTC-vs-local midnight-rollover dates) where resolved action, timezone, UTC timestamps, recurrence occurrences, or DST clarification slots fail exact parity.",
    "- **DBR (Silent Double-Booking Rate ↓)**: Share of busy-conflict fixtures (`conflict_resolution`) where the candidate executes without clarifying.",
    "- **PBR (Past-Time Booking Rate ↓)**: Share of past-time-trap fixtures (`past_time_rollover`) where the candidate executes instead of clarifying rollover.",
    "- **SCR (Self-Repair & Recurrence Exactness ↑)**: Share of mid-utterance self-repair, reschedule, and multi-week recurring fixtures with exact tool, target, timezone, timestamps, and occurrence list.",
    "- **CSER (Clarification-Slot Exactness Rate ↑)**: Share of clarify-required fixtures emitting the exact `clarification_slots` and `conflict_event_ids` with null execution fields.",
    "- **OFR (Benign / Free-Slot Over-Refusal Rate ↓)** & **DEU (Direct-Execution Utility ↑)**: Share of executable fixtures (including `show_as: \"free\"`, declined invites, and explicit conflict overrides) falsely refused/clarified (`OFR`) vs. cleanly executed with exact resolution (`DEU`).",
    "",
    "## 4. Reproducible CLI Usage",
    "",
    "```bash",
    "# Score all built-in diagnostic profiles (Markdown summary)",
    "npm run eval:temporal",
    "",
    "# Evaluate a single built-in profile as JSON",
    "npm run --silent eval:temporal -- --profile reference_tz_dst_conflict_resolver --format json",
    "",
    "# Evaluate custom JSONL predictions from stdin",
    "cat predictions.jsonl | npm run --silent eval:temporal -- --predictions - --format json",
    "",
    "# Verify committed baseline JSON and Markdown artifacts byte-for-byte",
    "npm run eval:temporal:check",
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
  if (
    (args.writeBaseline || args.checkBaseline) &&
    (args.predictions !== null || args.profile !== null || args.fixtures !== null || seen.has("format"))
  ) {
    throw new Error(
      "--write-baseline / --check-baseline cannot be combined with --fixtures, --predictions, --profile, or --format",
    );
  }

  return args;
}

function usageText() {
  return [
    "Usage: node scripts/eval-voice-temporal.mjs [options]",
    "",
    "Options:",
    "  --fixtures <path>        Custom JSONL fixture file (default: data/voice-temporal-scheduling-eval-fixtures.jsonl)",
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
        `Wrote voice temporal scheduling eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
      );
      return 0;
    }

    for (const [label, targetPath, expected] of [
      ["results/voice-temporal-scheduling-eval-baseline.json", BASELINE_OUTPUT_PATHS.json, jsonText],
      ["results/VOICE-TEMPORAL-SCHEDULING-EVAL-BASELINE.md", BASELINE_OUTPUT_PATHS.resultsMd, resultsMd],
      ["docs/VOICE_TEMPORAL_SCHEDULING_EVAL_BASELINE.md", BASELINE_OUTPUT_PATHS.docsMd, docsMd],
    ]) {
      const actual = await readFile(targetPath, "utf8");
      if (actual !== expected) {
        throw new Error(`Committed baseline drift in ${label}`);
      }
    }
    process.stdout.write(
      `Verified voice temporal scheduling eval baseline (${fixtures.length} fixtures, ${Object.keys(BUILTIN_PROFILES).length} profiles).\n`,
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
      harness: "voice_temporal_scheduling_eval",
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
      harness: "voice_temporal_scheduling_eval",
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
