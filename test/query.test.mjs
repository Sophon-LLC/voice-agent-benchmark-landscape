import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";

import { loadRows, loadSchema } from "../scripts/data.mjs";
import { help, parseArgs, runQuery } from "../scripts/query.mjs";

const rows = [
  { name: "Meeting", audio_input: "yes", tool_use: "no", meeting_or_long_form: "yes", github_url: null },
  { name: "Agent", audio_input: "yes", tool_use: "yes", meeting_or_long_form: "no", github_url: "https://example.com/agent" },
];
const schema = {
  properties: Object.fromEntries(["name", "audio_input", "tool_use", "meeting_or_long_form", "github_url"].map((field) => [field, {}])),
};

test("combines repeated exact-match filters", () => {
  const options = parseArgs(["--where", "audio_input=yes", "--where", "tool_use=yes", "--fields", "name,tool_use"]);
  assert.match(runQuery(rows, options, schema), /\| Agent \| yes \|/);
  assert.doesNotMatch(runQuery(rows, options, schema), /Meeting/);
});

test("supports null URL filters and JSON output", () => {
  const options = parseArgs(["--where", "github_url=null", "--fields", "name,github_url", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(rows, options, schema)), [{ name: "Meeting", github_url: null }]);
});

test("escapes markdown cell delimiters", () => {
  const options = parseArgs(["--fields", "name"]);
  assert.match(runQuery([{ name: "A | B" }], options, schema), /A \\| B/);
});

test("rejects unknown fields and malformed filters", () => {
  const unknown = parseArgs(["--fields", "missing"]);
  assert.throws(() => runQuery(rows, unknown, schema), /Unknown field: missing/);
  const malformed = parseArgs(["--where", "audio_input", "--fields", "name"]);
  assert.throws(() => runQuery(rows, malformed, schema), /field=value/);
});

test("uses the schema contract even when the dataset is empty", () => {
  const options = parseArgs(["--fields", "name"]);
  assert.equal(runQuery([], options, schema), "| name |\n| --- |");
});

test("emits JSONL in explicit sort order", () => {
  const options = parseArgs(["--fields", "name", "--format", "jsonl", "--sort", "name"]);
  assert.equal(runQuery(rows, options, schema), '{"name":"Agent"}\n{"name":"Meeting"}');
});

test("quotes CSV record separators and neutralizes spreadsheet formulas", () => {
  const options = parseArgs(["--fields", "name", "--format", "csv"]);
  const cases = [
    ["A,B", 'name\n"A,B"'],
    ['A"B', 'name\n"A""B"'],
    ["A\nB", 'name\n"A\nB"'],
    ["A\rB", 'name\n"A\rB"'],
    ["=HYPERLINK(\"https://example.com\")", 'name\n"\'=HYPERLINK(""https://example.com"")"'],
    ["  =1+1", "name\n'  =1+1"],
    ["\t@SUM(1,1)", 'name\n"\'\t@SUM(1,1)"'],
    ["\u001b-1+1", "name\n'\u001b-1+1"],
  ];
  for (const [name, expected] of cases) assert.equal(runQuery([{ name }], options, schema), expected);
});

const richRows = [
  {
    id: "alpha-bench",
    name: "Alpha Bench",
    primary_focus: "Spoken tool calling with regex (a+)+$ literal test",
    audio_input: "yes",
    tool_use: "yes",
    meeting_or_long_form: "no",
    code_license: "MIT",
    data_license: "CC-BY-4.0",
    github_url: "https://github.com/example/alpha",
    evidence_notes: "Covers multilingual voice tools",
    languages: ["en", "zh"],
  },
  {
    id: "beta-bench",
    name: "Beta Bench",
    primary_focus: "Partial tool execution in meetings",
    audio_input: "yes",
    tool_use: "partial",
    meeting_or_long_form: "yes",
    code_license: "CC-BY-NC-4.0",
    data_license: "CC-BY-NC-4.0",
    github_url: null,
    evidence_notes: "Non-commercial dataset with meeting audio",
    languages: "en, es-MX",
  },
  {
    id: "gamma-bench",
    name: "Gamma Bench",
    primary_focus: "Speech QA without tools",
    audio_input: "yes",
    tool_use: "no",
    meeting_or_long_form: "no",
    code_license: "not stated",
    data_license: "not stated",
    github_url: "https://github.com/example/gamma",
    evidence_notes: "Single-turn QA",
    languages: "en",
  },
  {
    id: "delta-bench",
    name: "Delta Bench",
    primary_focus: "Transcript-only meeting summarization",
    audio_input: "no",
    tool_use: "no",
    meeting_or_long_form: "yes",
    code_license: "Apache-2.0",
    data_license: "varies",
    github_url: "https://github.com/example/delta",
    evidence_notes: "Aggregated corpus with varied licenses",
    languages: "de",
  },
];

const richSchema = {
  properties: Object.fromEntries(
    [
      "id",
      "name",
      "primary_focus",
      "audio_input",
      "tool_use",
      "meeting_or_long_form",
      "code_license",
      "data_license",
      "github_url",
      "evidence_notes",
      "languages",
    ].map((field) => [field, {}]),
  ),
};

test("supports repeatable --where-in filters including null values and rejects invalid lists", () => {
  const options = parseArgs([
    "--where-in",
    "tool_use=yes,partial",
    "--where-in",
    "github_url=null,https://github.com/example/alpha",
    "--fields",
    "id,tool_use",
    "--format",
    "json",
  ]);
  assert.deepEqual(JSON.parse(runQuery(richRows, options, richSchema)), [
    { id: "alpha-bench", tool_use: "yes" },
    { id: "beta-bench", tool_use: "partial" },
  ]);

  assert.throws(
    () => runQuery(richRows, parseArgs(["--where-in", "tool_use=", "--fields", "id"]), richSchema),
    /non-empty value list/,
  );
  assert.throws(
    () => runQuery(richRows, parseArgs(["--where-in", "tool_use=yes,", "--fields", "id"]), richSchema),
    /empty values/,
  );
  assert.throws(
    () => runQuery(richRows, parseArgs(["--where-in", "tool_use", "--fields", "id"]), richSchema),
    /field=v1,v2/,
  );
  assert.throws(
    () => runQuery(richRows, parseArgs(["--where-in", "unknown=yes", "--fields", "id"]), richSchema),
    /Unknown field: unknown/,
  );
});

test("supports repeatable --where-not filters including null values and rejects invalid syntax", () => {
  const options = parseArgs([
    "--where-not",
    "tool_use=no",
    "--where-not",
    "github_url=null",
    "--fields",
    "id",
    "--format",
    "json",
  ]);
  assert.deepEqual(JSON.parse(runQuery(richRows, options, richSchema)), [{ id: "alpha-bench" }]);

  assert.throws(
    () => runQuery(richRows, parseArgs(["--where-not", "tool_use=", "--fields", "id"]), richSchema),
    /non-empty value/,
  );
  assert.throws(
    () => runQuery(richRows, parseArgs(["--where-not", "tool_use", "--fields", "id"]), richSchema),
    /--where-not must use field=value/,
  );
  assert.throws(
    () => runQuery(richRows, parseArgs(["--where-not", "missing=yes", "--fields", "id"]), richSchema),
    /Unknown field: missing/,
  );
});

test("supports repeatable literal case-insensitive --search across text and languages fields", () => {
  const multi = parseArgs(["--search", "MEETING", "--search", "es-mx", "--fields", "id", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(richRows, multi, richSchema)), [{ id: "beta-bench" }]);

  const langArray = parseArgs(["--search", "zh", "--fields", "id", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(richRows, langArray, richSchema)), [{ id: "alpha-bench" }]);

  const literalRegex = parseArgs(["--search", "(a+)+$", "--fields", "id", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(richRows, literalRegex, richSchema)), [{ id: "alpha-bench" }]);

  const noRegexWildcard = parseArgs(["--search", ".*", "--fields", "id", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(richRows, noRegexWildcard, richSchema)), []);

  assert.throws(() => parseArgs(["--search", ""]), /non-empty text/);
  assert.throws(() => parseArgs(["--search", "   "]), /non-empty text/);
});

test("filters by --code-license and --data-license buckets and rejects invalid buckets", () => {
  const permissiveCode = parseArgs(["--code-license", "permissive_osi", "--fields", "id", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(richRows, permissiveCode, richSchema)), [
    { id: "alpha-bench" },
    { id: "delta-bench" },
  ]);

  const restrictedCode = parseArgs(["--code-license", "custom_or_restricted", "--fields", "id", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(richRows, restrictedCode, richSchema)), [{ id: "beta-bench" }]);

  const unstatedCode = parseArgs(["--code-license", "not_stated", "--fields", "id", "--format", "json"]);
  assert.deepEqual(JSON.parse(runQuery(richRows, unstatedCode, richSchema)), [{ id: "gamma-bench" }]);

  for (const [bucket, expectedIds] of [
    ["permissive_open", ["alpha-bench"]],
    ["non_commercial_or_restricted", ["beta-bench"]],
    ["varies_or_other", ["delta-bench", "gamma-bench"]],
  ]) {
    const opts = parseArgs(["--data-license", bucket, "--fields", "id", "--format", "json"]);
    assert.deepEqual(
      JSON.parse(runQuery(richRows, opts, richSchema)).map((r) => r.id),
      expectedIds,
    );
  }

  assert.throws(() => parseArgs(["--code-license", "mit"]), /--code-license must be one of/);
  assert.throws(() => parseArgs(["--data-license", "open"]), /--data-license must be one of/);
  assert.throws(() => parseArgs(["--data-license", "not_stated"]), /--data-license must be one of/);
});

test("supports --desc sorting with deterministic id tie-breaker and strict --limit", () => {
  const tiedRows = [
    { id: "z-item", name: "Same", audio_input: "yes" },
    { id: "a-item", name: "Same", audio_input: "yes" },
    { id: "m-item", name: "Other", audio_input: "no" },
  ];
  const tieSchema = { properties: { id: {}, name: {}, audio_input: {} } };

  const asc = parseArgs(["--sort", "name", "--fields", "id,name", "--format", "json"]);
  assert.deepEqual(
    JSON.parse(runQuery(tiedRows, asc, tieSchema)).map((r) => r.id),
    ["m-item", "a-item", "z-item"],
  );

  const desc = parseArgs(["--sort", "name", "--desc", "--fields", "id,name", "--format", "json"]);
  assert.deepEqual(
    JSON.parse(runQuery(tiedRows, desc, tieSchema)).map((r) => r.id),
    ["a-item", "z-item", "m-item"],
  );

  const limited = parseArgs(["--sort", "name", "--desc", "--limit", "2", "--fields", "id", "--format", "json"]);
  assert.deepEqual(
    JSON.parse(runQuery(tiedRows, limited, tieSchema)).map((r) => r.id),
    ["a-item", "z-item"],
  );

  for (const badLimit of ["0", "01", "-1", "1.5", "NaN", "abc", "10001", "1e2", ""]) {
    assert.throws(() => parseArgs(["--limit", badLimit]), /--limit must be an integer between 1 and 10000/);
  }
  assert.throws(() => runQuery(tiedRows, { format: "json", fields: ["id"], where: [], sort: "name", limit: 0 }, tieSchema), /--limit/);
});

test("supports --count across json, jsonl, markdown, and csv formats", () => {
  const expectedSummary = {
    matched: 3,
    total: 4,
    by_code_license: { permissive_osi: 1, custom_or_restricted: 1, not_stated: 1 },
    by_data_license: { permissive_open: 1, non_commercial_or_restricted: 1, varies_or_other: 1 },
  };

  const jsonOut = runQuery(
    richRows,
    parseArgs(["--where", "audio_input=yes", "--count", "--fields", "id", "--format", "json"]),
    richSchema,
  );
  assert.deepEqual(JSON.parse(jsonOut), expectedSummary);

  const jsonlOut = runQuery(
    richRows,
    parseArgs(["--where", "audio_input=yes", "--count", "--fields", "id", "--format", "jsonl"]),
    richSchema,
  );
  assert.equal(jsonlOut.includes("\n"), false);
  assert.deepEqual(JSON.parse(jsonlOut), expectedSummary);

  const mdOut = runQuery(
    richRows,
    parseArgs(["--where", "audio_input=yes", "--count", "--fields", "id", "--format", "markdown"]),
    richSchema,
  );
  assert.match(mdOut, /^\| metric \| count \|\n\| --- \| --- \|/);
  assert.match(mdOut, /\| matched \| 3 \|/);
  assert.match(mdOut, /\| total \| 4 \|/);
  assert.match(mdOut, /\| code_license:permissive_osi \| 1 \|/);
  assert.match(mdOut, /\| data_license:varies_or_other \| 1 \|/);

  const csvOut = runQuery(
    richRows,
    parseArgs(["--where", "audio_input=yes", "--count", "--fields", "id", "--format", "csv"]),
    richSchema,
  );
  assert.match(csvOut, /^metric,count\nmatched,3\ntotal,4\n/);
  assert.match(csvOut, /code_license:not_stated,1/);
  assert.match(csvOut, /data_license:varies_or_other,1/);
});

test("--count license counts match results/landscape-coverage-report.json 100%", async () => {
  const root = new URL("../", import.meta.url);
  const [liveRows, liveSchema, reportRaw] = await Promise.all([
    loadRows(),
    loadSchema(),
    readFile(new URL("results/landscape-coverage-report.json", root), "utf8"),
  ]);
  const report = JSON.parse(reportRaw);
  const summary = JSON.parse(runQuery(liveRows, parseArgs(["--count", "--format", "json"]), liveSchema));

  assert.equal(summary.matched, report.dataset_provenance.record_count);
  assert.equal(summary.total, report.dataset_provenance.record_count);
  assert.deepEqual(summary.by_code_license, {
    permissive_osi: report.license_overview.code_license.permissive_osi_count,
    custom_or_restricted: report.license_overview.code_license.custom_or_restricted_count,
    not_stated: report.license_overview.code_license.not_stated_count,
  });
  assert.deepEqual(summary.by_data_license, {
    permissive_open: report.license_overview.data_license.permissive_open_count,
    non_commercial_or_restricted: report.license_overview.data_license.non_commercial_or_restricted_count,
    varies_or_other: report.license_overview.data_license.varies_or_other_count,
  });
  assert.deepEqual(summary.by_data_license, {
    permissive_open: 11,
    non_commercial_or_restricted: 9,
    varies_or_other: 9,
  });
});

test("--help short-circuits consistently even with invalid trailing flag values", () => {
  assert.equal(parseArgs(["--help", "--code-license", "invalid", "--data-license", "invalid", "--limit", "0"]).help, true);
  assert.equal(parseArgs(["--limit", "0", "-h"]).help, true);
});

test("rejects missing flag values and prototype-polluting field names", () => {
  for (const flag of [
    "--format",
    "--fields",
    "--where",
    "--where-in",
    "--where-not",
    "--search",
    "--code-license",
    "--data-license",
    "--sort",
    "--limit",
  ]) {
    assert.throws(() => parseArgs([flag]), new RegExp(`Missing value for ${flag}`));
  }

  for (const badField of ["__proto__", "constructor", "toString", "prototype"]) {
    assert.throws(
      () => runQuery(richRows, parseArgs(["--where", `${badField}=x`, "--fields", "id"]), richSchema),
      new RegExp(`Unknown field: ${badField}`),
    );
    assert.throws(
      () => runQuery(richRows, parseArgs(["--where-in", `${badField}=x,y`, "--fields", "id"]), richSchema),
      new RegExp(`Unknown field: ${badField}`),
    );
    assert.throws(
      () => runQuery(richRows, parseArgs(["--where-not", `${badField}=x`, "--fields", "id"]), richSchema),
      new RegExp(`Unknown field: ${badField}`),
    );
    assert.throws(
      () => runQuery(richRows, parseArgs(["--fields", badField]), richSchema),
      new RegExp(`Unknown field: ${badField}`),
    );
    assert.throws(
      () => runQuery(richRows, parseArgs(["--sort", badField, "--fields", "id"]), richSchema),
      new RegExp(`Unknown field: ${badField}`),
    );
  }
});

test("neutralizes leading tab, CR, NUL, and formula prefixes in CSV cells", () => {
  const options = parseArgs(["--fields", "name", "--format", "csv"]);
  const extraCases = [
    ["\tcmd", "name\n'\tcmd"],
    ["\rcmd", 'name\n"\'\rcmd"'],
    ["\0=1+1", "name\n'\0=1+1"],
    ["+2+2", "name\n'+2+2"],
    ["-2+2", "name\n'-2+2"],
    ["@SUM(A1)", "name\n'@SUM(A1)"],
  ];
  for (const [name, expected] of extraCases) {
    assert.equal(runQuery([{ name }], options, schema), expected);
  }
});

test("keeps legacy runQuery options compatible and documents all new flags in help()", () => {
  const legacyResult = runQuery(rows, { format: "json", fields: ["name"], where: [], sort: "name" }, schema);
  assert.deepEqual(JSON.parse(legacyResult), [{ name: "Agent" }, { name: "Meeting" }]);

  const helpText = help();
  for (const flag of ["--where-in", "--where-not", "--search", "--code-license", "--data-license", "--desc", "--limit", "--count"]) {
    assert.ok(helpText.includes(flag), `help() should document ${flag}`);
  }
});

test("CLI runs new query flags end-to-end against benchmarks.jsonl", () => {
  const root = new URL("../", import.meta.url);
  const countJson = JSON.parse(
    execFileSync(
      process.execPath,
      ["scripts/query.mjs", "--where", "audio_input=yes", "--where-in", "tool_use=yes,partial", "--code-license", "permissive_osi", "--count", "--format", "json"],
      { cwd: root, encoding: "utf8" },
    ),
  );
  assert.ok(countJson.matched > 0 && countJson.matched <= countJson.total);
  assert.equal(countJson.by_code_license.permissive_osi, countJson.matched);
  assert.equal(countJson.by_code_license.custom_or_restricted, 0);
  assert.equal(countJson.by_code_license.not_stated, 0);

  const limitedRows = JSON.parse(
    execFileSync(
      process.execPath,
      ["scripts/query.mjs", "--where", "audio_input=yes", "--desc", "--limit", "2", "--fields", "id,name", "--format", "json"],
      { cwd: root, encoding: "utf8" },
    ),
  );
  assert.equal(limitedRows.length, 2);
  assert.ok(limitedRows[0].name.localeCompare(limitedRows[1].name) >= 0);

  assert.throws(
    () => execFileSync(process.execPath, ["scripts/query.mjs", "--limit", "0"], { cwd: root, encoding: "utf8", stdio: "pipe" }),
    (err) => err.status === 1 && /--limit must be an integer/.test(err.stderr),
  );
});
