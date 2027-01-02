import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import test from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";

import {
  canonicalJson,
  normalizeUnicode,
  parseCliFlags,
  parseJsonl,
  readJsonl,
  renderMarkdownTable,
  sha256Hex,
  stripZeroWidth,
  writeOrCheckArtifact,
} from "../scripts/lib/eval-core.mjs";
import {
  buildSuiteScorecard,
  serializeScorecardJson,
  verifySuiteBaseline,
} from "../scripts/eval-suite.mjs";

const execFileAsync = promisify(execFile);
const ROOT_DIR = fileURLToPath(new URL("../", import.meta.url));

test("eval-core helpers: canonicalJson, sha256Hex, normalizeUnicode, stripZeroWidth, renderMarkdownTable", () => {
  assert.equal(canonicalJson({ b: 1, a: { d: 4, c: [3, 2, 1] } }), '{"a":{"c":[3,2,1],"d":4},"b":1}');
  assert.equal(
    canonicalJson({ z: true, a: null }, 2),
    '{\n  "a": null,\n  "z": true\n}',
  );
  // Own "__proto__" key preserved deterministically without mutating prototypes
  const withProto = JSON.parse('{"z":1,"__proto__":{"polluted":true},"a":2}');
  assert.equal(canonicalJson(withProto), '{"__proto__":{"polluted":true},"a":2,"z":1}');
  assert.equal(({}).polluted, undefined);

  // Standard NIST SHA-256 vector for "abc"
  const abcHash = "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad";
  assert.equal(sha256Hex("abc"), abcHash);
  assert.equal(sha256Hex(Buffer.from("abc", "utf8")), abcHash);
  assert.equal(sha256Hex("abc", 12), abcHash.slice(0, 12));
  assert.throws(() => sha256Hex("abc", 0), /Invalid SHA-256 prefixLength/);

  // Unicode NFC normalization
  const decomposed = "Cafe\u0301";
  const composed = "Caf\u00e9";
  assert.notEqual(decomposed, composed);
  assert.equal(normalizeUnicode(decomposed), composed);
  assert.throws(() => normalizeUnicode("abc", "INVALID"), /Unsupported Unicode/);

  // Zero-width & bidi stripping
  assert.equal(stripZeroWidth("\uFEFFhe\u200Bllo\u200D\u00AD wo\u202Erld\u2060"), "hello world");

  // Markdown table escaping and alignment
  const md = renderMarkdownTable(
    ["Name", "Score"],
    [
      ["a|b", "100%"],
      ["line1\nline2", "50%"],
    ],
    ["left", "right"],
  );
  assert.equal(
    md,
    [
      "| Name | Score |",
      "| :--- | ---: |",
      "| a\\|b | 100% |",
      "| line1 line2 | 50% |",
    ].join("\n"),
  );
});

test("eval-core helpers: parseJsonl, readJsonl, writeOrCheckArtifact, parseCliFlags", async () => {
  assert.deepEqual(parseJsonl('{"a":1}\n\n{"b":2}\n'), [{ a: 1 }, { b: 2 }]);
  assert.deepEqual(parseJsonl("   \n"), []);
  assert.throws(() => parseJsonl('{"a":1}\n{bad}\n'), /line 2/i);

  const dir = await mkdtemp(join(tmpdir(), "eval-core-test-"));
  try {
    const target = join(dir, "nested", "artifact.jsonl");
    const missing = await writeOrCheckArtifact(target, '{"ok":true}\n', { check: true });
    assert.equal(missing.ok, false);
    assert.equal(missing.status, "missing");

    const written = await writeOrCheckArtifact(target, '{"ok":true}\n', { write: true });
    assert.equal(written.ok, true);
    assert.equal(written.status, "written");

    const rows = await readJsonl(target);
    assert.deepEqual(rows, [{ ok: true }]);

    const matched = await writeOrCheckArtifact(target, '{"ok":true}\n', { check: true });
    assert.equal(matched.ok, true);
    assert.equal(matched.status, "match");

    const mismatched = await writeOrCheckArtifact(target, '{"ok":false}\n', { check: true });
    assert.equal(mismatched.ok, false);
    assert.equal(mismatched.status, "mismatch");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }

  const parsed = parseCliFlags(["--format", "json", "--check-baseline"], {
    flags: {
      format: { type: "string", values: ["markdown", "json"], default: "markdown" },
      "check-baseline": { type: "boolean", default: false },
      "write-baseline": { type: "boolean", default: false },
    },
    conflicts: [["write-baseline", "check-baseline"]],
  });
  assert.equal(parsed.flags.format, "json");
  assert.equal(parsed.flags["check-baseline"], true);

  assert.throws(
    () =>
      parseCliFlags(["--write-baseline", "--check-baseline"], {
        flags: {
          "write-baseline": { type: "boolean" },
          "check-baseline": { type: "boolean" },
        },
        conflicts: [["write-baseline", "check-baseline"]],
      }),
    /Conflicting flags/,
  );
  assert.throws(() => parseCliFlags(["--unknown"], { flags: {} }), /Unknown flag/);
  for (const protoFlag of ["--constructor=bar", "--toString=foo", "--valueOf=baz", "--__proto__=x"]) {
    assert.throws(
      () => parseCliFlags([protoFlag], { flags: { format: { type: "string" } } }),
      /Unknown flag/,
      `Expected prototype-property flag ${protoFlag} to be rejected as Unknown flag`,
    );
  }
});

test("every committed eval:*:check harness in package.json is present in suite scorecard with valid live SHA-256", async () => {
  const pkg = JSON.parse(await readFile(join(ROOT_DIR, "package.json"), "utf8"));
  const expectedIds = Object.keys(pkg.scripts)
    .filter((k) => /^eval:.+:check$/.test(k) && k !== "eval:suite:check")
    .map((k) => k.slice("eval:".length, -":check".length))
    .sort();

  const scorecard = JSON.parse(
    await readFile(join(ROOT_DIR, "results", "voice-benchmark-suite-scorecard.json"), "utf8"),
  );
  const actualIds = scorecard.harnesses.map((h) => h.harness_id).sort();

  assert.deepEqual(actualIds, expectedIds, "Scorecard must dynamically cover 100% of eval:*:check harnesses");
  assert.equal(scorecard.harness_count, expectedIds.length);
  assert.ok(scorecard.harness_count >= 20);

  for (const row of scorecard.harnesses) {
    assert.ok(row.npm_script.startsWith("eval:"));
    assert.ok(row.pillar.startsWith("Pillar "));
    assert.ok(Number.isInteger(row.fixture_count) && row.fixture_count > 0);
    assert.ok(Array.isArray(row.profiles_evaluated) && row.profiles_evaluated.length >= 2);
    assert.equal(typeof row.baseline_headline_metric?.value_pct, "number");
    assert.equal(typeof row.hardened_headline_metric?.value_pct, "number");
    assert.ok(row.hardened_headline_metric.value_pct >= row.baseline_headline_metric.value_pct);
    assert.match(row.baseline_sha256, /^[0-9a-f]{64}$/);
    const liveBytes = await readFile(join(ROOT_DIR, row.baseline_json_path), "utf8");
    assert.equal(sha256Hex(liveBytes), row.baseline_sha256, `SHA mismatch for ${row.harness_id}`);
    await stat(join(ROOT_DIR, row.doc_link));
  }
});

test("eval:suite:check passes byte-for-byte via API and CLI subprocess", async () => {
  const verification = await verifySuiteBaseline(ROOT_DIR);
  assert.equal(
    verification.ok,
    true,
    `Suite baseline check failed: ${[...verification.shaMismatches, ...verification.artifactFailures].join("; ")}`,
  );

  const { stdout: checkOut } = await execFileAsync(
    process.execPath,
    ["scripts/eval-suite.mjs", "--check-baseline"],
    { cwd: ROOT_DIR },
  );
  assert.match(checkOut, /Verified suite scorecard/);

  const { stdout: jsonOut } = await execFileAsync(
    process.execPath,
    ["scripts/eval-suite.mjs", "--format", "json"],
    { cwd: ROOT_DIR },
  );
  const committedJson = await readFile(
    join(ROOT_DIR, "results", "voice-benchmark-suite-scorecard.json"),
    "utf8",
  );
  assert.equal(jsonOut, committedJson);

  const built = await buildSuiteScorecard(ROOT_DIR);
  assert.equal(serializeScorecardJson(built), committedJson);
});

test("mkdocs.yml nav references only existing docs/*.md files and covers every published doc page", async () => {
  const mkdocs = await readFile(join(ROOT_DIR, "mkdocs.yml"), "utf8");
  const navFiles = [...mkdocs.matchAll(/:\s+([A-Za-z0-9_.-]+\.md)\s*$/gm)].map((m) => m[1]);
  assert.ok(navFiles.length >= 25, `Expected >=25 mkdocs nav entries, got ${navFiles.length}`);

  const uniqueNav = new Set(navFiles);
  assert.equal(uniqueNav.size, navFiles.length, "mkdocs.yml nav must not contain duplicate page entries");

  for (const file of navFiles) {
    await stat(join(ROOT_DIR, "docs", file));
  }

  const diskDocs = (await readdir(join(ROOT_DIR, "docs"))).filter((f) => f.endsWith(".md")).sort();
  assert.deepEqual(
    [...uniqueNav].sort(),
    diskDocs,
    "Every published Markdown file under docs/ must be present in mkdocs.yml nav",
  );
});

test("llms.txt and docs/llms.txt stay byte-for-byte identical, current, and index all harnesses", async () => {
  const [rootLlms, docsLlms, scorecard] = await Promise.all([
    readFile(join(ROOT_DIR, "llms.txt"), "utf8"),
    readFile(join(ROOT_DIR, "docs", "llms.txt"), "utf8"),
    readFile(join(ROOT_DIR, "results", "voice-benchmark-suite-scorecard.json"), "utf8").then(JSON.parse),
  ]);

  assert.equal(rootLlms, docsLlms, "llms.txt and docs/llms.txt must be byte-for-byte identical");
  assert.match(rootLlms, /10\.5281\/zenodo\.22227265/, "llms.txt summary must cite Concept DOI 10.5281/zenodo.22227265");
  assert.match(rootLlms, /Zenodo v1\.1\.0 Record \(DOI 10\.5281\/zenodo\.25570051\)/);
  assert.doesNotMatch(rootLlms, /v1\.14\.3/, "llms.txt must not retain stale v1.14.3 companion versions");
  assert.match(rootLlms, /v1\.14\.5/);
  assert.ok(rootLlms.includes("VOICE_BENCHMARK_SUITE_SCORECARD.md"));
  for (const row of scorecard.harnesses) {
    assert.ok(rootLlms.includes(`npm run ${row.npm_script}`), `llms.txt missing npm run ${row.npm_script}`);
  }
});

test("CITATION.cff and huggingface/README.md contain zero stale chatjesus references", async () => {
  const [citation, hfReadme] = await Promise.all([
    readFile(join(ROOT_DIR, "CITATION.cff"), "utf8"),
    readFile(join(ROOT_DIR, "huggingface", "README.md"), "utf8"),
  ]);
  assert.doesNotMatch(citation, /chatjesus/i, "CITATION.cff must use Sophon-LLC org URL");
  assert.doesNotMatch(hfReadme, /chatjesus/i, "huggingface/README.md must use Sophon-LLC dataset ID");
  assert.match(citation, /huggingface\.co\/datasets\/Sophon-LLC\/voice-agent-benchmark-landscape/);
  assert.match(hfReadme, /Sophon-LLC\/voice-agent-benchmark-landscape/);
});

test("README, docs/index, CHOOSING guide, and scorecard Markdown have zero broken relative links and wire all harnesses", async () => {
  const scorecard = JSON.parse(
    await readFile(join(ROOT_DIR, "results", "voice-benchmark-suite-scorecard.json"), "utf8"),
  );
  const filesToCheck = [
    "README.md",
    "docs/index.md",
    "docs/CHOOSING_A_VOICE_AGENT_BENCHMARK.md",
    "results/VOICE-BENCHMARK-SUITE-SCORECARD.md",
    "docs/VOICE_BENCHMARK_SUITE_SCORECARD.md",
  ];

  for (const relFile of filesToCheck) {
    const absFile = join(ROOT_DIR, relFile);
    const content = await readFile(absFile, "utf8");
    const links = [...content.matchAll(/\[[^\]]+\]\(([^)#]+)(?:#[^)]+)?\)/g)]
      .map((m) => m[1].trim())
      .filter((href) => !/^https?:\/\//i.test(href) && !/^mailto:/i.test(href));

    for (const href of links) {
      const target = resolve(dirname(absFile), href);
      await stat(target);
    }

    for (const row of scorecard.harnesses) {
      assert.ok(content.includes(`npm run ${row.npm_script}`), `${relFile} missing npm run ${row.npm_script}`);
    }
  }
});
