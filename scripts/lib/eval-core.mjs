import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath } from "node:url";

const VALID_UNICODE_FORMS = new Set(["NFC", "NFD", "NFKC", "NFKD"]);
const ZERO_WIDTH_RE = /[\u00AD\u034F\u061C\u180E\u200B-\u200F\u202A-\u202E\u2060-\u206F\uFEFF]/g;

function toFsPath(filePath) {
  return filePath instanceof URL ? fileURLToPath(filePath) : String(filePath);
}

/**
 * Parse JSON Lines text into an array of values with 1-based line diagnostics.
 */
export function parseJsonl(rawText) {
  const text = String(rawText ?? "");
  if (text.trim() === "") return [];
  const lines = text.replace(/\r\n/g, "\n").split("\n");
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (trimmed === "") continue;
    try {
      rows.push(JSON.parse(trimmed));
    } catch (error) {
      throw new Error(`Invalid JSON on line ${i + 1}: ${error.message}`);
    }
  }
  return rows;
}

/**
 * Read and parse a UTF-8 JSONL file from disk.
 */
export async function readJsonl(filePath) {
  const raw = await readFile(toFsPath(filePath), "utf8");
  return parseJsonl(raw);
}

/**
 * Normalize text using a validated Unicode normalization form (default: NFC).
 */
export function normalizeUnicode(text, form = "NFC") {
  if (!VALID_UNICODE_FORMS.has(form)) {
    throw new Error(`Unsupported Unicode normalization form: ${form}`);
  }
  return String(text ?? "").normalize(form);
}

/**
 * Remove zero-width, soft-hyphen, BOM, and invisible bidi formatting code points.
 */
export function stripZeroWidth(text) {
  return String(text ?? "").replace(ZERO_WIDTH_RE, "");
}

function sortKeysDeep(value) {
  if (Array.isArray(value)) {
    return value.map(sortKeysDeep);
  }
  if (value !== null && typeof value === "object") {
    const sorted = Object.create(null);
    const keys = Object.keys(value).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
    for (const key of keys) {
      if (value[key] !== undefined) {
        sorted[key] = sortKeysDeep(value[key]);
      }
    }
    return sorted;
  }
  return value;
}

/**
 * Deterministic canonical JSON serialization with recursively sorted object keys.
 */
export function canonicalJson(value, indent = 0) {
  const normalized = sortKeysDeep(value);
  return indent > 0 ? JSON.stringify(normalized, null, indent) : JSON.stringify(normalized);
}

/**
 * Compute lowercase SHA-256 hex digest (optionally truncated to prefixLength).
 */
export function sha256Hex(input, prefixLength = null) {
  const hash = createHash("sha256");
  if (typeof input === "string") {
    hash.update(input, "utf8");
  } else if (Buffer.isBuffer(input) || input instanceof Uint8Array) {
    hash.update(input);
  } else {
    hash.update(String(input ?? ""), "utf8");
  }
  const hex = hash.digest("hex");
  if (prefixLength !== null && prefixLength !== undefined) {
    if (!Number.isInteger(prefixLength) || prefixLength <= 0 || prefixLength > 64) {
      throw new Error(`Invalid SHA-256 prefixLength: ${prefixLength}`);
    }
    return hex.slice(0, prefixLength);
  }
  return hex;
}

function escapeTableCell(value) {
  return String(value ?? "")
    .replace(/\r?\n/g, " ")
    .replace(/\|/g, "\\|")
    .trim();
}

function alignmentMarker(align) {
  if (align === "right") return "---:";
  if (align === "center") return ":---:";
  if (align === "left") return ":---";
  return "---";
}

/**
 * Render a deterministic GitHub-Flavored Markdown table.
 */
export function renderMarkdownTable(headers, rows, alignments = []) {
  if (!Array.isArray(headers) || headers.length === 0) {
    throw new Error("renderMarkdownTable requires a non-empty headers array");
  }
  const colCount = headers.length;
  const headerLine = `| ${headers.map(escapeTableCell).join(" | ")} |`;
  const sepLine = `| ${headers.map((_, i) => alignmentMarker(alignments[i])).join(" | ")} |`;
  const bodyLines = rows.map((row) => {
    const cells = Array.from({ length: colCount }, (_, i) => escapeTableCell(row[i] ?? ""));
    return `| ${cells.join(" | ")} |`;
  });
  return [headerLine, sepLine, ...bodyLines].join("\n");
}

/**
 * Write an artifact deterministically or verify byte-for-byte parity with disk.
 */
export async function writeOrCheckArtifact(filePath, expectedContent, { write = false, check = false } = {}) {
  if (write && check) {
    throw new Error("writeOrCheckArtifact cannot enable both write and check");
  }
  const resolved = toFsPath(filePath);
  const content = String(expectedContent);
  const expectedSha256 = sha256Hex(content);

  if (write) {
    await mkdir(dirname(resolved), { recursive: true });
    await writeFile(resolved, content, "utf8");
    return { ok: true, status: "written", path: resolved, expectedSha256, actualSha256: expectedSha256 };
  }

  let actual;
  try {
    actual = await readFile(resolved, "utf8");
  } catch (error) {
    if (error?.code === "ENOENT") {
      return { ok: false, status: "missing", path: resolved, expectedSha256, actualSha256: null };
    }
    throw error;
  }

  const actualSha256 = sha256Hex(actual);
  const matches = actual === content;
  return { ok: matches, status: matches ? "match" : "mismatch", path: resolved, expectedSha256, actualSha256 };
}

/**
 * Strictly parse CLI flags with duplicate, enum, missing-value, and conflict validation.
 */
export function parseCliFlags(argv, spec = {}) {
  const flagDefs = spec.flags ?? {};
  const conflicts = spec.conflicts ?? [];
  const allowPositionals = Boolean(spec.allowPositionals);

  const values = Object.create(null);
  for (const [name, def] of Object.entries(flagDefs)) {
    values[name] = def.default !== undefined ? def.default : def.type === "boolean" ? false : null;
  }
  const seen = new Set();
  const positionals = [];

  for (let i = 0; i < argv.length; i += 1) {
    const token = argv[i];
    if (!token.startsWith("--") || token === "--") {
      if (!allowPositionals) throw new Error(`Unexpected positional argument: ${token}`);
      positionals.push(token);
      continue;
    }
    const eqIndex = token.indexOf("=");
    const rawName = eqIndex === -1 ? token.slice(2) : token.slice(2, eqIndex);
    const inlineValue = eqIndex === -1 ? null : token.slice(eqIndex + 1);
    if (!Object.hasOwn(flagDefs, rawName)) throw new Error(`Unknown flag: --${rawName}`);
    const def = flagDefs[rawName];
    if (seen.has(rawName) && !def.multiple) throw new Error(`Duplicate flag: --${rawName}`);
    seen.add(rawName);

    if (def.type === "boolean") {
      if (inlineValue !== null) throw new Error(`Boolean flag --${rawName} does not accept a value`);
      values[rawName] = true;
    } else {
      let val = inlineValue;
      if (val === null) {
        if (i + 1 >= argv.length || argv[i + 1].startsWith("--")) {
          throw new Error(`Missing value for flag: --${rawName}`);
        }
        i += 1;
        val = argv[i];
      }
      if (def.values && !def.values.includes(val)) {
        throw new Error(`Invalid value "${val}" for --${rawName} (expected: ${def.values.join(", ")})`);
      }
      values[rawName] = def.multiple ? [...(values[rawName] ?? []), val] : val;
    }
  }

  for (const pair of conflicts) {
    if (pair.every((name) => seen.has(name))) {
      throw new Error(`Conflicting flags: ${pair.map((n) => `--${n}`).join(" and ")}`);
    }
  }

  return { flags: values, positionals, seen };
}
