import { pathToFileURL } from "node:url";

import { classifyCodeLicense, classifyDataLicense } from "./analyze-coverage.mjs";
import { loadRows, loadSchema, schemaFields } from "./data.mjs";

const DEFAULT_FIELDS = [
  "name", "primary_focus", "audio_input", "audio_output", "multi_turn", "tool_use",
  "goal_completion", "computer_or_browser_action", "meeting_or_long_form", "real_time", "public_data",
];
const FORMATS = new Set(["markdown", "json", "jsonl", "csv"]);
const CODE_LICENSE_BUCKETS = ["permissive_osi", "custom_or_restricted", "not_stated"];
const DATA_LICENSE_BUCKETS = ["permissive_open", "non_commercial_or_restricted", "varies_or_other"];
const CODE_LICENSE_SET = new Set(CODE_LICENSE_BUCKETS);
const DATA_LICENSE_SET = new Set(DATA_LICENSE_BUCKETS);
const SEARCH_FIELDS = ["id", "name", "primary_focus", "evidence_notes", "code_license", "data_license", "languages"];
const FORBIDDEN_FIELDS = new Set(["__proto__", "constructor", "prototype"]);
const MAX_LIMIT = 10000;

function nextValue(argv, index, flag) {
  if (index + 1 >= argv.length || argv[index + 1] === undefined) {
    throw new Error(`Missing value for ${flag}`);
  }
  return argv[index + 1];
}

function parseLimit(raw) {
  const value = typeof raw === "number" ? raw : typeof raw === "string" && /^[1-9]\d*$/.test(raw) ? Number(raw) : NaN;
  if (!Number.isSafeInteger(value) || value < 1 || value > MAX_LIMIT) {
    throw new Error(`--limit must be an integer between 1 and ${MAX_LIMIT}`);
  }
  return value;
}

function parseSearch(raw) {
  if (typeof raw !== "string" || raw.trim() === "") throw new Error("--search must use non-empty text");
  return raw.toLowerCase();
}

function parseAllowlisted(raw, allowlist, buckets, flag) {
  if (typeof raw !== "string" || !allowlist.has(raw)) {
    throw new Error(`${flag} must be one of: ${buckets.join(", ")}`);
  }
  return raw;
}

export function parseArgs(argv) {
  const options = {
    format: "markdown",
    fields: [...DEFAULT_FIELDS],
    where: [],
    whereIn: [],
    whereNot: [],
    search: [],
    codeLicense: null,
    dataLicense: null,
    sort: "name",
    desc: false,
    limit: null,
    count: false,
  };

  for (let index = 0; index < argv.length; index += 1) {
    const argument = argv[index];
    if (argument === "--help" || argument === "-h") options.help = true;
    else if (argument === "--format") options.format = nextValue(argv, index++, argument);
    else if (argument === "--fields") options.fields = nextValue(argv, index++, argument).split(",").filter(Boolean);
    else if (argument === "--where") options.where.push(nextValue(argv, index++, argument));
    else if (argument === "--where-in") options.whereIn.push(nextValue(argv, index++, argument));
    else if (argument === "--where-not") options.whereNot.push(nextValue(argv, index++, argument));
    else if (argument === "--search") options.search.push(nextValue(argv, index++, argument));
    else if (argument === "--code-license") options.codeLicense = nextValue(argv, index++, argument);
    else if (argument === "--data-license") options.dataLicense = nextValue(argv, index++, argument);
    else if (argument === "--sort") options.sort = nextValue(argv, index++, argument);
    else if (argument === "--desc") options.desc = true;
    else if (argument === "--limit") options.limit = nextValue(argv, index++, argument);
    else if (argument === "--count") options.count = true;
    else throw new Error(`Unknown argument: ${argument}`);
  }

  if (!options.help) {
    if (!FORMATS.has(options.format)) throw new Error("--format must be markdown, json, jsonl, or csv");
    if (!Array.isArray(options.fields) || options.fields.length === 0) {
      throw new Error("--fields must contain at least one field");
    }
    if (!options.sort) throw new Error("--sort must be a non-empty field name");
    for (const term of options.search) parseSearch(term);
    if (options.codeLicense !== null) {
      options.codeLicense = parseAllowlisted(options.codeLicense, CODE_LICENSE_SET, CODE_LICENSE_BUCKETS, "--code-license");
    }
    if (options.dataLicense !== null) {
      options.dataLicense = parseAllowlisted(options.dataLicense, DATA_LICENSE_SET, DATA_LICENSE_BUCKETS, "--data-license");
    }
    if (options.limit !== null) options.limit = parseLimit(options.limit);
  }
  return options;
}

function parseFilter(value, flag = "--where") {
  const separator = typeof value === "string" ? value.indexOf("=") : -1;
  if (separator < 1) throw new Error(`${flag} must use field=value`);
  const field = value.slice(0, separator);
  const expected = value.slice(separator + 1);
  if (!expected) throw new Error(`${flag} must use a non-empty value`);
  return { field, expected: expected === "null" ? null : expected };
}

function parseWhereIn(value) {
  const separator = typeof value === "string" ? value.indexOf("=") : -1;
  if (separator < 1) throw new Error("--where-in must use field=v1,v2,...");
  const field = value.slice(0, separator);
  const rawList = value.slice(separator + 1);
  if (!rawList) throw new Error("--where-in must use a non-empty value list");
  const items = rawList.split(",");
  if (items.some((item) => item === "")) throw new Error("--where-in must not contain empty values");
  return { field, values: new Set(items.map((item) => (item === "null" ? null : item))) };
}

function assertFields(schema, fields) {
  const known = new Set(schemaFields(schema).filter((field) => !FORBIDDEN_FIELDS.has(field)));
  for (const field of fields) {
    if (typeof field !== "string" || FORBIDDEN_FIELDS.has(field) || !known.has(field)) {
      throw new Error(`Unknown field: ${field}`);
    }
  }
}

function ownValue(row, field) {
  return row !== null && typeof row === "object" && Object.hasOwn(row, field) ? row[field] : undefined;
}

function display(value) {
  return value === null || value === undefined ? "" : String(value);
}

function markdown(rows, fields) {
  const escape = (value) => display(value).replaceAll("\\", "\\\\").replaceAll("|", "\\|").replace(/[\r\n]+/g, " ");
  const header = `| ${fields.join(" | ")} |`;
  const divider = `| ${fields.map(() => "---").join(" | ")} |`;
  return [header, divider, ...rows.map((row) => `| ${fields.map((field) => escape(ownValue(row, field))).join(" | ")} |`)].join("\n");
}

function csv(rows, fields) {
  const escape = (value) => {
    let text = display(value);
    if (/^[\u0000-\u0020]*[=+\-@]/.test(text) || /^[\t\r]/.test(text)) text = `'${text}`;
    return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
  };
  return [fields.join(","), ...rows.map((row) => fields.map((field) => escape(ownValue(row, field))).join(","))].join("\n");
}

function buildCountSummary(filtered, total) {
  const byCode = Object.fromEntries(CODE_LICENSE_BUCKETS.map((bucket) => [bucket, 0]));
  const byData = Object.fromEntries(DATA_LICENSE_BUCKETS.map((bucket) => [bucket, 0]));
  for (const row of filtered) {
    const codeBucket = classifyCodeLicense(ownValue(row, "code_license"));
    byCode[codeBucket] = (Object.hasOwn(byCode, codeBucket) ? byCode[codeBucket] : 0) + 1;
    const dataBucket = classifyDataLicense(ownValue(row, "data_license"));
    byData[dataBucket] = (Object.hasOwn(byData, dataBucket) ? byData[dataBucket] : 0) + 1;
  }
  return { matched: filtered.length, total, by_code_license: byCode, by_data_license: byData };
}

function formatCountSummary(summary, format) {
  if (format === "json") return JSON.stringify(summary, null, 2);
  if (format === "jsonl") return JSON.stringify(summary);
  const summaryRows = [
    { metric: "matched", count: summary.matched },
    { metric: "total", count: summary.total },
    ...Object.entries(summary.by_code_license).map(([bucket, count]) => ({ metric: `code_license:${bucket}`, count })),
    ...Object.entries(summary.by_data_license).map(([bucket, count]) => ({ metric: `data_license:${bucket}`, count })),
  ];
  return format === "csv" ? csv(summaryRows, ["metric", "count"]) : markdown(summaryRows, ["metric", "count"]);
}

function rowMatchesWhereIn(row, { field, values }) {
  const cell = ownValue(row, field);
  if (cell === undefined) return false;
  return cell === null ? values.has(null) : values.has(String(cell));
}

function rowMatchesSearch(row, needle) {
  for (const field of SEARCH_FIELDS) {
    const value = ownValue(row, field);
    if (value === null || value === undefined) continue;
    const text = Array.isArray(value) ? value.join(" ") : String(value);
    if (text.toLowerCase().includes(needle)) return true;
  }
  return false;
}

export function runQuery(rows, options, schema) {
  const format = options.format ?? "markdown";
  if (!FORMATS.has(format)) throw new Error("--format must be markdown, json, jsonl, or csv");
  if (!Array.isArray(options.fields) || options.fields.length === 0) {
    throw new Error("--fields must contain at least one field");
  }
  const sort = options.sort ?? "name";
  const filters = (options.where ?? []).map((value) => parseFilter(value, "--where"));
  const whereInFilters = (options.whereIn ?? []).map(parseWhereIn);
  const whereNotFilters = (options.whereNot ?? []).map((value) => parseFilter(value, "--where-not"));
  const searchTerms = (options.search ?? []).map(parseSearch);
  const codeLicense = options.codeLicense == null ? null : parseAllowlisted(options.codeLicense, CODE_LICENSE_SET, CODE_LICENSE_BUCKETS, "--code-license");
  const dataLicense = options.dataLicense == null ? null : parseAllowlisted(options.dataLicense, DATA_LICENSE_SET, DATA_LICENSE_BUCKETS, "--data-license");
  const limit = options.limit == null ? null : parseLimit(options.limit);

  assertFields(schema, [
    ...options.fields,
    sort,
    ...filters.map(({ field }) => field),
    ...whereInFilters.map(({ field }) => field),
    ...whereNotFilters.map(({ field }) => field),
  ]);

  const filtered = rows.filter(
    (row) =>
      filters.every(({ field, expected }) => ownValue(row, field) === expected) &&
      whereInFilters.every((filter) => rowMatchesWhereIn(row, filter)) &&
      whereNotFilters.every(({ field, expected }) => ownValue(row, field) !== expected) &&
      searchTerms.every((term) => rowMatchesSearch(row, term)) &&
      (codeLicense === null || classifyCodeLicense(ownValue(row, "code_license")) === codeLicense) &&
      (dataLicense === null || classifyDataLicense(ownValue(row, "data_license")) === dataLicense),
  );

  const dir = options.desc ? -1 : 1;
  filtered.sort((left, right) => {
    const primary = display(ownValue(left, sort)).localeCompare(display(ownValue(right, sort)));
    if (primary !== 0) return primary * dir;
    return display(ownValue(left, "id")).localeCompare(display(ownValue(right, "id")));
  });

  if (options.count) return formatCountSummary(buildCountSummary(filtered, rows.length), format);

  const outputRows = limit === null ? filtered : filtered.slice(0, limit);
  const project = (row) => {
    const projected = Object.create(null);
    for (const field of options.fields) projected[field] = ownValue(row, field);
    return projected;
  };
  if (format === "json") return JSON.stringify(outputRows.map(project), null, 2);
  if (format === "jsonl") return outputRows.map((row) => JSON.stringify(project(row))).join("\n");
  if (format === "csv") return csv(outputRows, options.fields);
  return markdown(outputRows, options.fields);
}

export function help() {
  return `Query the Voice Agent Benchmark Landscape without installing dependencies.

Usage:
  npm run --silent query -- [options]

Use --silent when piping or saving output so npm does not prepend script logs.

Options:
  --where field=value           Exact-match filter; repeat to combine filters
  --where-in field=v1,v2,...    Match any comma-separated value; repeatable
  --where-not field=value       Exclude matching rows; repeatable
  --search text                 Case-insensitive substring search across text fields; repeatable
  --code-license bucket         permissive_osi, custom_or_restricted, or not_stated
  --data-license bucket         permissive_open, non_commercial_or_restricted, or varies_or_other
  --fields a,b,c                Output fields
  --sort field                  Sort field (default: name; ties broken by id)
  --desc                        Reverse sort order
  --limit n                     Maximum rows to return (1..${MAX_LIMIT})
  --count                       Output match count and license breakdown summary
  --format format               markdown, json, jsonl, or csv
  -h, --help                    Show this help

Examples:
  npm run --silent query -- --where audio_input=yes --where tool_use=yes
  npm run --silent query -- --where meeting_or_long_form=yes --fields name,github_url,huggingface_url
  npm run --silent query -- --where computer_or_browser_action=yes --format json
  npm run --silent query -- --where audio_input=yes --where-in tool_use=yes,partial --code-license permissive_osi
  npm run --silent query -- --search meeting --where-not audio_input=no --sort name --desc --limit 5
  npm run --silent query -- --where audio_input=yes --data-license permissive_open --count --format json`;
}

async function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.help) {
    console.log(help());
    return;
  }
  const [rows, schema] = await Promise.all([loadRows(), loadSchema()]);
  console.log(runQuery(rows, options, schema));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((error) => {
    console.error(error.message);
    process.exitCode = 1;
  });
}
