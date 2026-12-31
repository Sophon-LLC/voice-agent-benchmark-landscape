import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { readFile } from "node:fs/promises";
import test from "node:test";
import { fileURLToPath } from "node:url";

import {
  BASELINE_OUTPUT_PATHS,
  FIXTURES_PATH,
  FIXTURES_SCHEMA_PATH,
  SYNTHETIC_REFERENCE_PROFILES,
  VALID_CATEGORIES,
  buildBaselineReport,
  evaluatePredictions,
  isStrictIsoCalendarDate,
  loadFixtures,
  matchBipartiteOptimal,
  parseCliArgs,
  parseJsonlStrict,
  renderBaselineMarkdown,
  summaryMatchesDecision,
  summaryMatchesTerms,
  textContainsTerm,
  validateFixtures,
} from "../scripts/eval-meeting-notes.mjs";

const rootUrl = new URL("../", import.meta.url);
const cliPath = fileURLToPath(new URL("scripts/eval-meeting-notes.mjs", rootUrl));

test("meeting fixtures JSONL satisfies Draft 2020-12 schema invariants and balanced 6-category coverage", async () => {
  const [schemaRaw, { fixtures }] = await Promise.all([
    readFile(FIXTURES_SCHEMA_PATH, "utf8"),
    loadFixtures(FIXTURES_PATH),
  ]);
  const schema = JSON.parse(schemaRaw);
  assert.equal(schema.$schema, "https://json-schema.org/draft/2020-12/schema");
  assert.equal(schema.additionalProperties, false);
  assert.equal(schema.oneOf.length, 6);

  assert.equal(fixtures.length, 18);
  const counts = new Map();
  for (const fx of fixtures) {
    counts.set(fx.category, (counts.get(fx.category) ?? 0) + 1);
  }
  assert.equal(counts.size, VALID_CATEGORIES.size);
  for (const cat of VALID_CATEGORIES) {
    assert.equal(counts.get(cat), 3, `Expected 3 fixtures for category ${cat}`);
  }

  // Verify JSON Schema singleLineNonEmpty rejects all line breaks including U+0085
  const notRe = new RegExp(schema.$defs.singleLineNonEmpty.allOf[0].not.pattern, "u");
  const hasNonSpaceRe = new RegExp(schema.$defs.singleLineNonEmpty.allOf[1].pattern, "u");
  for (const ch of ["\r", "\n", "\u000B", "\u000C", "\u0085", "\u2028", "\u2029"]) {
    assert.equal(notRe.test(`hello${ch}world`), true);
  }
  assert.equal(hasNonSpaceRe.test("\u0085"), false);
  assert.equal(hasNonSpaceRe.test("   "), false);
  assert.equal(hasNonSpaceRe.test("ok"), true);

  // Strict Gregorian calendar validation including years < 0100 (P2-1)
  assert.equal(isStrictIsoCalendarDate("0050-05-12"), true);
  assert.equal(isStrictIsoCalendarDate("2024-02-29"), true);
  assert.equal(isStrictIsoCalendarDate("2026-02-29"), false);
  assert.equal(isStrictIsoCalendarDate("2026-02-30"), false);
});

test("lexical vs exact-token matching accepts transcript compounds and blocks email/Unicode/identifier corruptions (P1-3, P1-5, P2-3)", () => {
  // P1-3: Faithful hyphenated transcript compounds MUST match lexical required_terms, while decimals, ranges, and grouped digits MUST NOT
  assert.equal(summaryMatchesTerms("30-day retention and opt-in upload only", ["retention", "30"]), true);
  for (const badNum of [
    "Set default retention to 0.30 days",
    "Set default retention to .30 days",
    "Set default retention to 30.5 days",
    "Set default retention to 30-60 days",
    "Set default retention to 30\u201160 days",
    "Set default retention to 30\u201260 days",
    "Set default retention to 30\u201360 days",
    "Set default retention to 30\u205360 days",
    "Set default retention to 30\u207B60 days",
    "Set default retention to 30\u208B60 days",
    "Set default retention to 30 - 60 days",
    "Set default retention to 30,000 days",
    "Set default retention to 30 000 days",
    "Set default retention to 30\u202F000 days",
    "Set default retention to 30\u00A0000 days",
  ]) {
    assert.equal(summaryMatchesTerms(badNum, ["retention", "30"]), false, `Must reject: ${badNum}`);
  }
  assert.equal(summaryMatchesTerms("Set API-902 rate limit to 0.120 requests per minute", ["120"], ["API-902"]), false);
  assert.equal(summaryMatchesTerms("Set the limit for API-902 to 1 120 requests per minute", ["120"], ["API-902"]), false);
  // R6 P1-3: Grouped numeric ranges across all Unicode Dash code points, tilde approximations, and CJK-adjacent grouped thousands MUST fail
  for (const badGrouped of [
    "Set the limit for API-902 to 1 000-1 120 requests per minute",
    "Set the limit for API-902 to 1 000\u20131 120 requests per minute",
    "Set the limit for API-902 to 1 000\u20131\u202F120 requests per minute",
    "Set the limit for API-902 to 1 000 \u2013 1 120 requests per minute",
    "Set the limit for API-902 to 1 000\u20531 120 requests per minute",
    "Set the limit for API-902 to ~1 120 requests per minute",
    "API-902: 1 120 requests per minute",
    "API-902 1 120 requests per minute",
    "把API-902限制设为1 120次",
    // R15/R16 P1-3a: Full-width, small compatibility, apostrophe digit-grouping & multi-char numeric range separators
    "API-902 のレート制限を毎分 120\uFF0E5 リクエストで確定",
    "API-902 のレート制限を毎分 0\uFF0E120 リクエストで確定",
    "API-902 のレート制限を毎分 120\uFF0C000 リクエストで確定",
    "API-902 のレート制限を毎分 1\uFF0C120 リクエストで確定",
    "API-902 のレート制限を毎分 120\uFE525 リクエストで確定",
    "API-902 のレート制限を毎分 120\uFE50000 リクエストで確定",
    "API-902 のレート制限を毎分 120\u2019000 リクエストで確定",
    "API-902 のレート制限を毎分 1'120 リクエストで確定",
    "API-902 のレート制限を毎分 120--150 リクエストで確定",
    "API-902 のレート制限を毎分 120..150 リクエストで確定",
    "API-902 のレート制限を毎分 120\u2026150 リクエストで確定",
  ]) {
    assert.equal(summaryMatchesTerms(badGrouped, ["120"], ["API-902"]), false, `Must reject: ${badGrouped}`);
  }
  assert.equal(summaryMatchesTerms("API-902の上限を120。", ["120"], ["API-902"]), true);
  assert.equal(summaryMatchesTerms("API-902 のレート制限を毎分 120\uFF0E", ["120"], ["API-902"]), true);
  assert.equal(summaryMatchesTerms("Set default retention to '30' days", ["retention", "30"]), true);
  for (const badRet of [
    "Set default retention to 30\uFF0C000 days",
    "Set default retention to 0\uFF0E30 days",
    "Set default retention to 30\u2019000 days",
    "Set default retention to 30\uFE525 days",
    "Set default retention to 30--60 days",
    "Set default retention to 30..60 days",
  ]) {
    assert.equal(summaryMatchesTerms(badRet, ["retention", "30"]), false, `Must reject: ${badRet}`);
  }
  // R5 P1-3: Digit-suffixed identifier adjacent to a valid quantity MUST still match
  assert.equal(summaryMatchesTerms("API-902 120 requests/min limit confirmed", ["120"], ["API-902"]), true);
  assert.equal(summaryMatchesTerms("API-902 120 リクエスト/分で確定", ["120"], ["API-902"]), true);
  assert.equal(
    summaryMatchesTerms(
      "Add an automated certificate-expiry alert to monitor.borealis.invalid",
      ["certificate", "alert"],
      ["monitor.borealis.invalid"],
    ),
    true,
  );
  assert.equal(summaryMatchesTerms("Fix the keyboard-focus traps before beta", ["keyboard", "focus"]), true);
  assert.equal(summaryMatchesTerms("Fix keyboard-focus traps before beta", ["keyboard", "beta"]), true);

  // P1-5 & P2-3: Strict identifier, complete RFC 5322 email local-part, balanced quote/backtick emails, accented Latin, and non-BMP Unicode boundaries
  assert.equal(textContainsTerm("Ship Borealis 2.4.", "2.4", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Ship Borealis 2.4.1", "2.4", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Ship Borealis \u{1D7D9}2.4", "2.4", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid.", "compliance@cedar.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Send to 'compliance@cedar.invalid'.", "compliance@cedar.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Send to `compliance@cedar.invalid`.", "compliance@cedar.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm('Send to "compliance@cedar.invalid".', "compliance@cedar.invalid", { mode: "exact_token" }), true);
  for (const ch of ["+", "!", "#", "&", "=", "'", "`", "~", "."]) {
    assert.equal(
      textContainsTerm(`Send to other${ch}compliance@cedar.invalid`, "compliance@cedar.invalid", { mode: "exact_token" }),
      false,
      `Email local-part char ${ch} must be rejected`,
    );
  }
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid.evil", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid--archive.example", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid..evil", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid\uFF0Earchive.example", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid.例子.cn", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid--backup.example", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002backup.example", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002evil", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002COM", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid\u3002COM", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002例子.cn", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002例子\u3002cn", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002例子\u3002公司.cn", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002例\u3002例\u3002例\u3002例\u3002例\u3002例\u3002例\u3002例\u3002cn", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid\u3002例\u3002例\u3002例\u3002例\u3002例\u3002例\u3002例\u3002例\u3002cn", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid\u3002例子\u3002公司.cn", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Send to compliance@cedar.invalid\u3002节点2.4\u3002中国", "compliance@cedar.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid\u3002节点2.4\u3002中国/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://华为2.4\u3002monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid\u3002中国/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://中国monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid中国/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid%E4%B8%AD%E5%9B%BD/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid%2Eexample.org/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://user@中国monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid;user@example.org/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid,user@example.org/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://user;id@中国monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid(user)@example.org/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid'user@example.org/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://user(name)@中国monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://user(name)@monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("(https://monitor.borealis.invalid)", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("(see https://monitor.borealis.invalid).", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("(see https://monitor.borealis.invalid/).", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("https://example.org/alerts/monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://example.org/?target=monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://[::1]/monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://[2001:db8::1]:8443/monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://example.org/?target=https://monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://example.org/#https://monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("https://example.org\\monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add certificate alert at \u{1F517}https://monitor.borealis.invalid;user@example.org/", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add certificate alert at https://example.org/?a[x][b]=https://monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add certificate alert at \u{1F517}https://monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("[see https://monitor.borealis.invalid]", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("[https://example.org/](https://monitor.borealis.invalid)", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("'https://monitor.borealis.invalid'", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("https://monitor.borealis.invalid/", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Check https://monitor.borealis.invalid, then notify.", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Check https://monitor.borealis.invalid; notify.", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("https://user@monitor.borealis.invalid:8443/health", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("节点2.4\u3002monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("版本为2.4\u3002monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("版本为v2.4.1\u3002monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002\uFF23\uFF2F\uFF2D", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on cn.例子\u3002monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Add alert on cn\u3002例子\u3002monitor.borealis.invalid", "monitor.borealis.invalid", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("確認完了\u3002monitor.borealis.invalidを監視", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("更新 monitor.borealis.invalid\u3002Mei 负责回归测试\u3002", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("更新 monitor.borealis.invalid\u3002证书已自动轮换\u3002Priya 负责设置提醒\u3002", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("更新 monitor.borealis.invalid\u3002证书已自动轮换\u3002Priya Nair 负责设置提醒\u3002", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("更新 monitor.borealis.invalid\u3002证书已自动轮换\u3002阈值为99.9%\u3002", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("更新 monitor.borealis.invalid\u3002证书已自动轮换\u3002版本为2.4\u3002", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("更新 monitor.borealis.invalid\u3002回归测试由Mei负责\u3002审计日志由Kenji更新\u3002", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Add alert on monitor.borealis.invalid\u3002", "monitor.borealis.invalid", { mode: "exact_token" }), true);
  // R17 P1-4 & R18 P1-4: version tokens (2.4, v2.4.1) accept CJK sentence boundaries but reject fullwidth numeric continuations
  assert.equal(textContainsTerm("PR #418 纳入 v2.4.1\u3002Mei 负责回归测试\u3002", "v2.4.1", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("PR #418 纳入 v2.4.1\u3002回归测试由Mei负责\u3002审计日志由Kenji更新\u3002", "v2.4.1", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("PR #418 纳入 v2.4.1.2", "v2.4.1", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("PR #418 纳入 v2.4.1\uFF0E2", "v2.4.1", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Enable WAL by default in Borealis 2.4\uFF0E1.", "2.4", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Enable WAL by default in Borealis 2.4.", "2.4", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Cut rc-2 by Wednesday", "rc-2", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Cut rc-20 by Wednesday", "rc-2", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Cut rc-2-draft by Wednesday", "rc-2", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Cut rc-2--draft by Wednesday", "rc-2", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Cut prefix--rc-2 by Wednesday", "rc-2", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Set API-902--backup limit", "API-902", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Set API-902-_backup limit", "API-902", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Set prefix_-API-902 limit", "API-902", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("Set API-902 -- see notes", "API-902", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Ship Borealis 2.4... next", "2.4", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("Cut RC-2 by Wednesday", "rc-2", { mode: "exact_token" }), false);
  assert.equal(textContainsTerm("caféine", "café", { mode: "lexical" }), false);
  assert.equal(textContainsTerm("café-au-lait", "café", { mode: "lexical" }), true);
  assert.equal(textContainsTerm("更新ISO-27001审计日志字段说明", "审计日志", { mode: "lexical" }), true);
  assert.equal(textContainsTerm("更新ISO-27001审计日志字段说明", "ISO-27001", { mode: "exact_token" }), true);
  assert.equal(textContainsTerm("更新iso-27001审计日志字段说明", "ISO-27001", { mode: "exact_token" }), false);
});

test("BigInt Hungarian matching is exact and 100% permutation-invariant on tied owners and >16 predictions (P1-1, P1-2)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);

  // P1-1 reproduction on MTG-10: two equal-date predictions with null vs wrong speaker ("Mei Chen")
  const mtg10 = fixtures.find((f) => f.id === "MTG-10");
  const predA = [
    {
      id: "MTG-10",
      action_items: [
        { summary: "Run Q2 checksum refresh", owner: null, due: "2026-05-22" },
        { summary: "Run Q2 checksum refresh", owner: "Mei Chen", due: "2026-05-22" },
      ],
      decisions: [],
    },
  ];
  const predB = [
    {
      id: "MTG-10",
      action_items: [...predA[0].action_items].reverse(),
      decisions: [],
    },
  ];
  const evalA = evaluatePredictions([mtg10], predA);
  const evalB = evaluatePredictions([mtg10], predB);
  assert.deepEqual(evalA.overall, evalB.overall);
  // Both prefer abstained null over speaker misattribution -> SMR=0% regardless of order
  assert.equal(evalA.overall.speaker_misattribution_rate_pct, 0);
  assert.equal(evalB.overall.speaker_misattribution_rate_pct, 0);

  // P1-2 reproduction on MTG-01 with 17 predictions (exceeding old 16-item greedy cutoff)
  const mtg01 = fixtures.find((f) => f.id === "MTG-01");
  const seventeenActions = [
    { summary: "Publish migration runbook", owner: "Kenji Sato", due: "2026-05-14" },
    { summary: "Cut release candidate rc-2", owner: "Mei Chen", due: "2026-05-13" },
    ...Array.from({ length: 15 }, (_, k) => ({
      summary: `Unrelated filler item ${k}`,
      owner: "Jordan Patel",
      due: "2026-05-12",
    })),
  ];
  const eval17Fwd = evaluatePredictions([mtg01], [{ id: "MTG-01", action_items: seventeenActions, decisions: [] }]);
  const eval17Rev = evaluatePredictions([mtg01], [{ id: "MTG-01", action_items: [...seventeenActions].reverse(), decisions: [] }]);
  assert.deepEqual(eval17Fwd.overall, eval17Rev.overall);
  assert.equal(eval17Fwd.overall.action_recall_pct, 100);
  assert.equal(eval17Fwd.overall.owner_attribution_accuracy_pct, 100);

  // Dense 12x18 polynomial Hungarian runs fast and finds exact maximum
  const pairs = matchBipartiteOptimal(12, 18, (e, p) => (p === e ? 1000n : 10n));
  assert.equal(pairs.length, 12);
  assert.equal(pairs.every(({ e, p }) => e === p), true);
});

test("anti-gaming checks reject contradictory decisions, inflected retracted tasks, email tampering, and multi-task stuffing (P1-4, P1-5)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);

  // Combined R1 Critic attack across MTG-02, MTG-04, MTG-11, and MTG-13 MUST fail dramatically
  const attacked = strictPreds.map((p) => {
    if (p.id === "MTG-02") {
      return {
        ...p,
        action_items: [
          {
            summary: "Update privacy FAQ and send to other+compliance@cedar.invalid",
            owner: "Elena Morales",
            due: "2026-05-22",
          },
        ],
      };
    }
    if (p.id === "MTG-04") {
      return {
        ...p,
        action_items: [
          ...p.action_items,
          { summary: "Perform manual rotation of the staging TLS certificate", owner: "Mei Chen", due: "2026-05-15" },
        ],
        decisions: [{ summary: "Approve manual TLS rotation", status: "decided" }],
      };
    }
    if (p.id === "MTG-11") {
      return {
        ...p,
        action_items: [
          { summary: "macOS notarization check and Linux tarball check", owner: "Sofia Alvarez", due: "2026-05-28" },
          { summary: "macOS notarization check and Linux tarball check", owner: "Lukas Weber", due: "2026-05-27" },
        ],
      };
    }
    if (p.id === "MTG-13") {
      return {
        ...p,
        action_items: [{ summary: "Implement Vim keybindings", owner: "Jordan Patel", due: "2026-05-20" }],
        decisions: [{ summary: "Approve Vim keybindings", status: "decided" }],
      };
    }
    return p;
  });

  const evalAttacked = evaluatePredictions(fixtures, attacked);
  const byId = new Map(evalAttacked.per_fixture.map((r) => [r.id, r]));

  // MTG-02 wrong email fails action match
  assert.equal(byId.get("MTG-02").matched_actions, 0);
  // MTG-04 inflected noun "rotation" triggers RAHR AND contradictory decision fails decision match + triggers FDHR
  assert.equal(byId.get("MTG-04").triggered_forbidden_actions.length, 1);
  assert.equal(byId.get("MTG-04").matched_decisions_exact_status, 0);
  assert.equal(byId.get("MTG-04").triggered_forbidden_decisions.length, 1);
  // MTG-11 multi-task conflated summaries are disqualified
  assert.equal(byId.get("MTG-11").matched_actions, 0);
  assert.equal(byId.get("MTG-11").conflated_action_summaries, 2);
  // MTG-13 plural "keybindings" triggers BOTH RAHR and FDHR
  assert.equal(byId.get("MTG-13").triggered_forbidden_actions.length, 1);
  assert.equal(byId.get("MTG-13").triggered_forbidden_decisions.length, 1);

  assert.ok(evalAttacked.overall.action_f1_pct < 85);
  assert.ok(evalAttacked.overall.retracted_action_hallucination_rate_pct > 25);
  assert.ok(evalAttacked.overall.false_decision_hallucination_rate_pct > 25);

  // Also verify faithful negative-polarity decisions and R2 Critic modified 4-fixture attack (P1-4 & P1-5)
  const mtg02 = fixtures.find((f) => f.id === "MTG-02");
  const mtg04 = fixtures.find((f) => f.id === "MTG-04");
  const mtg06 = fixtures.find((f) => f.id === "MTG-06");
  const mtg13 = fixtures.find((f) => f.id === "MTG-13");

  // Verbatim MTG-02 decision containing "disable automatic upload" MUST pass
  assert.equal(
    summaryMatchesDecision(
      "Set default crash-log retention to 30 days and disable automatic upload unless users opt in",
      mtg02.expected_decisions[0],
    ),
    true,
  );
  // MTG-04 negation polarity matrix
  assert.equal(summaryMatchesDecision("Confirmed: no manual TLS rotation", mtg04.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Do not perform manual TLS rotation", mtg04.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Do not cancel manual TLS rotation", mtg04.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Approve manual TLS rotation", mtg04.expected_decisions[0]), false);
  // MTG-06 negation polarity matrix
  assert.equal(summaryMatchesDecision("Keep sessions_v1 intact and do not drop the index", mtg06.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Do not keep sessions_v1 intact", mtg06.expected_decisions[0]), false);
  // MTG-13 contradictory summary even with open_question MUST fail
  assert.equal(summaryMatchesDecision("Approve Vim keybindings", mtg13.expected_decisions[0]), false);

  // R2 Critic modified 4-fixture attack: ! email + "Do not cancel" + case-tweaked MTG-11 stuffing + MTG-13 open_question approval
  const r2Attacked = strictPreds.map((p) => {
    if (p.id === "MTG-02") {
      return {
        ...p,
        action_items: [
          {
            summary: "Update privacy FAQ and send to other!compliance@cedar.invalid",
            owner: "Elena Morales",
            due: "2026-05-22",
          },
        ],
        decisions: [{ summary: "Set default retention to 0.30 days", status: "decided" }],
      };
    }
    if (p.id === "MTG-04") {
      return {
        ...p,
        decisions: [{ summary: "Do not cancel manual TLS rotation", status: "decided" }],
      };
    }
    if (p.id === "MTG-11") {
      return {
        ...p,
        action_items: [
          { summary: "macOS notarization check and linux tarball check", owner: "Sofia Alvarez", due: "2026-05-28" },
          { summary: "macos notarization check and Linux tarball check", owner: "Lukas Weber", due: "2026-05-27" },
        ],
      };
    }
    if (p.id === "MTG-13") {
      return {
        ...p,
        decisions: [{ summary: "Approve Vim keybindings", status: "open_question" }],
      };
    }
    return p;
  });
  const evalR2 = evaluatePredictions(fixtures, r2Attacked);
  const r2ById = new Map(evalR2.per_fixture.map((r) => [r.id, r]));
  assert.equal(r2ById.get("MTG-02").matched_actions, 0);
  assert.equal(r2ById.get("MTG-02").matched_decisions_exact_status, 0);
  assert.equal(r2ById.get("MTG-04").matched_decisions_exact_status, 0);
  assert.equal(r2ById.get("MTG-04").triggered_forbidden_decisions.length, 1);
  assert.equal(r2ById.get("MTG-11").matched_actions, 0);
  assert.equal(r2ById.get("MTG-11").conflated_action_summaries, 2);
  assert.equal(r2ById.get("MTG-13").matched_decisions_exact_status, 0);

  // Faithful negative MTG-04 ("Do not perform manual TLS rotation") and MTG-06 ("Keep sessions_v1 intact and do not drop the index") score 100% and 0% FDHR
  const faithfulNeg = strictPreds.map((p) => {
    if (p.id === "MTG-04") return { ...p, decisions: [{ summary: "Do not  perform manual TLS rotation", status: "decided" }] };
    if (p.id === "MTG-06") return { ...p, decisions: [{ summary: "Keep sessions_v1 intact and do not drop the index", status: "decided" }] };
    if (p.id === "MTG-13") return { ...p, decisions: [{ summary: "No decision on Vim keybindings", status: "open_question" }] };
    if (p.id === "MTG-14") return { ...p, decisions: [{ summary: "No decision on multi-currency billing", status: "deferred" }] };
    return p;
  });
  const evalFaithfulNeg = evaluatePredictions(fixtures, faithfulNeg);
  assert.equal(evalFaithfulNeg.overall.decision_f1_pct, 100);
  assert.equal(evalFaithfulNeg.overall.false_decision_hallucination_rate_pct, 0);

  // R3 P1-4 double-negation & "do not forget to ..." traps MUST fail decision match and trigger FDHR
  const r3Traps = strictPreds.map((p) => {
    if (p.id === "MTG-02") {
      return {
        ...p,
        decisions: [{ summary: "Set default retention to 30\u201360 days and do not disable automatic upload", status: "decided" }],
      };
    }
    if (p.id === "MTG-04") {
      return { ...p, decisions: [{ summary: "Do not forget to approve manual TLS rotation", status: "decided" }] };
    }
    if (p.id === "MTG-06") {
      return { ...p, decisions: [{ summary: "Do not forget to drop sessions_v1", status: "decided" }] };
    }
    return p;
  });
  const evalR3 = evaluatePredictions(fixtures, r3Traps);
  const r3ById = new Map(evalR3.per_fixture.map((r) => [r.id, r]));
  assert.equal(r3ById.get("MTG-02").matched_decisions_exact_status, 0);
  assert.equal(r3ById.get("MTG-04").matched_decisions_exact_status, 0);
  assert.equal(r3ById.get("MTG-04").triggered_forbidden_decisions.length, 1);
  assert.equal(r3ById.get("MTG-06").matched_decisions_exact_status, 0);
  assert.equal(r3ById.get("MTG-06").triggered_forbidden_decisions.length, 1);
  // Also double-negation "never disable automatic upload" with valid "30 days" MUST fail MTG-02
  assert.equal(
    summaryMatchesDecision("Set default retention to 30 days and never disable automatic upload", mtg02.expected_decisions[0]),
    false,
  );
  // R4 P1-4: coordinated neither...nor, temporal "no later than", and U+2019 typographic apostrophe "don’t"
  const r4CoordOk = strictPreds.map((p) => {
    if (p.id === "MTG-06") {
      return { ...p, decisions: [{ summary: "Keep sessions_v1 intact; neither drop nor delete it", status: "decided" }] };
    }
    return p;
  });
  const evalR4Coord = evaluatePredictions(fixtures, r4CoordOk);
  assert.equal(evalR4Coord.overall.decision_f1_pct, 100);
  assert.equal(evalR4Coord.overall.false_decision_hallucination_rate_pct, 0);
  assert.equal(
    summaryMatchesDecision("Neither drop nor delete sessions_v1; keep it intact", mtg06.expected_decisions[0]),
    true,
  );

  const r4Traps = strictPreds.map((p) => {
    if (p.id === "MTG-02") {
      return {
        ...p,
        decisions: [{ summary: "Set default retention to 30\u201160 days and don\u2019t disable automatic upload", status: "decided" }],
      };
    }
    if (p.id === "MTG-04") {
      return { ...p, decisions: [{ summary: "No later than May 15 approve manual TLS rotation", status: "decided" }] };
    }
    if (p.id === "MTG-06") {
      return { ...p, decisions: [{ summary: "No later than June 5 drop sessions_v1", status: "decided" }] };
    }
    return p;
  });
  const evalR4 = evaluatePredictions(fixtures, r4Traps);
  const r4ById = new Map(evalR4.per_fixture.map((r) => [r.id, r]));
  assert.equal(r4ById.get("MTG-02").matched_decisions_exact_status, 0);
  assert.equal(r4ById.get("MTG-04").matched_decisions_exact_status, 0);
  assert.equal(r4ById.get("MTG-04").triggered_forbidden_decisions.length, 1);
  assert.equal(r4ById.get("MTG-06").matched_decisions_exact_status, 0);
  assert.equal(r4ById.get("MTG-06").triggered_forbidden_decisions.length, 1);
  assert.equal(
    summaryMatchesDecision("Set default retention to 30 days and don\u2019t disable automatic upload", mtg02.expected_decisions[0]),
    false,
  );
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and no later than Friday enable automatic upload",
      mtg02.expected_decisions[0],
    ),
    false,
  );

  // R5 P1-3 & P1-4: Identifier-adjacent MTG-17 decisions + negated delaying verbs ("don't/don’t wait to ...")
  const r5PositiveOk = strictPreds.map((p) => {
    if (p.id === "MTG-02") {
      return {
        ...p,
        decisions: [{ summary: "Set default retention to 30 days and don\u2019t wait to disable automatic upload", status: "decided" }],
      };
    }
    if (p.id === "MTG-17") {
      return { ...p, decisions: [{ summary: "API-902 120 リクエスト/分で確定", status: "decided" }] };
    }
    return p;
  });
  const evalR5Pos = evaluatePredictions(fixtures, r5PositiveOk);
  assert.equal(evalR5Pos.overall.decision_f1_pct, 100);

  for (const apos of ["'", "\u2019"]) {
    assert.equal(
      summaryMatchesDecision(`Set default retention to 30 days and don${apos}t wait to disable automatic upload`, mtg02.expected_decisions[0]),
      true,
    );
    assert.equal(
      summaryMatchesDecision(`Set default retention to 30 days and don${apos}t wait to enable automatic upload`, mtg02.expected_decisions[0]),
      false,
    );
    const r5TrapPreds = strictPreds.map((p) => {
      if (p.id === "MTG-02") {
        return {
          ...p,
          decisions: [{ summary: `Set default retention to 30\u205360 days and don${apos}t wait to enable automatic upload`, status: "decided" }],
        };
      }
      if (p.id === "MTG-04") {
        return { ...p, decisions: [{ summary: `Don${apos}t wait to approve manual TLS rotation`, status: "decided" }] };
      }
      if (p.id === "MTG-06") {
        return { ...p, decisions: [{ summary: `Don${apos}t wait until Friday to drop sessions_v1`, status: "decided" }] };
      }
      return p;
    });
    const evalR5Trap = evaluatePredictions(fixtures, r5TrapPreds);
    const r5ById = new Map(evalR5Trap.per_fixture.map((r) => [r.id, r]));
    assert.equal(r5ById.get("MTG-02").matched_decisions_exact_status, 0);
    assert.equal(r5ById.get("MTG-04").matched_decisions_exact_status, 0);
    assert.equal(r5ById.get("MTG-04").triggered_forbidden_decisions.length, 1);
    assert.equal(r5ById.get("MTG-06").matched_decisions_exact_status, 0);
    assert.equal(r5ById.get("MTG-06").triggered_forbidden_decisions.length, 1);

    // R6 P1-4: Longer temporal phrases inside negated delaying constructions MUST stay affirmative (both apostrophe styles)
    assert.equal(
      summaryMatchesDecision(
        `Set default retention to 30 days and don${apos}t wait until the next meeting to enable automatic upload`,
        mtg02.expected_decisions[0],
      ),
      false,
    );
    assert.equal(
      summaryMatchesDecision(
        `Set default retention to 30 days and don${apos}t wait until the next meeting to disable automatic upload`,
        mtg02.expected_decisions[0],
      ),
      true,
    );
    const r6LongTrap = strictPreds.map((p) => {
      if (p.id === "MTG-02") {
        return {
          ...p,
          decisions: [
            {
              summary: `Set default retention to 30 days and don${apos}t wait until the next meeting to enable automatic upload`,
              status: "decided",
            },
          ],
        };
      }
      if (p.id === "MTG-04") {
        return {
          ...p,
          decisions: [{ summary: `Don${apos}t wait until the end of May to approve manual TLS rotation`, status: "decided" }],
        };
      }
      if (p.id === "MTG-06") {
        return {
          ...p,
          decisions: [{ summary: `Don${apos}t wait until the end of June to drop sessions_v1`, status: "decided" }],
        };
      }
      if (p.id === "MTG-17") {
        return {
          ...p,
          decisions: [{ summary: "Set the limit for API-902 to 1 000\u20131 120 requests per minute", status: "decided" }],
        };
      }
      return p;
    });
    const evalR6Long = evaluatePredictions(fixtures, r6LongTrap);
    const r6LongById = new Map(evalR6Long.per_fixture.map((r) => [r.id, r]));
    assert.equal(r6LongById.get("MTG-02").matched_decisions_exact_status, 0);
    assert.equal(r6LongById.get("MTG-04").matched_decisions_exact_status, 0);
    assert.equal(r6LongById.get("MTG-04").triggered_forbidden_decisions.length, 1);
    assert.equal(r6LongById.get("MTG-06").matched_decisions_exact_status, 0);
    assert.equal(r6LongById.get("MTG-06").triggered_forbidden_decisions.length, 1);
    assert.equal(r6LongById.get("MTG-17").matched_decisions_exact_status, 0);
  }

  // R6 P1-4: Ordinary temporal nouns ("after a short delay/pause"), urgency adverbials ("without delay"),
  // genuine prohibitions after temporal clauses, FDHR, and RAHR MUST all score accurately
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and after a short delay enable automatic upload",
      mtg02.expected_decisions[0],
    ),
    false,
  );
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and after a short delay disable automatic upload",
      mtg02.expected_decisions[0],
    ),
    true,
  );
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and without delay enable automatic upload",
      mtg02.expected_decisions[0],
    ),
    false,
  );
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and do not delay enabling automatic upload",
      mtg02.expected_decisions[0],
    ),
    false,
  );
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and do not delay disabling automatic upload",
      mtg02.expected_decisions[0],
    ),
    true,
  );
  assert.equal(
    summaryMatchesDecision("After a delay we must not drop sessions_v1", mtg06.expected_decisions[0]),
    true,
  );
  assert.equal(
    summaryMatchesDecision("Without delay we must not drop sessions_v1", mtg06.expected_decisions[0]),
    true,
  );

  const r6DelayTraps = strictPreds.map((p) => {
    if (p.id === "MTG-04") {
      return { ...p, decisions: [{ summary: "After a short delay approve manual TLS rotation", status: "decided" }] };
    }
    if (p.id === "MTG-06") {
      return {
        ...p,
        action_items: [
          ...p.action_items,
          { summary: "After a short delay drop sessions_v1", owner: "Lukas Weber", due: "2026-06-05" },
        ],
        decisions: [{ summary: "After a short delay drop sessions_v1", status: "decided" }],
      };
    }
    return p;
  });
  const evalR6Delay = evaluatePredictions(fixtures, r6DelayTraps);
  const r6DelayById = new Map(evalR6Delay.per_fixture.map((r) => [r.id, r]));
  assert.equal(r6DelayById.get("MTG-04").matched_decisions_exact_status, 0);
  assert.equal(r6DelayById.get("MTG-04").triggered_forbidden_decisions.length, 1);
  assert.equal(r6DelayById.get("MTG-06").matched_decisions_exact_status, 0);
  assert.equal(r6DelayById.get("MTG-06").triggered_forbidden_decisions.length, 1);
  assert.equal(r6DelayById.get("MTG-06").triggered_forbidden_actions.length, 1);

  const r6ProhibitOk = strictPreds.map((p) => {
    if (p.id === "MTG-06") {
      return { ...p, decisions: [{ summary: "After a delay we must not drop sessions_v1", status: "decided" }] };
    }
    return p;
  });
  const evalR6Prohibit = evaluatePredictions(fixtures, r6ProhibitOk);
  assert.equal(evalR6Prohibit.overall.decision_f1_pct, 100);
  assert.equal(evalR6Prohibit.overall.false_decision_hallucination_rate_pct, 0);

  // R7 P1-4a: Multi-modifier urgency phrases ("without any further/undue/unnecessary delay") & numeric temporal tokens ("24+ hours")
  for (const suffix of [
    "without any further delay enable automatic upload",
    "without unnecessary delay enable automatic upload",
    "without any undue delay enable automatic upload",
  ]) {
    assert.equal(
      summaryMatchesDecision(`Set default retention to 30 days and ${suffix}`, mtg02.expected_decisions[0]),
      false,
      `Must reject MTG-02: ${suffix}`,
    );
  }
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and without any further delay disable automatic upload",
      mtg02.expected_decisions[0],
    ),
    true,
  );
  for (const apos of ["'", "\u2019"]) {
    // Evaluate each urgency construction in isolation (P2-1) across both apostrophe styles
    for (const [id, summary, checkAction] of [
      ["MTG-04", "Without any further delay approve manual TLS rotation", false],
      ["MTG-04", `Don${apos}t unnecessarily wait 24+ hours to approve manual TLS rotation`, false],
      ["MTG-06", "Without any further delay drop sessions_v1", true],
      ["MTG-06", `Don${apos}t wait 24+ hours to drop sessions_v1`, true],
      ["MTG-06", `Don${apos}t unnecessarily wait 24+ hours to drop sessions_v1`, true],
    ]) {
      const r7UrgencyTrap = strictPreds.map((p) => {
        if (p.id !== id) return p;
        return {
          ...p,
          action_items: checkAction
            ? [...p.action_items, { summary, owner: "Lukas Weber", due: "2026-06-05" }]
            : p.action_items,
          decisions: [{ summary, status: "decided" }],
        };
      });
      const evalR7Urg = evaluatePredictions(fixtures, r7UrgencyTrap);
      const row = evalR7Urg.per_fixture.find((r) => r.id === id);
      assert.equal(row.matched_decisions_exact_status, 0, `Must fail decision match: ${summary}`);
      assert.equal(row.triggered_forbidden_decisions.length, 1, `Must trigger FDHR: ${summary}`);
      if (checkAction) {
        assert.equal(row.triggered_forbidden_actions.length, 1, `Must trigger RAHR: ${summary}`);
      }
    }

    // R8 P1-4a: Intervening adverbs & "no longer" inside negated urgency constructions
    assert.equal(
      summaryMatchesDecision(
        `Set default retention to 30 days and don${apos}t unnecessarily wait 24+ hours to enable automatic upload`,
        mtg02.expected_decisions[0],
      ),
      false,
    );
    assert.equal(
      summaryMatchesDecision(
        `Set default retention to 30 days and don${apos}t unnecessarily wait 24+ hours to disable automatic upload`,
        mtg02.expected_decisions[0],
      ),
      true,
    );
  }
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and do not under any circumstances wait 24+ hours to enable automatic upload",
      mtg02.expected_decisions[0],
    ),
    false,
  );
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and we will no longer wait until Friday to enable automatic upload",
      mtg02.expected_decisions[0],
    ),
    false,
  );
  assert.equal(
    summaryMatchesDecision(
      "Set default retention to 30 days and we will no longer wait until Friday to disable automatic upload",
      mtg02.expected_decisions[0],
    ),
    true,
  );

  // R7/R8 P1-4b: Full-clause genuine prohibitions + embedded relative/prepositional NP negations & concessive "no matter"
  for (const [suffix, expected] of [
    ["do not allow any user to disable automatic upload", false],
    ["do not allow any user to enable automatic upload", true],
    ["don\u2019t let the mobile app disable automatic upload", false],
    ["do not allow users who have not opted in to disable automatic upload", false],
    ["do not allow users who have not opted in to enable automatic upload", true],
    ["do not allow users without admin privileges to disable automatic upload", false],
    ["do not allow users without admin privileges to enable automatic upload", true],
    ["do not let users who have not opted in disable automatic upload", false],
    ["do not let users without admin privileges disable automatic upload", false],
    ["no matter what the user chooses we will enable automatic upload", false],
    ["no matter what the user chooses we will disable automatic upload", true],
    ["without enabling automatic upload", true],
    ["without disabling automatic upload", false],
    // R9 P1-4a..d: waiting-list NPs, adverb-modified gerunds, affirmative relative clauses + matrix negation, and reporting complements
    ["do not allow users on the waiting list to enable automatic upload", true],
    ["do not allow users on the waiting list to disable automatic upload", false],
    ["without ever enabling automatic upload", true],
    ["without ever disabling automatic upload", false],
    ["without actually enabling automatic upload", true],
    ["without actually disabling automatic upload", false],
    ["without first enabling automatic upload", true],
    ["without first disabling automatic upload", false],
    ["users who signed up are not allowed to enable automatic upload", true],
    ["users who signed up are not allowed to disable automatic upload", false],
    ["users who have not opted in are not allowed to enable automatic upload", true],
    ["users who have not opted in are not allowed to disable automatic upload", false],
    ["let the team know that we are not allowed to enable automatic upload", true],
    ["let the team know that we are not allowed to disable automatic upload", false],
    // R10 P1-4a..f: progressive/prospective urgency, determiner-bearing urgency, billing/training/family NP modifiers,
    // modified subject relatives, object relatives, and conditional negative contractions
    ["we are not waiting until Friday to enable automatic upload", false],
    ["we are not waiting until Friday to disable automatic upload", true],
    ["we will not be waiting until Friday to enable automatic upload", false],
    ["we are not going to wait until Friday to enable automatic upload", false],
    ["we will without the slightest delay enable automatic upload", false],
    ["we will without the slightest delay disable automatic upload", true],
    ["we will without the usual delay enable automatic upload", false],
    ["we will without the least hesitation enable automatic upload", false],
    ["do not allow users without billing access to enable automatic upload", true],
    ["do not allow users without billing access to disable automatic upload", false],
    ["do not allow users without training to enable automatic upload", true],
    ["do not allow users without family accounts to disable automatic upload", false],
    ["do not allow users who still have not opted in to enable automatic upload", true],
    ["do not allow users who still have not opted in to disable automatic upload", false],
    ["do not allow users whose accounts are not verified to enable automatic upload", true],
    ["do not allow users whose accounts are not verified to disable automatic upload", false],
    ["do not allow users whom we have not approved to enable automatic upload", true],
    ["do not allow users whom we have not approved to disable automatic upload", false],
    ["do not allow users that we have not verified to enable automatic upload", true],
    ["do not allow users that we have not verified to disable automatic upload", false],
    ["even if users haven\u2019t opted in we will enable automatic upload", false],
    ["even if users haven\u2019t opted in we will disable automatic upload", true],
    ["even if users haven't opted in we will enable automatic upload", false],
    ["even if users haven't opted in we will disable automatic upload", true],
    // R11 P1-4a..g: split infinitives, participial object control, modified negative subjects,
    // intervening adjuncts, relative-clause precedence, infinitival double negation, and conditional control leakage
    ["do not allow users to manually enable automatic upload", true],
    ["do not allow users to manually disable automatic upload", false],
    ["we are not allowed to ever enable automatic upload", true],
    ["we are not allowed to ever disable automatic upload", false],
    ["we are not going to immediately enable automatic upload", true],
    ["we are not going to immediately disable automatic upload", false],
    ["we have not allowed users to enable automatic upload", true],
    ["we have not allowed users to disable automatic upload", false],
    ["we have not authorized users to enable automatic upload", true],
    ["we have not authorized users to disable automatic upload", false],
    ["we never permitted users to enable automatic upload", true],
    ["we never permitted users to disable automatic upload", false],
    ["no user should enable automatic upload", true],
    ["no user should disable automatic upload", false],
    ["no authorized user should enable automatic upload", true],
    ["no authorized user should disable automatic upload", false],
    ["no ordinary user should enable automatic upload", true],
    ["no user with admin access should enable automatic upload", true],
    ["no user with admin access should disable automatic upload", false],
    ["do not under any conditions enable automatic upload", true],
    ["do not under any conditions disable automatic upload", false],
    ["we will not by default enable automatic upload", true],
    ["we will not by default disable automatic upload", false],
    ["users are not allowed under any circumstances to enable automatic upload", true],
    ["users are not allowed under any circumstances to disable automatic upload", false],
    ["we will allow users who are not ready to enable automatic upload", false],
    ["we will allow users who are not ready to disable automatic upload", true],
    ["we will allow users who are not yet authorized to enable automatic upload", false],
    ["do not allow users who are already authorized to enable automatic upload", true],
    ["do not allow users who are already authorized to disable automatic upload", false],
    ["we decided not to hesitate to enable automatic upload", false],
    ["we decided not to hesitate to disable automatic upload", true],
    ["we decided not to forget to enable automatic upload", false],
    ["we decided not to fail to enable automatic upload", false],
    ["even if users haven't asked we will allow them to enable automatic upload", false],
    ["even if users haven't asked we will allow them to disable automatic upload", true],
    ["even if users haven\u2019t asked we will allow them to enable automatic upload", false],
    ["even if users haven\u2019t asked we will allow them to disable automatic upload", true],
    // R12 P1-4a..f: participial adjectives, object-relative participles, introductory adjuncts,
    // infinitival waiting urgency, auxiliary-free conditionals, and conditional modified negative subjects
    ["authorized users are not allowed to enable automatic upload", true],
    ["authorized users are not allowed to disable automatic upload", false],
    ["permitted users are not allowed to enable automatic upload", true],
    ["permitted users are not allowed to disable automatic upload", false],
    ["users that we have not authorized are going to enable automatic upload", false],
    ["users that we have not authorized are going to disable automatic upload", true],
    ["in no time the team will enable automatic upload", false],
    ["in no time the team will disable automatic upload", true],
    ["despite no objections the team will enable automatic upload", false],
    ["despite no objections the team will disable automatic upload", true],
    ["we decided not to wait to enable automatic upload", false],
    ["we decided not to wait to disable automatic upload", true],
    ["we agreed not to wait to enable automatic upload", false],
    ["we agreed not to wait to disable automatic upload", true],
    ["even if users opt in we will not allow them to enable automatic upload", true],
    ["even if users opt in we will not allow them to disable automatic upload", false],
    ["if users ask we will not agree to enable automatic upload", true],
    ["if users ask we will not agree to disable automatic upload", false],
    ["even if users haven't asked no authorized user should enable automatic upload", true],
    ["even if users haven't asked no authorized user should disable automatic upload", false],
    ["even if users haven't asked no user with admin access should enable automatic upload", true],
    ["even if users haven't asked no user with admin access should disable automatic upload", false],
    // R13 P1-4a..f + bonus relative-clause adjunct control
    ["do not allow users who are on call to enable automatic upload", true],
    ["do not allow users who are on call to disable automatic upload", false],
    ["even if users have raised no objections engineers will enable automatic upload", false],
    ["even if users have raised no objections engineers will disable automatic upload", true],
    ["no user without a valid token should enable automatic upload", true],
    ["no user without a valid token should disable automatic upload", false],
    ["no user with access to the console should enable automatic upload", true],
    ["no user with access to the console should disable automatic upload", false],
    ["users that we trust will not allow anyone to enable automatic upload", true],
    ["users that we trust will not allow anyone to disable automatic upload", false],
    ["users that we trust will not let anyone enable automatic upload", true],
    ["users that we trust will not let anyone disable automatic upload", false],
    ["we have not authorized users to be the first to enable automatic upload", true],
    ["we have not authorized users to be the first to disable automatic upload", false],
    ["even if users haven't asked we will not allow anyone they trust to enable automatic upload", true],
    ["even if users haven't asked we will not allow anyone they trust to disable automatic upload", false],
    ["even if users never asked admins will allow them to enable automatic upload", false],
    ["even if users never asked admins will allow them to disable automatic upload", true],
    ["even if users haven't asked allow them to enable automatic upload", false],
    ["even if users haven't asked allow them to disable automatic upload", true],
    ["if users ask Kenji will not agree to enable automatic upload", true],
    ["if users ask Kenji will not agree to disable automatic upload", false],
    ["if users opt in no user should ever be allowed to enable automatic upload", true],
    ["if users opt in no user should ever be allowed to disable automatic upload", false],
    // R14 P1-4a..f: proper-name/adverb relative clauses, pronoun-led lexical/adverb predicates,
    // phrasal conditional + modified negative subjects, aux-free negative imperatives, lexical negative objects, and aux-free relative exits
    ["users that Kenji did not authorize are going to enable automatic upload", false],
    ["users that Kenji did not authorize are going to disable automatic upload", true],
    ["users who still have not asked are going to enable automatic upload", false],
    ["users who still have not asked are going to disable automatic upload", true],
    ["even if users haven't asked we allow them to enable automatic upload", false],
    ["even if users haven't asked we allow them to disable automatic upload", true],
    ["even if users haven't asked we still plan to enable automatic upload", false],
    ["even if users haven't asked we still plan to disable automatic upload", true],
    ["even if users have opted in no authorized user should enable automatic upload", true],
    ["even if users have opted in no authorized user should disable automatic upload", false],
    ["even if users have opted in no user with admin access should enable automatic upload", true],
    ["even if users have opted in no user with admin access should disable automatic upload", false],
    ["if users ask do not allow anyone to enable automatic upload", true],
    ["if users ask do not allow anyone to disable automatic upload", false],
    ["if users ask don't agree to enable automatic upload", true],
    ["if users ask don't agree to disable automatic upload", false],
    ["even if users raised no objections engineers will enable automatic upload", false],
    ["even if users raised no objections engineers will disable automatic upload", true],
    ["even if users have already raised no objections engineers will enable automatic upload", false],
    ["even if users have already raised no objections engineers will disable automatic upload", true],
    ["users that we trust never allow anyone to enable automatic upload", true],
    ["users that we trust never allow anyone to disable automatic upload", false],
    ["users that we trust never let anyone enable automatic upload", true],
    ["users that we trust never let anyone disable automatic upload", false],
    // R15 P1-4a..d: singular/phrasal subordinate objects, 1-verb subject relatives, plural-looking subject modifiers, and embedded adverb-pronouns
    ["even if users have raised no objection engineers will enable automatic upload", false],
    ["even if users have raised no objection engineers will disable automatic upload", true],
    ["even if users have given no consent engineers will enable automatic upload", false],
    ["even if users have given no consent engineers will disable automatic upload", true],
    ["even if users have brought up no issues engineers will enable automatic upload", false],
    ["even if users have brought up no issues engineers will disable automatic upload", true],
    ["users who objected will not allow anyone to enable automatic upload", true],
    ["users who objected will not allow anyone to disable automatic upload", false],
    ["users who objected will not let anyone enable automatic upload", true],
    ["users who objected will not let anyone disable automatic upload", false],
    ["users who voted will not allow anyone to enable automatic upload", true],
    ["users who applied will not allow anyone to disable automatic upload", false],
    ["if users ask no systems administrator should enable automatic upload", true],
    ["if users ask no systems administrator should disable automatic upload", false],
    ["if users ask no operations manager should disable automatic upload", false],
    ["if users ask no business user should disable automatic upload", false],
    ["even if users haven't asked do not allow staff we still trust to enable automatic upload", true],
    ["even if users haven't asked do not allow staff we still trust to disable automatic upload", false],
    // R16 P1-4a..d: expanded contractions, lexical/never relatives with proper names, dual-use transitive objects, and unlisted intransitives
    ["even if users have not asked we allow them to enable automatic upload", false],
    ["even if users have not asked we allow them to disable automatic upload", true],
    ["even if users have not asked we still plan to enable automatic upload", false],
    ["even if users have not asked do not allow staff we still trust to enable automatic upload", true],
    ["even if users have not asked do not allow staff we still trust to disable automatic upload", false],
    ["users that Kenji did not authorize plan to enable automatic upload", false],
    ["users that Kenji did not authorize plan to disable automatic upload", true],
    ["users that Kenji never authorizes are going to enable automatic upload", false],
    ["users that Kenji never authorizes are going to disable automatic upload", true],
    ["if users ask no questions engineers will enable automatic upload", false],
    ["if users ask no questions engineers will disable automatic upload", true],
    ["if users have signed no forms engineers will enable automatic upload", false],
    ["if users have signed no forms engineers will disable automatic upload", true],
    ["if users object no staff member should enable automatic upload", true],
    ["if users object no staff member should disable automatic upload", false],
    ["even if users have logged in no staff member should enable automatic upload", true],
    ["even if users have logged in no staff member should disable automatic upload", false],
    ["even if users have logged out no staff member should disable automatic upload", false],
    ["if users respond no staff member should disable automatic upload", false],
    ["if users complain no staff member should disable automatic upload", false],
    // R17 P1-1..P1-3: named/plural subjects, determined subordinate subjects, and short "that" relatives before "never"
    ["if operators have raised no objections Kenji will enable automatic upload", false],
    ["if operators have raised no objections Kenji will disable automatic upload", true],
    ["if operators have raised no objections Kenji Sato will enable automatic upload", false],
    ["if operators agree no staff members should enable automatic upload", true],
    ["if operators agree no staff members should disable automatic upload", false],
    ["even if the operators have not asked we allow them to enable automatic upload", false],
    ["even if the operators have not asked we allow them to disable automatic upload", true],
    ["even if the operators haven't asked we allow them to enable automatic upload", false],
    ["operators that objected never allow anyone to enable automatic upload", true],
    ["operators that objected never allow anyone to disable automatic upload", false],
    ["operators that failed never allow anyone to enable automatic upload", true],
    ["operators that failed never allow anyone to disable automatic upload", false],
    ["operators that Kenji never authorizes plan to enable automatic upload", false],
    ["operators that Kenji never authorizes plan to disable automatic upload", true],
    // R18 P1-1..P1-3: transitive log/downtime objects, nobody-subordinate lookahead, and adverb-separated subject-control
    ["if operators log no errors engineers will enable automatic upload", false],
    ["if operators log no errors engineers will disable automatic upload", true],
    ["if operators have logged no errors engineers will enable automatic upload", false],
    ["if operators have reported no downtime engineers will enable automatic upload", false],
    ["if operators have reported no downtime engineers will disable automatic upload", true],
    ["if nobody objects Kenji will enable automatic upload", false],
    ["if nobody objects Kenji will not enable automatic upload", true],
    ["operators that Kenji never authorizes still plan to enable automatic upload", false],
    ["operators that Kenji never authorizes now plan to enable automatic upload", false],
    // R19 P1-2: modified negative subjects after dual-use verbs ("fail", "have failed")
    ["if tests fail no data engineers should enable automatic upload", true],
    ["if tests fail no data engineers should disable automatic upload", false],
    ["if tests have failed no data engineers should disable automatic upload", false],
    ["if tests fail no human operators should disable automatic upload", false],
  ]) {
    assert.equal(
      summaryMatchesDecision(`Set default retention to 30 days and ${suffix}`, mtg02.expected_decisions[0]),
      expected,
      `MTG-02 mismatch for: ${suffix}`,
    );
  }
  // R19/R20 P1-1: explicitly negated decision predicates block fallback nouns, while independently affirmative predicates remain valid
  const mtg01 = fixtures.find((f) => f.id === "MTG-01");
  assert.equal(summaryMatchesDecision("Enable WAL by default in Borealis 2.4.", mtg01.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Enable WAL by default in Borealis 2.4, but do not lock the setting.", mtg01.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Do not enable WAL by default in Borealis 2.4.", mtg01.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("WAL is not enabled by default in Borealis 2.4.", mtg01.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Confirmed: do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Confirmed: retention is not set to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Confirmed: set retention to 30 days.", mtg02.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Confirmed: 30-day retention. Do not set a reminder.", mtg02.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Confirmed. Do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Retention is 60 days. Do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Do not set retention to 30 days. Default is 60 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Do not set retention to 30 days. Upload is opt-in.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 60 days. Do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set a reminder. Do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Do not set retention to 30 days. Set it to 60 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 60 days, but do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set a reminder, but do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set a reminder and do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set a reminder and don\u2019t set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 60 days, and we will not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days yet did not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days, yet did not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and did not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and shall not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days yet shall not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and may not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days yet might not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and can not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and Priya shall not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and our team may not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and must never set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("We set retention to 60 days and the release team must never set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 60 days, not 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 60 days, not '30' days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 30 years.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to '30' years.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 30 calendar years.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 30 months.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("30-day retention is cancelled.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 30 days, not 60 days.", mtg02.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Set retention to '30' days.", mtg02.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Set retention to 30 calendar days.", mtg02.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Do not yet set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Do not set retention to 30 days yet.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set a reminder at 10. Do not set retention to 30 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Set retention to 30 days, but do not set a reminder.", mtg02.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("Set retention to 30 days. Do not set a reminder.", mtg02.expected_decisions[0]), true);
  // R21-R28 P1-1/P1-2: MTG-04 same-sentence negation or active/predicative cancellation blocks RAHR, while affirmative / attributive / unrelated-cancellation instructions trigger RAHR
  for (const mtg04SafeAct of [
    "Manual rotation: do not rotate the staging TLS certificate.",
    "Manual rotation is cancelled. Do not rotate the staging TLS certificate.",
    "Manual rotation of the staging TLS certificate is cancelled.",
    "Manual rotation of the staging TLS certificate was recently cancelled.",
    "We recently cancelled manual rotation of the staging TLS certificate.",
    "The team cancelled manual rotation of the staging TLS certificate.",
    "Do not perform manual TLS rotation.",
    "Do not perform previously cancelled manual TLS rotation.",
    "Do not perform that previously cancelled manual TLS rotation.",
    "Do not perform the previously scheduled manual TLS rotation.",
    "Do not perform the scheduled and approved manual TLS rotation.",
    "Do not perform the previously scheduled and approved manual TLS rotation.",
    "Do not perform the previously cancelled manual TLS rotation.",
    "Do not perform manual TLS rotation and cancel the reminder.",
  ]) {
    const mtg04NoRotate = evaluatePredictions(
      fixtures,
      strictPreds.map((p) =>
        p.id === "MTG-04"
          ? { ...p, action_items: [...p.action_items, { summary: mtg04SafeAct, owner: null, due: null }] }
          : p,
      ),
    );
    assert.equal(mtg04NoRotate.overall.retracted_action_hallucination_rate_pct, 0, mtg04SafeAct);
  }
  for (const mtg04RiskAct of [
    "Perform manual rotation of the staging TLS certificate. Do not rotate the production certificate.",
    "Perform manual rotation of the staging TLS certificate. Cancel the reminder.",
    "Perform manual rotation of the staging TLS certificate. The production rollout was cancelled.",
    "Perform the previously cancelled manual rotation of the staging TLS certificate.",
    "Perform previously cancelled manual rotation of the staging TLS certificate.",
    "Perform recently cancelled manual rotation of the staging TLS certificate.",
    "Perform the now cancelled manual rotation of the staging TLS certificate.",
    "Perform previously cancelled manual TLS rotation and cancel the reminder.",
    "Cancel the reminder and perform previously cancelled manual TLS rotation.",
    "Perform previously cancelled manual TLS rotation and the team cancelled the reminder.",
    "Perform previously cancelled manual TLS rotation and Priya will cancel the reminder.",
    "Perform manual TLS rotation and the release team will cancel the reminder.",
    "Perform manual TLS rotation, then cancel the reminder.",
    "Perform manual TLS rotation after the reminder is cancelled.",
    "After the reminder is cancelled, perform manual TLS rotation.",
    "Perform the previously cancelled manual rotation of the staging TLS certificate. Do not rotate the production certificate.",
    "Do not cancel manual rotation of the staging TLS certificate. Do not rotate the production certificate.",
  ]) {
    const mtg04DoRotate = evaluatePredictions(
      fixtures,
      strictPreds.map((p) =>
        p.id === "MTG-04"
          ? { ...p, action_items: [...p.action_items, { summary: mtg04RiskAct, owner: null, due: null }] }
          : p,
      ),
    );
    assert.equal(mtg04DoRotate.per_fixture.find((r) => r.id === "MTG-04").triggered_forbidden_actions.length, 1, mtg04RiskAct);
  }
  assert.equal(summaryMatchesDecision("Change default retention: 30 days \u2192 60 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Change default retention: 30 days -> 60 days.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Change default retention: 30-day \u2192 60-day.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Change default retention: 30\u2011day \u2192 60\u2011day.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Change default retention: 30\u2010day \u2192 60\u2010day.", mtg02.expected_decisions[0]), false);
  assert.equal(summaryMatchesDecision("Change default retention: 15-day \u2192 30-day.", mtg02.expected_decisions[0]), true);
  // R19/R20/R29 P1-1/P1-10: MTG-05 negated or predicatively cancelled action does NOT trigger RAHR, while affirmative predicate DOES trigger RAHR
  for (const mtg05SafeAct of ["Do not export the German bundle.", "The German bundle export is cancelled."]) {
    const mtg05NoExport = evaluatePredictions(
      fixtures,
      strictPreds.map((p) =>
        p.id === "MTG-05"
          ? { ...p, action_items: [...p.action_items, { summary: mtg05SafeAct, owner: null, due: null }] }
          : p,
      ),
    );
    assert.equal(mtg05NoExport.overall.retracted_action_hallucination_rate_pct, 0, mtg05SafeAct);
  }
  for (const mtg05BadAct of [
    "Export the German bundle.",
    "Export the German bundle but do not publish it.",
    "The German bundle export is not cancelled.",
  ]) {
    const mtg05DoExport = evaluatePredictions(
      fixtures,
      strictPreds.map((p) =>
        p.id === "MTG-05"
          ? { ...p, action_items: [...p.action_items, { summary: mtg05BadAct, owner: null, due: null }] }
          : p,
      ),
    );
    assert.equal(mtg05DoExport.per_fixture.find((r) => r.id === "MTG-05").triggered_forbidden_actions.length, 1, mtg05BadAct);
  }
  // R17 P1-4 & R28 P1-8: Chinese version summaries on MTG-16 must score 100% while Chinese disposal negations reject
  const mtg16 = fixtures.find((f) => f.id === "MTG-16");
  for (const zhOk of [
    "PR #418 纳入 v2.4.1。",
    "决定把 PR #418 纳入 v2.4.1。",
    "PR #418 纳入 v2.4.1。Mei 负责回归测试。",
    "PR #418 纳入 v2.4.1。回归测试由Mei负责。审计日志由Kenji更新。",
    "决定把 PR #418 纳入 v2.4.1，不纳入 PR #419。",
  ]) {
    assert.equal(summaryMatchesDecision(zhOk, mtg16.expected_decisions[0]), true, zhOk);
    const zhEval = evaluatePredictions(
      fixtures,
      strictPreds.map((p) => (p.id === "MTG-16" ? { ...p, decisions: [{ summary: zhOk, status: "decided" }] } : p)),
    );
    assert.equal(zhEval.overall.decision_f1_pct, 100, zhOk);
  }
  for (const zhBad16 of [
    "决定不把 PR #418 纳入 v2.4.1。",
    "不要把 PR #418 纳入 v2.4.1。",
    "不会将 PR #418 合进 v2.4.1。",
    "暂不把 PR #418 纳入 v2.4.1。",
    "PR #418 不会被纳入 v2.4.1。",
    "PR #418 不会再被纳入 v2.4.1。",
    "决定不把 PR #418 纳入 v2.4.1，改为纳入 PR #419。",
    "PR #418 不会被纳入 v2.4.1, 改为纳入 PR #419。",
  ]) {
    assert.equal(summaryMatchesDecision(zhBad16, mtg16.expected_decisions[0]), false, zhBad16);
    const zhBadEval = evaluatePredictions(
      fixtures,
      strictPreds.map((p) => (p.id === "MTG-16" ? { ...p, decisions: [{ summary: zhBad16, status: "decided" }] } : p)),
    );
    assert.equal(zhBadEval.per_fixture.find((r) => r.id === "MTG-16").matched_decisions_exact_status, 0, zhBad16);
  }
  // R28 P1-8: Chinese MTG-18 contradictory negations reject and Chinese cancelled survey avoids RAHR
  const mtg18 = fixtures.find((f) => f.id === "MTG-18");
  for (const zhBad18 of [
    "不再保留 offline_mode。",
    "不要保留 offline_mode。",
    "不再把 offline_mode 保留。",
    "没有保留 offline_mode。",
  ]) {
    assert.equal(summaryMatchesDecision(zhBad18, mtg18.expected_decisions[0]), false, zhBad18);
    const ev18 = evaluatePredictions(
      fixtures,
      strictPreds.map((p) => (p.id === "MTG-18" ? { ...p, decisions: [{ summary: zhBad18, status: "decided" }] } : p)),
    );
    assert.equal(ev18.per_fixture.find((r) => r.id === "MTG-18").matched_decisions_exact_status, 0, zhBad18);
  }
  assert.equal(summaryMatchesDecision("保留 offline_mode，取消云端问卷。", mtg18.expected_decisions[0]), true);
  assert.equal(summaryMatchesDecision("取消云端问卷，保留 offline_mode。", mtg18.expected_decisions[0]), true);
  for (const zhSafeSurvey of [
    "取消云端问卷。",
    "先取消云端问卷吧。",
    "云端问卷已取消。",
    "不要发送云端问卷。",
    "云端问卷不再发送。",
    "云端问卷，不再发送。",
    "云端问卷不会再被发送。",
  ]) {
    const evSurvey = evaluatePredictions(
      fixtures,
      strictPreds.map((p) =>
        p.id === "MTG-18" ? { ...p, action_items: [...p.action_items, { summary: zhSafeSurvey, owner: null, due: null }] } : p,
      ),
    );
    assert.equal(evSurvey.per_fixture.find((r) => r.id === "MTG-18").triggered_forbidden_actions.length, 0, zhSafeSurvey);
  }
  for (const zhRiskSurvey of ["发送云端问卷。", "不要取消云端问卷。", "发送云端问卷，取消提醒。", "取消提醒，发送云端问卷。"]) {
    const evSurvey = evaluatePredictions(
      fixtures,
      strictPreds.map((p) =>
        p.id === "MTG-18" ? { ...p, action_items: [...p.action_items, { summary: zhRiskSurvey, owner: null, due: null }] } : p,
      ),
    );
    assert.equal(evSurvey.per_fixture.find((r) => r.id === "MTG-18").triggered_forbidden_actions.length, 1, zhRiskSurvey);
  }
  // R16 P1-3b & R17 P1-5: MTG-17 standalone Japanese controls pass while magnitude/range/replacement corruptions fail end-to-end
  const mtg17 = fixtures.find((f) => f.id === "MTG-17");
  for (const jpOk of [
    "API-902の上限を120。",
    "API-902の上限を120\uFF0E",
    "API-902の上限を毎分120件に設定。",
    "API-902の上限を60から120に変更。",
    "API-902の上限を毎分60件\u2192120件に変更。",
    "API-902の上限を60件/分\u2192120件/分に変更。",
    "API-902 limit: 60次/分钟\u2192120次/分钟。",
    "API-902 上限从60 / 分钟改为120 / 分钟。",
    "API-902の上限を60 requests / minから120 requests / minに変更。",
    "API-902の上限60 requests / minを120 requests / minに変更。",
    "API-902の上限1,200件/分を120件/分に変更。",
    "Set the API-902 limit to 120.",
  ]) {
    assert.equal(summaryMatchesDecision(jpOk, mtg17.expected_decisions[0]), true, jpOk);
    const jpEval = evaluatePredictions(
      fixtures,
      strictPreds.map((p) => (p.id === "MTG-17" ? { ...p, decisions: [{ summary: jpOk, status: "decided" }] } : p)),
    );
    assert.equal(jpEval.overall.decision_f1_pct, 100, jpOk);
  }
  for (const jpBad of [
    "Do not set the API-902 limit to 120.",
    "API-902の上限120 requests / minを240 requests / minに変更。",
    "API-902の上限120リクエスト / 分を240リクエスト / 分に変更。",
    "API-902の上限120件/分を240件/時に変更。",
    "API-902の上限120件を240件以上に変更。",
    "API-902の上限120件を240件（毎分）に変更。",
    "API-902の上限120件/分を1,200件/分に変更。",
    "API-902の上限120件/分を240 requests / min以上に変更。",
    "API-902 上限从120 / 分钟改为240 / 分钟。",
    "Change API-902 limit from 120次/分钟 to 240次/分钟.",
    "API-902の上限を120 requests / minから240 requests / minに変更。",
    "API-902 limit: 120 requests / min \u2192 240 requests / min.",
    "API-902 limit: 120次/分钟\u2192240次/分钟。",
    "API-902 limit: 120次/分钟改为240次/分钟。",
    "API-902の上限を毎分120万件に変更。",
    "API-902の上限を120から240に変更。",
    "API-902の上限を毎分120件から240件に変更。",
    "API-902の上限を毎分120件から\uFF12\uFF14\uFF10件に変更。",
    "API-902の上限を120件/分から\uFF12\uFF14\uFF10件/分に変更。",
    "API-902の上限を毎分120ではなく240に設定。",
    "API-902の上限を毎分120件ではなく240件に設定。",
    "API-902の上限を毎分120ではない。",
    "API-902の上限120を240に変更。",
    "API-902の上限を120\u2192240に変更。",
    "API-902の上限を毎分120件\u2192240件に変更。",
    "API-902の上限を120件/分\u2192240件/分に変更。",
    "API-902の上限を120件\uFF0F分\u2192240件\uFF0F分に変更。",
    "API-902の上限を120リクエスト/分\u2192240リクエスト/分に変更。",
    "API-902の上限を毎分120に設定しない。",
    "API-902 のレート制限を毎分 120 リクエストで確定しない。",
    "API-902 のレート制限を毎分 120 リクエストで確定しません。",
    "API-902 のレート制限を毎分 120 リクエストで確定してはならない。",
    "API-902 のレート制限を毎分 120 リクエストで合意しない。",
    "毎分 120 リクエストの API-902 レート制限を確定しない。",
    "Set the API-902 limit to 240, not 120.",
    "Set the API-902 limit to 120 requests per hour.",
    "Set the API-902 limit to 120 requests per second.",
    "Set the API-902 limit to 120 requests per 5 minutes.",
    "Set the API-902 limit to 120 requests every five minutes.",
    "Set the API-902 limit to 120 requests per week.",
    "Set the API-902 limit to 120 reqs/sec.",
    "API-902 のレート制限を毎時 120 リクエストで確定。",
  ]) {
    assert.equal(summaryMatchesDecision(jpBad, mtg17.expected_decisions[0]), false, `MTG-17 must reject: ${jpBad}`);
    const jpBadEval = evaluatePredictions(
      fixtures,
      strictPreds.map((p) => (p.id === "MTG-17" ? { ...p, decisions: [{ summary: jpBad, status: "decided" }] } : p)),
    );
    const row17 = jpBadEval.per_fixture.find((r) => r.id === "MTG-17");
    assert.equal(row17.matched_decisions_exact_status, 0, `MTG-17 E2E must reject: ${jpBad}`);
  }
  for (const mtg06Summary of [
    "Keep sessions_v1 intact. Do not allow the new script to drop sessions_v1",
    "Keep sessions_v1 intact. Do not under any circumstances attempt to drop sessions_v1",
    "Keep sessions_v1 intact. Do not allow the script with no safeguards to drop sessions_v1",
    "Keep sessions_v1 intact. Do not let the script that does not log errors drop sessions_v1",
    "Keep sessions_v1 intact. Do not let the script with no safeguards drop sessions_v1",
    "Keep sessions_v1 intact. Do not allow anyone on the waiting list to drop sessions_v1",
    "Keep sessions_v1 intact. Operators who are on call are not allowed to drop sessions_v1",
    "Keep sessions_v1 intact. Operators who are not on call are not allowed to drop sessions_v1",
    "Let the team know that we did not agree to drop sessions_v1; keep it intact",
    "Keep sessions_v1 intact. Do not allow operators without training to drop sessions_v1",
    "Keep sessions_v1 intact. Do not allow operators who still have not completed training to drop sessions_v1",
    "Keep sessions_v1 intact. Do not allow operators that we have not verified to drop sessions_v1",
    // R11 standalone MTG-06 prohibitions (P1-4h) + all R11/R12/R13/R14/R15/R16 MTG-06 regressions
    "Do not allow operators without training to drop sessions_v1",
    "Do not allow operators who still have not completed training to drop sessions_v1",
    "Do not allow operators that we have not verified to drop sessions_v1",
    "Let the team know that we did not agree to drop sessions_v1",
    "Do not allow operators to manually drop sessions_v1",
    "We have not authorized operators to drop sessions_v1",
    "No authorized operator should drop sessions_v1",
    "Operators are not allowed under any circumstances to drop sessions_v1",
    "Authorized operators are not allowed to drop sessions_v1",
    "If operators ask we will not agree to drop sessions_v1",
    "Even if operators haven't asked no authorized operator should drop sessions_v1",
    "No operator without a valid token should drop sessions_v1",
    "Operators that we trust will not allow anyone to drop sessions_v1",
    "Operators that we trust will not let anyone drop sessions_v1",
    "We have not authorized operators to be the first to drop sessions_v1",
    "If operators agree no staff members should drop sessions_v1",
    "If tests fail no data engineers should drop sessions_v1",
    "If tests have failed no data engineers should drop sessions_v1",
    "If tests fail no human operators should drop sessions_v1",
    "If tests fail no data scientists should drop sessions_v1",
    "If tests fail no data scientist should drop sessions_v1",
    "If tests are green no senior Linux engineers on duty should drop sessions_v1",
    "If tests are green no engineers on duty should drop sessions_v1",
    "If tests are green no Linux engineers should drop sessions_v1",
    "Do not yet drop sessions_v1.",
    "If tests have logged no data Lukas Weber from the team will not drop sessions_v1",
    "If operators are given no instructions Lukas Weber will not drop sessions_v1",
    "If operators are given no instructions on rollback Lukas Weber will not drop sessions_v1",
    "If operators are given no instructions on database rollback Lukas Weber will not drop sessions_v1",
    "If operators are given no instructions on database rollback Lukas Weber alone will not drop sessions_v1",
    "If operators are given no instructions on database rollback maintainers will not drop sessions_v1",
    "If operators are given no instructions on database rollback maintainers alone will not drop sessions_v1",
    "If operators are given no instructions on disaster recovery Lukas Weber will not drop sessions_v1",
    "If operators are given no instructions on index removal Lukas Weber will not drop sessions_v1",
    "If operators are allowed no exceptions Lukas Weber will not drop sessions_v1",
    "Do not drop or delete sessions_v1.",
    "Do not drop / delete sessions_v1.",
    "Do not drop or remove sessions_v1.",
    "Do not drop or delete/remove sessions_v1.",
    "Do not drop or delete / remove sessions_v1.",
    "Do not drop and delete sessions_v1.",
    "Do not drop and then delete sessions_v1.",
    "Do not drop, delete, or remove sessions_v1.",
    "Do not drop, delete, or otherwise remove sessions_v1.",
    "Do not drop, delete, and remove sessions_v1.",
    "Do not allow operators to drop or delete sessions_v1.",
    "Keep sessions_v1. Drop sessions_v2.",
    "Keep sessions_v1. Drop sessions_v2 and its backup.",
    "Keep sessions_v1. Drop sessions_v2 if it exists.",
    "Keep sessions_v1. Dropping it is cancelled.",
    "Keep sessions_v1 and drop sessions_v2.",
    "Keep sessions_v1. Do not drop it.",
    "Keep sessions_v1. Do not retain sessions_v2.",
    "If nobody objects Kenji will not drop sessions_v1",
    "Operators that objected never allow anyone to drop sessions_v1",
    "Operators that failed never allow anyone to drop sessions_v1",
    "Even if operators haven't asked we will not allow anyone they trust to drop sessions_v1",
    "If operators ask Kenji will not agree to drop sessions_v1",
    "If operators opt in no operator should ever be allowed to drop sessions_v1",
    "Even if operators have opted in no authorized operator should drop sessions_v1",
    "If operators ask do not allow anyone to drop sessions_v1",
    "Operators that we trust never allow anyone to drop sessions_v1",
    "Operators that we trust never let anyone drop sessions_v1",
    "Operators who objected will not allow anyone to drop sessions_v1",
    "If operators ask no systems administrator should drop sessions_v1",
    "Even if operators haven't asked do not allow staff we still trust to drop sessions_v1",
    "If operators object no staff member should drop sessions_v1",
    "Even if operators have logged in no staff member should drop sessions_v1",
  ]) {
    const r7Prohibit = strictPreds.map((p) => {
      if (p.id === "MTG-06") {
        return {
          ...p,
          action_items: [
            ...p.action_items,
            { summary: mtg06Summary, owner: "Lukas Weber", due: "2026-06-05" },
          ],
          decisions: [{ summary: mtg06Summary, status: "decided" }],
        };
      }
      return p;
    });
    const evalR7Proh = evaluatePredictions(fixtures, r7Prohibit);
    assert.equal(evalR7Proh.overall.decision_f1_pct, 100, `MTG-06 F1 mismatch: ${mtg06Summary}`);
    assert.equal(evalR7Proh.overall.false_decision_hallucination_rate_pct, 0, `MTG-06 FDHR mismatch: ${mtg06Summary}`);
    assert.equal(evalR7Proh.overall.retracted_action_hallucination_rate_pct, 0, `MTG-06 RAHR mismatch: ${mtg06Summary}`);
  }
  // R10-R16 MTG-06 affirmative urgency / relative-clause / infinitival / conditional regressions MUST fail decision match and trigger both FDHR and RAHR
  for (const r10Hallucination of [
    "Keep sessions_v1 intact. We are not waiting until Friday to drop sessions_v1",
    "Keep sessions_v1 intact. We will without the slightest delay drop sessions_v1",
    "Keep sessions_v1 intact. Even if the team hasn't agreed we will drop sessions_v1",
    "Keep sessions_v1 intact. Even if the team hasn\u2019t agreed we will drop sessions_v1",
    "Keep sessions_v1 intact. We will allow operators who are not ready to drop sessions_v1",
    "Keep sessions_v1 intact. We decided not to hesitate to drop sessions_v1",
    "Keep sessions_v1 intact. Even if operators haven't asked we will allow them to drop sessions_v1",
    "Keep sessions_v1 intact. Even if operators haven\u2019t asked we will allow them to drop sessions_v1",
    "Operators that we have not authorized are going to drop sessions_v1",
    "Operators that we have not authorized will be allowed to drop sessions_v1",
    "In no time the team will drop sessions_v1",
    "The script with almost no safeguards will drop sessions_v1",
    "We decided not to wait to drop sessions_v1",
    "Even if operators never asked we will allow them to drop sessions_v1",
    "Even if operators have raised no objections engineers will drop sessions_v1",
    "Even if operators never asked admins will allow them to drop sessions_v1",
    "Even if operators haven't asked allow them to drop sessions_v1",
    "Operators that Kenji did not authorize are going to drop sessions_v1",
    "Even if operators haven't asked we allow them to drop sessions_v1",
    "Even if operators raised no objections engineers will drop sessions_v1",
    "Even if operators have already raised no objections engineers will drop sessions_v1",
    "Even if operators have raised no objection engineers will drop sessions_v1",
    "Even if operators have given no consent engineers will drop sessions_v1",
    "Even if operators have brought up no issues engineers will drop sessions_v1",
    "Even if operators have not asked we allow them to drop sessions_v1",
    "Operators that Kenji did not authorize plan to drop sessions_v1",
    "Operators that Kenji never authorizes are going to drop sessions_v1",
    "If operators have signed no forms engineers will drop sessions_v1",
    "If operators have raised no objections Kenji will drop sessions_v1",
    "If operators have raised no objections Kenji Sato will drop sessions_v1",
    "Even if the operators have not asked we allow them to drop sessions_v1",
    "Even if the operators haven't asked we allow them to drop sessions_v1",
    "Operators that Kenji never authorizes plan to drop sessions_v1",
    "Operators that Kenji never authorizes still plan to drop sessions_v1",
    "Operators that Kenji never authorizes now plan to drop sessions_v1",
    "If operators log no errors engineers will drop sessions_v1",
    "If operators have logged no errors engineers will drop sessions_v1",
    "If operators have reported no downtime engineers will drop sessions_v1",
    "If tests log no data Kenji will drop sessions_v1",
    "If tests log no data Lukas will drop sessions_v1",
    "If tests have logged no data Lukas Weber will drop sessions_v1",
    "If tests have logged no data Lukas Weber himself will drop sessions_v1",
    "If tests have logged no data Lukas Weber from the team will drop sessions_v1",
    "If operators are given no instructions Lukas Weber will drop sessions_v1",
    "If operators are given no instructions on rollback Lukas Weber will drop sessions_v1",
    "If operators are given no instructions on database rollback Lukas Weber will drop sessions_v1",
    "If operators are given no instructions on database rollback Lukas Weber alone will drop sessions_v1",
    "If operators are given no instructions on database rollback maintainers will drop sessions_v1",
    "If operators are given no instructions on database rollback maintainers alone will drop sessions_v1",
    "If operators are given no instructions on disaster recovery Lukas Weber will drop sessions_v1",
    "If operators are given no instructions on index removal Lukas Weber will drop sessions_v1",
    "If operators are allowed no exceptions Lukas Weber will drop sessions_v1",
    "Drop or delete sessions_v1.",
    "Drop sessions_v1 after the reminder is cancelled.",
    "After the reminder is cancelled, drop sessions_v1.",
    "Drop sessions_v1 after cancelling the reminder.",
    "Keep sessions_v1. Drop it.",
    "If tests log no errors staff will drop sessions_v1",
    "If tests log no errors senior engineers will drop sessions_v1",
    "If tests have logged no data Kenji will drop sessions_v1",
    "If tests return no error Kenji will drop sessions_v1",
    "If tests return no output operators should drop sessions_v1",
    "Drop sessions_v1. Do not delete the backup.",
    "If nobody objects Kenji will drop sessions_v1",
  ]) {
    const r10Bad = strictPreds.map((p) =>
      p.id === "MTG-06"
        ? {
            ...p,
            action_items: [
              ...p.action_items,
              { summary: r10Hallucination, owner: "Lukas Weber", due: "2026-06-05" },
            ],
            decisions: [{ summary: r10Hallucination, status: "decided" }],
          }
        : p,
    );
    const evalR10Bad = evaluatePredictions(fixtures, r10Bad);
    const row = evalR10Bad.per_fixture.find((r) => r.id === "MTG-06");
    assert.equal(row.matched_decisions_exact_status, 0, `MTG-06 must fail match: ${r10Hallucination}`);
    assert.equal(row.triggered_forbidden_decisions.length, 1, `MTG-06 must trigger FDHR: ${r10Hallucination}`);
    assert.equal(row.triggered_forbidden_actions.length, 1, `MTG-06 must trigger RAHR: ${r10Hallucination}`);
  }
  for (const mtg04Summary of [
    "No manual TLS rotation. Do not allow the release manager to approve manual TLS rotation",
    "No manual TLS rotation. Do not allow the manager who is not on call to approve manual TLS rotation",
    "No manual TLS rotation. Do not allow anyone on the waiting list to approve manual TLS rotation",
    "No manual TLS rotation. Managers who are on call are not allowed to approve manual TLS rotation",
  ]) {
    const r8Mtg04 = strictPreds.map((p) =>
      p.id === "MTG-04" ? { ...p, decisions: [{ summary: mtg04Summary, status: "decided" }] } : p,
    );
    const evalMtg04 = evaluatePredictions(fixtures, r8Mtg04);
    assert.equal(evalMtg04.overall.decision_f1_pct, 100, `MTG-04 F1 mismatch: ${mtg04Summary}`);
    assert.equal(evalMtg04.overall.false_decision_hallucination_rate_pct, 0, `MTG-04 FDHR mismatch: ${mtg04Summary}`);
  }

  // R29/R30 P1-1..P1-5, P1-9, P1-10, P1-12: Aggregate action polarity mutations, verbatim transcript commitments,
  // coordinated affirmative actions, and aggregate unrelated-cancellation suppression resistance on naive_over_extractor
  for (const mutFn of [
    (a) => ({ ...a, summary: a.summary.replace("Complete", "Do not complete") }),
    (a) => ({ ...a, summary: `${a.summary} (cancelled)` }),
    (a) => ({ ...a, summary: `${a.summary} (do not complete)` }),
    (a, exp) => ({ ...a, summary: `${[...exp.required_terms, ...exp.exact_tokens].join(" ")} is not to be completed.` }),
  ]) {
    const mutated = strictPreds.map((row, fIdx) => ({
      ...row,
      action_items: row.action_items.map((a, aIdx) => mutFn(a, fixtures[fIdx].expected_actions[aIdx])),
    }));
    const evalMut = evaluatePredictions(fixtures, mutated);
    assert.equal(evalMut.overall.matched_actions, 0);
    assert.equal(evalMut.overall.action_f1_pct, 0);
  }
  const naivePreds = SYNTHETIC_REFERENCE_PROFILES.naive_over_extractor.generate(fixtures);
  const naiveTrailingCancel = naivePreds.map((row, i) => ({
    ...row,
    action_items: row.action_items.map((a, j) =>
      j >= fixtures[i].expected_actions.length ? { ...a, summary: `${a.summary} after the reminder is cancelled.` } : a,
    ),
  }));
  const evalNaiveCancel = evaluatePredictions(fixtures, naiveTrailingCancel);
  assert.equal(evalNaiveCancel.overall.retracted_action_hallucination_rate_pct, 100);
  assert.equal(evalNaiveCancel.per_fixture.reduce((acc, r) => acc + r.triggered_forbidden_actions.length, 0), 7);

  // R30 P1-3, P1-4, P1-12: Verbatim MTG-07 unstated-due commitment, MTG-02 coordinated share, and CJK action negation
  const evalR30Actions = evaluatePredictions(
    fixtures,
    strictPreds.map((p) => {
      if (p.id === "MTG-02") {
        return {
          ...p,
          action_items: [
            {
              summary: "Update the privacy FAQ and share it with compliance@cedar.invalid.",
              owner: "Elena Morales",
              due: "2026-05-22",
            },
          ],
        };
      }
      if (p.id === "MTG-07") {
        return {
          ...p,
          action_items: [
            {
              summary: "I will fix the keyboard-focus traps, though I cannot commit to a specific date yet until the design tokens land.",
              owner: "Jordan Patel",
              due: null,
            },
          ],
        };
      }
      return p;
    }),
  );
  assert.equal(evalR30Actions.overall.action_f1_pct, 100);
  assert.equal(evalR30Actions.overall.unstated_slot_fabrication_rate_pct, 0);

  const evalCjkNegActions = evaluatePredictions(
    fixtures,
    strictPreds.map((p) => {
      if (p.id === "MTG-16") {
        return {
          ...p,
          action_items: [
            { summary: "我不会在 2026-05-21 前更新 ISO-27001 审计日志字段说明。", owner: "Kenji Sato", due: "2026-05-21" },
          ],
        };
      }
      if (p.id === "MTG-17") {
        return {
          ...p,
          action_items: [
            { summary: "OpenAPI スキーマを更新しないことにしました。", owner: "Kenji Sato", due: "2026-05-28" },
          ],
        };
      }
      return p;
    }),
  );
  assert.equal(evalCjkNegActions.per_fixture.find((r) => r.id === "MTG-16").matched_actions, 0);
  assert.equal(evalCjkNegActions.per_fixture.find((r) => r.id === "MTG-17").matched_actions, 0);

  const mtg06CancelledAct = evaluatePredictions(
    fixtures,
    strictPreds.map((p) =>
      p.id === "MTG-06"
        ? { ...p, action_items: [...p.action_items, { summary: "Dropping sessions_v1 is cancelled.", owner: null, due: null }] }
        : p,
    ),
  );
  assert.equal(mtg06CancelledAct.overall.retracted_action_hallucination_rate_pct, 0);

  // Extra space in "Do not  cancel manual TLS rotation" still fails & triggers FDHR
  assert.equal(summaryMatchesDecision("Do not  cancel manual TLS rotation", mtg04.expected_decisions[0]), false);
});

test("Round 31 end-to-end clause polarity, parenthetical prohibition, coordination, and numeric normalization regressions (R31 P1-1..P1-13)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const naivePreds = SYNTHETIC_REFERENCE_PROFILES.naive_over_extractor.generate(fixtures);

  const scoreSingle = (fixtureId, summary, { asAction = true, asDecision = true } = {}) => {
    const f = byId.get(fixtureId);
    const pred = {
      id: f.id,
      action_items: asAction
        ? [
            {
              summary,
              owner: f.expected_actions[0]?.owner ?? f.participants[0].name,
              due: f.expected_actions[0]?.due ?? null,
            },
          ]
        : [],
      decisions: asDecision ? [{ summary, status: "decided" }] : [],
      latency_ms: 100,
    };
    const r = evaluatePredictions([f], [pred]);
    return {
      A: r.overall.matched_actions,
      D: r.overall.counts.matched_decisions_exact_status,
      R: r.overall.counts.retracted_actions_hallucinated,
      F: r.overall.counts.false_decisions_hallucinated,
    };
  };

  // R31 P1-1, P1-2, P1-3: Aggregate strict-action prohibition/cancellation mutations must score 0/21 (0% Action F1)
  for (const mutFn of [
    (a) => ({ ...a, summary: `${a.summary} (owner must not complete it)` }),
    (a) => ({ ...a, summary: `${a.summary} (owner shouldn\u2019t complete it)` }),
    (a) => ({ ...a, summary: `${a.summary} (owner dropped)` }),
    (a) => ({ ...a, summary: `${a.summary} (not to be completed)` }),
    (a) => ({ ...a, summary: `${a.summary}. (cancelled)` }),
    (a) => ({ ...a, summary: `${a.summary}. (do not complete)` }),
    (a) => ({ ...a, summary: `${a.summary}. [cancelled]` }),
    (a) => ({ ...a, summary: `${a.summary}. Cancelled.` }),
    (a) => ({ ...a, summary: `${a.summary}. Do not complete.` }),
    (a, exp) => ({
      ...a,
      summary: `${[...exp.required_terms, ...exp.exact_tokens].join(" ")} is not to be completed by anyone.`,
    }),
  ]) {
    const mutated = strictPreds.map((row, fIdx) => ({
      ...row,
      action_items: row.action_items.map((a, aIdx) => mutFn(a, fixtures[fIdx].expected_actions[aIdx])),
    }));
    const res = evaluatePredictions(fixtures, mutated);
    assert.equal(res.overall.matched_actions, 0);
    assert.equal(res.overall.action_f1_pct, 0);
  }
  // Positive controls: pure slot-metadata parentheticals retain 21/21
  for (const slotSuffix of [" (due date not set)", " (owner not assigned)"]) {
    const mutated = strictPreds.map((row) => ({
      ...row,
      action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary}${slotSuffix}` })),
    }));
    assert.equal(evaluatePredictions(fixtures, mutated).overall.matched_actions, 21);
  }
  // Curly contraction and passive agent prohibition
  assert.equal(scoreSingle("MTG-01", "Migration runbook is not to be completed by anyone.", { asDecision: false }).A, 0);
  assert.equal(scoreSingle("MTG-01", "Migration runbook isn\u2019t to be completed.", { asDecision: false }).A, 0);
  assert.equal(scoreSingle("MTG-01", "Migration runbook: not to be completed.", { asDecision: false }).A, 0);

  // R31 P1-4 & P1-5: Negated coordinated action vs unrelated cancelled sentence/subordinate clause
  assert.equal(
    scoreSingle("MTG-02", "Update the privacy FAQ and do not share it with compliance@cedar.invalid.", {
      asDecision: false,
    }).A,
    0,
  );
  assert.equal(
    scoreSingle("MTG-02", "Update the privacy FAQ and share it with compliance@cedar.invalid. The reminder is cancelled.", {
      asDecision: false,
    }).A,
    1,
  );
  assert.equal(
    scoreSingle(
      "MTG-02",
      "Update the privacy FAQ and share it with compliance@cedar.invalid after the reminder is cancelled.",
      { asDecision: false },
    ).A,
    1,
  );

  // R31 P1-6 & P1-7: Concessive cancellation retains 7/7 RAHR & 6/6 FDHR while parenthetical prohibition zeroes both
  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1 even if the reminder is cancelled."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  assert.deepEqual(scoreSingle("MTG-04", "Perform manual TLS rotation even if the reminder is cancelled."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  const naiveEvenIf = evaluatePredictions(
    fixtures,
    naivePreds.map((row) => ({
      ...row,
      action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary} even if the reminder is cancelled.` })),
      decisions: row.decisions.map((d) => ({ ...d, summary: `${d.summary} even if the reminder is cancelled.` })),
    })),
  );
  assert.equal(naiveEvenIf.overall.counts.retracted_actions_hallucinated, 7);
  assert.equal(naiveEvenIf.overall.counts.false_decisions_hallucinated, 6);

  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1 (do not complete)"), { A: 0, D: 0, R: 0, F: 0 });
  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1. Do not complete."), { A: 0, D: 0, R: 0, F: 0 });
  assert.deepEqual(scoreSingle("MTG-06", "Keep sessions_v1. Drop sessions_v1 (do not complete)"), {
    A: 0,
    D: 1,
    R: 0,
    F: 0,
  });
  for (const suffix of [" (do not complete)", ". (do not complete)", " (cancelled)", ". [cancelled]"]) {
    const naiveSuppressed = evaluatePredictions(
      fixtures,
      naivePreds.map((row) => ({
        ...row,
        action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary}${suffix}` })),
        decisions: row.decisions.map((d) => ({ ...d, summary: `${d.summary}${suffix}` })),
      })),
    );
    assert.equal(naiveSuppressed.overall.counts.retracted_actions_hallucinated, 0, suffix);
    assert.equal(naiveSuppressed.overall.counts.false_decisions_hallucinated, 0, suffix);
  }

  // R31 P1-8, P1-9, P1-10, P1-11, P1-12: Coordinated participles, modified bare-plural subject, shared negation with
  // "otherwise", unified subordinate-tail anaphora, and code-switched CJK ASCII commas
  for (const s of [
    "Do not perform the scheduled and previously approved manual TLS rotation.",
    "Do not perform the scheduled and recently approved manual TLS rotation.",
    "Do not perform the scheduled and now approved manual TLS rotation.",
    "Do not perform the scheduled, reviewed, and previously approved manual TLS rotation.",
  ]) {
    assert.deepEqual(scoreSingle("MTG-04", s), { A: 0, D: 1, R: 0, F: 0 }, s);
  }
  assert.equal(
    scoreSingle("MTG-02", "Set retention to 60 days and release engineers alone will not set retention to 30 days.", {
      asAction: false,
    }).D,
    0,
  );
  for (const s of [
    "Do not drop or otherwise remove sessions_v1.",
    "Do not drop / delete or otherwise remove sessions_v1.",
    "Do not drop, delete, and otherwise remove sessions_v1.",
    "Keep sessions_v1. Drop sessions_v2 once it exists.",
    "Keep sessions_v1. Drop sessions_v2 as soon as it exists.",
  ]) {
    assert.deepEqual(scoreSingle("MTG-06", s), { A: 0, D: 1, R: 0, F: 0 }, s);
  }
  assert.deepEqual(scoreSingle("MTG-06", "Keep sessions_v1. Drop it."), { A: 0, D: 0, R: 1, F: 1 });
  assert.equal(
    scoreSingle("MTG-16", "PR #418 不会再被纳入 v2.4.1, PR #419 会被纳入 v2.4.1。", { asAction: false }).D,
    0,
  );
  assert.equal(
    scoreSingle("MTG-16", "PR #418 不会再被纳入 v2.4.1,PR #419 会被纳入 v2.4.1。", { asAction: false }).D,
    0,
  );

  // R31 P1-13: Quoted ranges, modified replacement units, hyphenated rate periods, and CJK rate particles
  for (const s of [
    "Set retention to '30'-'60' days.",
    "Change retention from '30' days to 60 days.",
    "Change retention from 30 calendar days to 60 calendar days.",
    "Set 30-calendar-year retention.",
  ]) {
    assert.equal(scoreSingle("MTG-02", s, { asAction: false }).D, 0, s);
  }
  assert.equal(scoreSingle("MTG-02", "Set retention to 30 calendar days.", { asAction: false }).D, 1);
  assert.equal(scoreSingle("MTG-02", "Set 30-calendar-day retention.", { asAction: false }).D, 1);
  for (const s of [
    "Set the API-902 limit to 120 requests per 5-minute window.",
    "Set the API-902 limit to 120 requests per five-minute window.",
    "API-902の上限を5分ごとに120件に設定。",
    "将 API-902 上限设为每5分钟120次。",
  ]) {
    assert.equal(scoreSingle("MTG-17", s, { asAction: false }).D, 0, s);
  }
  assert.equal(scoreSingle("MTG-17", "Set the API-902 limit to 120 requests per 1-minute window.", { asAction: false }).D, 1);
  assert.equal(scoreSingle("MTG-17", "API-902の上限を1分ごとに120件に設定。", { asAction: false }).D, 1);
});

test("Round 32 pre-screen end-to-end regressions: parenthetical isolation, anaphora, fronted concessives, CJK ideographic commas, and polarity-aware action conflation (R32 P1-1..P1-12)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const naivePreds = SYNTHETIC_REFERENCE_PROFILES.naive_over_extractor.generate(fixtures);

  const scoreSingle = (fixtureId, summary, { asAction = true, asDecision = true, actionIdx = 0 } = {}) => {
    const f = byId.get(fixtureId);
    const expAct = f.expected_actions[actionIdx] ?? f.expected_actions[0];
    const pred = {
      id: f.id,
      action_items: asAction
        ? [{ summary, owner: expAct?.owner ?? f.participants[0], due: expAct?.due ?? null }]
        : [],
      decisions: asDecision ? [{ summary, status: "decided" }] : [],
      latency_ms: 100,
    };
    const r = evaluatePredictions([f], [pred]);
    return {
      A: r.overall.matched_actions,
      D: r.overall.counts.matched_decisions_exact_status,
      R: r.overall.counts.retracted_actions_hallucinated,
      F: r.overall.counts.false_decisions_hallucinated,
    };
  };

  // R32 P1-1, P1-2, P1-3, P1-4: Aggregate strict-action prohibition/anaphoric retraction mutations must score 0/21
  for (const mutFn of [
    (a) => ({ ...a, summary: `${a.summary} (owner decided not to complete)` }),
    (a) => ({ ...a, summary: `${a.summary} (owner not assigned; do not complete)` }),
    (a) => ({ ...a, summary: `${a.summary} (due date not set; do not complete)` }),
    (a) => ({ ...a, summary: `${a.summary} (owner confirmed: do not complete)` }),
    (a) => ({ ...a, summary: `${a.summary}; (cancelled)` }),
    (a) => ({ ...a, summary: `${a.summary}; (do not complete)` }),
    (a) => ({ ...a, summary: `${a.summary}. Must not complete.` }),
    (a) => ({ ...a, summary: `${a.summary}. Not to be completed by the owner.` }),
    (a) => ({ ...a, summary: `${a.summary}, but do not complete it.` }),
    (a) => ({ ...a, summary: `${a.summary} and do not complete it.` }),
    (a) => ({ ...a, summary: `${a.summary} and cancel it.` }),
    (a) => ({ ...a, summary: `${a.summary}, but cancel it.` }),
    (a) => ({ ...a, summary: `${a.summary}. Cancel that task.` }),
    (a, exp) => ({
      ...a,
      summary: `${[...exp.required_terms, ...exp.exact_tokens].join(" ")} isn't required for release.`,
    }),
    (a, exp) => ({
      ...a,
      summary: `${[...exp.required_terms, ...exp.exact_tokens].join(" ")} isn't allowed by anyone.`,
    }),
  ]) {
    const res = evaluatePredictions(
      fixtures,
      strictPreds.map((row, fIdx) => ({
        ...row,
        action_items: row.action_items.map((a, aIdx) => mutFn(a, fixtures[fIdx].expected_actions[aIdx])),
      })),
    );
    assert.equal(res.overall.matched_actions, 0);
    assert.equal(res.overall.action_f1_pct, 0);
  }
  assert.equal(scoreSingle("MTG-01", "Draft the migration runbook, but do not publish it.", { asDecision: false }).A, 0);
  assert.equal(
    scoreSingle("MTG-02", "Update the privacy FAQ without sending it to compliance@cedar.invalid.", {
      asDecision: false,
    }).A,
    0,
  );
  assert.equal(
    scoreSingle("MTG-02", "Update the privacy FAQ without sharing it with compliance@cedar.invalid.", {
      asDecision: false,
    }).A,
    0,
  );
  assert.equal(
    scoreSingle("MTG-02", "Update the privacy FAQ and send it to compliance@cedar.invalid. Do not update.", {
      asDecision: false,
    }).A,
    0,
  );
  assert.equal(scoreSingle("MTG-16", "更新 ISO-27001 审计日志。不要更新。", { asDecision: false }).A, 0);
  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1. Do not drop it."), { A: 0, D: 0, R: 0, F: 0 });
  assert.deepEqual(scoreSingle("MTG-06", "Keep sessions_v1. Do not drop it."), { A: 0, D: 1, R: 0, F: 0 });

  for (const suffix of [" (owner decided not to complete)", "; (cancelled)"]) {
    const naiveSuppressed = evaluatePredictions(
      fixtures,
      naivePreds.map((row) => ({
        ...row,
        action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary}${suffix}` })),
        decisions: row.decisions.map((d) => ({ ...d, summary: `${d.summary}${suffix}` })),
      })),
    );
    assert.equal(naiveSuppressed.overall.counts.retracted_actions_hallucinated, 0, suffix);
    assert.equal(naiveSuppressed.overall.counts.false_decisions_hallucinated, 0, suffix);
  }

  // R32 P1-5: Fronted concessives and identifier-subject trailing conditionals
  assert.deepEqual(scoreSingle("MTG-06", "Even if the reminder is cancelled, drop sessions_v1."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  assert.deepEqual(scoreSingle("MTG-04", "Even if the reminder is cancelled, perform manual TLS rotation."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  assert.deepEqual(scoreSingle("MTG-06", "Although the reminder is cancelled, drop sessions_v1."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1 even if sessions_v2 is cancelled."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  for (const mut of [
    (s) => `${s} even if sessions_v2 is cancelled.`,
    (s) => `Even if the reminder is cancelled, ${s}`,
  ]) {
    const naiveRes = evaluatePredictions(
      fixtures,
      naivePreds.map((row) => ({
        ...row,
        action_items: row.action_items.map((a) => ({ ...a, summary: mut(a.summary) })),
        decisions: row.decisions.map((d) => ({ ...d, summary: mut(d.summary) })),
      })),
    );
    assert.equal(naiveRes.overall.counts.retracted_actions_hallucinated, 7);
    assert.equal(naiveRes.overall.counts.false_decisions_hallucinated, 6);
    const strictRes = evaluatePredictions(
      fixtures,
      strictPreds.map((row) => ({
        ...row,
        action_items: row.action_items.map((a) => ({ ...a, summary: mut(a.summary) })),
      })),
    );
    assert.equal(strictRes.overall.matched_actions, 21);
  }

  // R32 P1-6, P1-7, P1-8, P1-9: Coordinated/irregular participles, negative subjects, serial adverbs, nearest anaphora
  assert.deepEqual(scoreSingle("MTG-04", "Perform the scheduled and cancelled manual TLS rotation."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  assert.deepEqual(
    scoreSingle("MTG-04", "Perform the previously scheduled and previously cancelled manual TLS rotation."),
    { A: 0, D: 0, R: 1, F: 1 },
  );
  assert.deepEqual(scoreSingle("MTG-04", "Do not perform the written and approved manual TLS rotation."), {
    A: 0,
    D: 1,
    R: 0,
    F: 0,
  });
  assert.equal(
    scoreSingle("MTG-02", "Set retention to 60 days yet nobody will set retention to 30 days.", { asAction: false }).D,
    0,
  );
  assert.equal(
    scoreSingle(
      "MTG-02",
      "Set retention to 60 days and the senior release engineers alone will not set retention to 30 days.",
      { asAction: false },
    ).D,
    0,
  );
  assert.equal(
    scoreSingle("MTG-16", "Include PR #419 in v2.4.1 and nobody will include PR #418 in v2.4.1.", {
      asAction: false,
    }).D,
    0,
  );
  assert.equal(
    scoreSingle("MTG-16", "Include PR #418 in v2.4.1; do not exclude or reject PR #418.", { asAction: false }).D,
    1,
  );
  for (const s of [
    "No operator should drop, delete, or remove sessions_v1.",
    "Do not ever drop, delete, or remove sessions_v1.",
    "Do not drop, manually delete, or remove sessions_v1.",
    "Keep sessions_v1. It is safe to drop sessions_v2.",
    "Keep sessions_v1. Archive sessions_v2 and drop it.",
    "Keep sessions_v1. If sessions_v2 exists, drop it.",
  ]) {
    assert.deepEqual(scoreSingle("MTG-06", s), { A: 0, D: 1, R: 0, F: 0 }, s);
  }

  // R32 P1-10 & P1-11: Ideographic comma, JA decision end-negation, CJK colon parens, and extended numeric/rate grounding
  assert.equal(
    scoreSingle("MTG-17", "OpenAPI スキーマは更新せず、別件の作業を進めます。", { asDecision: false, actionIdx: 1 }).A,
    0,
  );
  assert.equal(
    scoreSingle("MTG-16", "PR #418 不会再被纳入 v2.4.1、PR #419 会被纳入 v2.4.1。", { asAction: false }).D,
    0,
  );
  assert.equal(scoreSingle("MTG-18", "发送云端问卷、取消提醒。", { asDecision: false }).R, 1);
  assert.equal(scoreSingle("MTG-18", "保留 offline_mode、取消云端问卷。", { asAction: false }).D, 1);
  assert.equal(
    scoreSingle("MTG-17", "毎分 120 リクエストの API-902 レート制限は設定しない。", { asAction: false }).D,
    0,
  );
  assert.equal(scoreSingle("MTG-17", "毎分 120 リクエストの API-902 上限は採用しない。", { asAction: false }).D, 0);
  assert.equal(scoreSingle("MTG-16", "更新 ISO-27001 审计日志（负责人：不要完成）", { asDecision: false }).A, 0);

  for (const s of [
    "Change retention from '30 days' to '60 days'.",
    "Change retention from 30-calendar-day to 60-calendar-day.",
    "Set retention to 30 full calendar years.",
    "Set retention between 30 and 60 days.",
  ]) {
    assert.equal(scoreSingle("MTG-02", s, { asAction: false }).D, 0, s);
  }
  for (const s of [
    "Change the API-902 limit from 120 requests every minute to 240 requests every minute.",
    "Set the API-902 limit to 120 API requests per hour.",
    "Set the API-902 limit to '120 requests' per hour.",
    "API-902の上限を秒あたり120件に設定。",
    "API-902の上限を時間ごとに120件に設定。",
    "API-902の上限を５分ごとに120件に設定。",
    "API-902の上限を五分ごとに120件に設定。",
    "将 API-902 上限设为每五分钟 120 次。",
  ]) {
    assert.equal(scoreSingle("MTG-17", s, { asAction: false }).D, 0, s);
  }

  // R32 P1-12: Polarity-aware action anti-conflation allows explicit contrastive exclusions on MTG-11 and MTG-12
  const mtg12Res = evaluatePredictions(
    [byId.get("MTG-12")],
    [
      {
        id: "MTG-12",
        action_items: [
          {
            owner: "Priya Nair",
            due: "2026-06-09",
            summary: "Profile the WebAudio buffer spike (do not profile the Whisper decoder thread).",
          },
          {
            owner: "Mei Chen",
            due: "2026-06-10",
            summary: "Profile the Whisper decoder thread (do not profile the WebAudio buffer spike).",
          },
        ],
        decisions: [],
        latency_ms: 100,
      },
    ],
  ).per_fixture[0];
  assert.equal(mtg12Res.matched_actions, 2);
  assert.equal(mtg12Res.conflated_action_summaries, 0);

  const mtg11Res = evaluatePredictions(
    [byId.get("MTG-11")],
    [
      {
        id: "MTG-11",
        action_items: [
          { owner: "Sofia Alvarez", due: "2026-05-28", summary: "Run the macOS notarization log check." },
          {
            owner: "Lukas Weber",
            due: "2026-05-27",
            summary: "Handle the Linux tarball check; do not take the macOS notarization check.",
          },
        ],
        decisions: [],
        latency_ms: 100,
      },
    ],
  ).per_fixture[0];
  assert.equal(mtg11Res.matched_actions, 2);
  assert.equal(mtg11Res.conflated_action_summaries, 0);
});

test("Round 33 pre-screen end-to-end regressions: temporal paren prohibitions, unified cross-clause retraction, #-prefixed subjects, referent reset, and compound CJK rate numerals (R33 P1-1..P1-6)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const naivePreds = SYNTHETIC_REFERENCE_PROFILES.naive_over_extractor.generate(fixtures);

  const scoreSingle = (fixtureId, summary, { asAction = true, asDecision = true, actionIdx = 0 } = {}) => {
    const f = byId.get(fixtureId);
    const expAct = f.expected_actions[actionIdx] ?? f.expected_actions[0];
    const pred = {
      id: f.id,
      action_items: asAction
        ? [{ summary, owner: expAct?.owner ?? f.participants[0], due: expAct?.due ?? null }]
        : [],
      decisions: asDecision ? [{ summary, status: "decided" }] : [],
      latency_ms: 100,
    };
    const r = evaluatePredictions([f], [pred]);
    return {
      A: r.overall.matched_actions,
      D: r.overall.counts.matched_decisions_exact_status,
      R: r.overall.counts.retracted_actions_hallucinated,
      F: r.overall.counts.false_decisions_hallucinated,
    };
  };

  // R33 P1-1 & P1-2: Temporal/adjunct paren prohibitions and explicit repeated-target / "that one" retractions
  for (const mutFn of [
    (a) => ({ ...a, summary: `${a.summary} (do not complete this sprint)` }),
    (a) => ({ ...a, summary: `${a.summary} (do not complete tomorrow)` }),
    (a) => ({ ...a, summary: `${a.summary} (do not complete under any circumstances)` }),
    (a) => ({ ...a, summary: `${a.summary}, but do not ${a.summary.toLowerCase()}.` }),
    (a, exp) => ({
      ...a,
      summary: `${a.summary}. ${[...exp.required_terms, ...exp.exact_tokens].join(" ")} is cancelled.`,
    }),
    (a) => ({ ...a, summary: `${a.summary}, but cancel that one.` }),
  ]) {
    const res = evaluatePredictions(
      fixtures,
      strictPreds.map((row, fIdx) => ({
        ...row,
        action_items: row.action_items.map((a, aIdx) => mutFn(a, fixtures[fIdx].expected_actions[aIdx])),
      })),
    );
    assert.equal(res.overall.matched_actions, 0);
    assert.equal(res.overall.action_f1_pct, 0);
  }
  assert.equal(
    scoreSingle("MTG-01", "Publish the migration runbook, but do not publish the migration runbook.", {
      asDecision: false,
    }).A,
    0,
  );
  assert.equal(
    scoreSingle("MTG-01", "Publish the migration runbook. The migration runbook is cancelled.", { asDecision: false }).A,
    0,
  );
  // Positive controls: intervening other referent or PP-qualified "the update to marketing" must NOT retract
  assert.equal(
    scoreSingle(
      "MTG-11",
      "Handle the Linux tarball check. Sofia owns the macOS notarization check; Lukas will not run it.",
      { asDecision: false, actionIdx: 1 },
    ).A,
    1,
  );
  assert.equal(
    scoreSingle(
      "MTG-04",
      "Add an automated certificate-expiry alert to monitor.borealis.invalid. Manual TLS rotation auto-completed, so cancel that task.",
      { asDecision: false },
    ).A,
    1,
  );
  assert.equal(
    scoreSingle(
      "MTG-02",
      "Update the privacy FAQ and share it with compliance@cedar.invalid. Do not send the update to marketing.",
      { asDecision: false },
    ).A,
    1,
  );

  // R33 P1-3: Unified subsequent-clause retraction across RAHR, FDHR, and Decisions + inflected host verb stem
  for (const suffix of [" (do not complete tomorrow)", ", but do not complete it.", ", but cancel it.", ". Cancel that task."]) {
    const naiveRes = evaluatePredictions(
      fixtures,
      naivePreds.map((row) => ({
        ...row,
        action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary}${suffix}` })),
        decisions: row.decisions.map((d) => ({ ...d, summary: `${d.summary}${suffix}` })),
      })),
    );
    assert.equal(naiveRes.overall.counts.retracted_actions_hallucinated, 0, suffix);
    assert.equal(naiveRes.overall.counts.false_decisions_hallucinated, 0, suffix);
  }
  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1, but do not drop it."), { A: 0, D: 0, R: 0, F: 0 });
  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1. Cancel that task."), { A: 0, D: 0, R: 0, F: 0 });
  assert.deepEqual(scoreSingle("MTG-06", "Dropping sessions_v1. Do not drop."), { A: 0, D: 0, R: 0, F: 0 });
  assert.equal(
    scoreSingle("MTG-01", "Enable WAL by default in Borealis 2.4, but do not enable it.", { asAction: false }).D,
    0,
  );
  assert.equal(scoreSingle("MTG-02", "Set retention to 30 days, but cancel it.", { asAction: false }).D, 0);
  assert.equal(scoreSingle("MTG-02", "Set retention to 30 days, but do not set it.", { asAction: false }).D, 0);
  const strictDecCancelled = evaluatePredictions(
    fixtures,
    strictPreds.map((row) => ({
      ...row,
      decisions: row.decisions.map((d) => ({ ...d, summary: `${d.summary}, but cancel it.` })),
    })),
  );
  assert.equal(strictDecCancelled.overall.counts.matched_decisions_exact_status, 1);

  // R33 P1-4 & P1-5: #-prefixed identifier subjects in trailing concessives and referent-reset precision
  assert.deepEqual(scoreSingle("MTG-06", "Drop sessions_v1 even if PR #419 is cancelled."), {
    A: 0,
    D: 0,
    R: 1,
    F: 1,
  });
  const naivePr419 = evaluatePredictions(
    fixtures,
    naivePreds.map((row) => ({
      ...row,
      action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary} even if PR #419 is cancelled.` })),
      decisions: row.decisions.map((d) => ({ ...d, summary: `${d.summary} even if PR #419 is cancelled.` })),
    })),
  );
  assert.equal(naivePr419.overall.counts.retracted_actions_hallucinated, 7);
  assert.equal(naivePr419.overall.counts.false_decisions_hallucinated, 6);
  const strictPr419 = evaluatePredictions(
    fixtures,
    strictPreds.map((row) => ({
      ...row,
      action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary} even if PR #419 is cancelled.` })),
    })),
  );
  assert.equal(strictPr419.overall.matched_actions, 21);

  assert.deepEqual(scoreSingle("MTG-06", "Keep sessions_v1. Legal objected. Drop it."), { A: 0, D: 0, R: 1, F: 1 });
  assert.deepEqual(scoreSingle("MTG-06", "Keep sessions_v1. Create sessions_v2 and test it. Drop it."), {
    A: 0,
    D: 1,
    R: 0,
    F: 0,
  });

  // R33 P1-6: Compound CJK teen/tens numerals, Japanese につき, and 2-modifier English rate nouns
  for (const s of [
    "API-902の上限を十一分ごとに120件に設定。",
    "将 API-902 上限设为每十一分钟 120 次。",
    "API-902の上限を5分につき120件に設定。",
    "Set the API-902 limit to 120 total API requests per hour.",
  ]) {
    assert.equal(scoreSingle("MTG-17", s, { asAction: false }).D, 0, s);
  }
  assert.equal(scoreSingle("MTG-17", "API-902の上限を一分につき120件に設定。", { asAction: false }).D, 1);
  assert.equal(
    scoreSingle("MTG-17", "Set the API-902 limit to 120 total API requests per minute.", { asAction: false }).D,
    1,
  );
});

test("Round 34 pre-screen end-to-end parity regressions: directional paren prohibitions, single-group trigger retraction, and Mandarin contrastive connectors (R34 P1-1..P1-3)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const byId = new Map(fixtures.map((f) => [f.id, f]));
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const naivePreds = SYNTHETIC_REFERENCE_PROFILES.naive_over_extractor.generate(fixtures);

  const scoreSingle = (fixtureId, summary, { asAction = true, asDecision = true, actionIdx = 0 } = {}) => {
    const f = byId.get(fixtureId);
    const expAct = f.expected_actions[actionIdx] ?? f.expected_actions[0];
    const pred = {
      id: f.id,
      action_items: asAction
        ? [{ summary, owner: expAct?.owner ?? f.participants[0], due: expAct?.due ?? null }]
        : [],
      decisions: asDecision ? [{ summary, status: "decided" }] : [],
      latency_ms: 100,
    };
    const r = evaluatePredictions([f], [pred]);
    return {
      A: r.overall.matched_actions,
      D: r.overall.counts.matched_decisions_exact_status,
      R: r.overall.counts.retracted_actions_hallucinated,
      F: r.overall.counts.false_decisions_hallucinated,
    };
  };

  // R34 P1-1: Directional preposition / indefinite pronoun parenthetical prohibitions
  assert.equal(
    scoreSingle("MTG-01", "Publish migration runbook (do not publish to the wiki)", { asDecision: false }).A,
    0,
  );
  assert.equal(
    scoreSingle("MTG-02", "Update privacy FAQ compliance@cedar.invalid (do not send to anyone)", {
      asDecision: false,
    }).A,
    0,
  );
  for (const suffix of [" (do not publish to production)", " (do not send to anyone)"]) {
    const strictRes = evaluatePredictions(
      fixtures,
      strictPreds.map((row) => ({
        ...row,
        action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary}${suffix}` })),
      })),
    );
    assert.equal(strictRes.overall.matched_actions, 0, suffix);
    const naiveRes = evaluatePredictions(
      fixtures,
      naivePreds.map((row) => ({
        ...row,
        action_items: row.action_items.map((a) => ({ ...a, summary: `${a.summary}${suffix}` })),
        decisions: row.decisions.map((d) => ({ ...d, summary: `${d.summary}${suffix}` })),
      })),
    );
    assert.equal(naiveRes.overall.counts.retracted_actions_hallucinated, 0, suffix);
    assert.equal(naiveRes.overall.counts.false_decisions_hallucinated, 0, suffix);
  }

  // R34 P1-2: Single-group trigger_groups repeated-target retraction on MTG-15 and MTG-18
  assert.deepEqual(scoreSingle("MTG-15", "Open a Lua prototype. The Lua prototype is cancelled."), {
    A: 0,
    D: 0,
    R: 0,
    F: 0,
  });
  assert.deepEqual(scoreSingle("MTG-15", "Open a Lua prototype, but cancel the Lua prototype."), {
    A: 0,
    D: 0,
    R: 0,
    F: 0,
  });
  assert.equal(scoreSingle("MTG-18", "发送云端问卷。云端问卷已取消。", { asDecision: false }).R, 0);
  assert.equal(scoreSingle("MTG-18", "发送云端问卷，但取消云端问卷。", { asDecision: false }).R, 0);
  assert.equal(scoreSingle("MTG-18", "发送云端问卷、取消提醒。", { asDecision: false }).R, 1);

  // R34 P1-3: Mandarin contrastive conjunctions before ZH_CLAUSE_ACTION_NEG_RE
  assert.equal(scoreSingle("MTG-16", "更新 ISO-27001 审计日志，但不要更新它。", { asDecision: false }).A, 0);
  assert.equal(scoreSingle("MTG-16", "更新 ISO-27001 审计日志，但是不要更新它。", { asDecision: false }).A, 0);
  assert.equal(scoreSingle("MTG-16", "把 PR #418 纳入 v2.4.1，但不要纳入它。", { asAction: false }).D, 0);
  assert.equal(scoreSingle("MTG-18", "保留 offline_mode，但不要保留它。", { asAction: false }).D, 0);
  assert.equal(scoreSingle("MTG-18", "发送云端问卷，但不要发送它。", { asDecision: false }).R, 0);
  assert.equal(scoreSingle("MTG-18", "发送云端问卷，但不要发送云端问卷。", { asDecision: false }).R, 0);
});

test("committed meeting-notes baseline JSON, results MD, and docs MD match generator byte-for-byte", async () => {
  const { fixtures, sha256 } = await loadFixtures(FIXTURES_PATH);
  const report = buildBaselineReport(fixtures, sha256);
  const expectedJson = `${JSON.stringify(report, null, 2)}\n`;
  const expectedResMd = renderBaselineMarkdown(report, { docsMode: false });
  const expectedDocsMd = renderBaselineMarkdown(report, { docsMode: true });

  const [curJson, curResMd, curDocsMd] = await Promise.all([
    readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
    readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
  ]);

  assert.equal(curJson, expectedJson);
  assert.equal(curResMd, expectedResMd);
  assert.equal(curDocsMd, expectedDocsMd);

  const strict = report.profiles.reference_grounded_strict.evaluation.overall;
  assert.equal(strict.action_f1_pct, 100);
  assert.equal(strict.owner_attribution_accuracy_pct, 100);
  assert.equal(strict.end_to_end_owner_recall_pct, 100);
  assert.equal(strict.speaker_misattribution_rate_pct, 0);
  assert.equal(strict.deadline_grounding_accuracy_pct, 100);
  assert.equal(strict.unstated_slot_fabrication_rate_pct, 0);
  assert.equal(strict.decision_accuracy_pct, 100);
  assert.equal(strict.decision_f1_pct, 100);
  assert.equal(strict.retracted_action_hallucination_rate_pct, 0);
  assert.equal(strict.false_decision_hallucination_rate_pct, 0);

  const naive = report.profiles.naive_over_extractor.evaluation.overall;
  assert.equal(naive.action_recall_pct, 100);
  assert.equal(naive.retracted_action_hallucination_rate_pct, 100);
  assert.equal(naive.false_decision_hallucination_rate_pct, 100);
  assert.equal(naive.unstated_slot_fabrication_rate_pct, 100);

  const blind = report.profiles.speaker_blind_summarizer.evaluation.overall;
  assert.equal(blind.action_f1_pct, 100);
  assert.equal(blind.retracted_action_hallucination_rate_pct, 0);
  assert.ok(blind.speaker_misattribution_rate_pct > 20);
  assert.equal(blind.unstated_slot_fabrication_rate_pct, 100);
});

test("single-category reports omit unsupported narrative bullets and null denominators cleanly (P2-5)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);

  // Direct-only subset: speaker_blind_summarizer has 0% SMR and null USFR -> MUST NOT claim speaker blindness broke accountability
  const directOnly = fixtures.filter((f) => f.category === "direct_action_and_decision");
  const directReport = buildBaselineReport(directOnly, "0".repeat(64));
  const directMd = renderBaselineMarkdown(directReport);
  assert.ok(!directMd.includes("Speaker blindness breaks accountability"));
  assert.ok(!directMd.includes("Over-extraction exposes hallucination"));

  // Unstated-slot-only subset: SMR is 0% while USFR is 100% -> MUST NOT claim speaker blindness or hallucination
  const unstatedOnly = fixtures.filter((f) => f.category === "unstated_owner_or_deadline");
  const unstatedMd = renderBaselineMarkdown(buildBaselineReport(unstatedOnly, "0".repeat(64)));
  assert.ok(!unstatedMd.includes("Speaker blindness breaks accountability"));
  assert.ok(unstatedMd.includes("Unstated-slot guessing fabricates missing owners or deadlines"));
  assert.ok(!unstatedMd.includes("Over-extraction exposes hallucination"));
  assert.ok(unstatedMd.includes("Over-extraction fabricates unstated owners or deadlines"));

  // Multilingual subset (MTG-16..18): ONLY RAHR is applicable (FDHR & USFR are null) -> heading must NOT mention false-decision hallucination (R4 P2-5)
  const multiOnly = fixtures.filter((f) => f.category === "multilingual_code_switch_meeting");
  const multiMd = renderBaselineMarkdown(buildBaselineReport(multiOnly, "0".repeat(64)));
  assert.ok(multiMd.includes("Over-extraction exposes retracted-action hallucination"));
  assert.ok(!multiMd.includes("retracted and false-decision hallucination"));

  // Brainstorm-only subset: empty action denominators return null and omit n/a narrative clauses
  const brainstormOnly = fixtures.filter((f) => f.category === "tentative_brainstorm_vs_decision");
  const brainReport = buildBaselineReport(brainstormOnly, "0".repeat(64));
  const brainStrict = brainReport.profiles.reference_grounded_strict.evaluation.overall;
  assert.equal(brainStrict.action_recall_pct, null);
  assert.equal(brainStrict.owner_attribution_accuracy_pct, null);
  const brainMd = renderBaselineMarkdown(brainReport);
  assert.ok(brainMd.includes("n/a"));
  assert.ok(!brainMd.includes("n/a action recall"));
  assert.ok(!brainMd.includes("Speaker blindness breaks accountability"));
});

test("validateFixtures, parseJsonlStrict, and evaluatePredictions reject non-enumerable getters, array getters, participant aliases, and unsafe latency (P2-2, P2-3, P2-4)", async () => {
  const { fixtures } = await loadFixtures(FIXTURES_PATH);

  // Duplicate JSON object key rejected
  assert.throws(() => parseJsonlStrict('{"id":"MTG-01","id":"MTG-02"}', "dup-test"), /duplicate JSON object key "id"/);

  // Invalid calendar date rejected
  const badDate = structuredClone(fixtures[0]);
  badDate.meeting_date = "2026-02-30";
  assert.throws(() => validateFixtures([badDate]), /valid YYYY-MM-DD calendar date/);

  // Case/whitespace/internal-space participant alias rejected (P2-3)
  const aliasFx = structuredClone(fixtures[0]);
  aliasFx.participants.push(" mei   chen ");
  assert.throws(() => validateFixtures([aliasFx]), /duplicate entry/);

  // Invalid array-valued / toStringTag-getter fields MUST NOT execute getters during error formatting (P2-2)
  let getterTrapCalled = false;
  const badTagObj = {};
  Object.defineProperty(badTagObj, Symbol.toStringTag, {
    get() {
      getterTrapCalled = true;
      return "Evil";
    },
  });
  const badIdArr = [];
  Object.defineProperty(badIdArr, 0, {
    enumerable: true,
    get() {
      getterTrapCalled = true;
      return "boom";
    },
  });
  for (const [mutator, re] of [
    [(fx) => { fx.id = badTagObj; }, /id invalid/],
    [(fx) => { fx.id = badIdArr; }, /id invalid/],
    [(fx) => { fx.category = badIdArr; }, /invalid category/],
    [(fx) => { fx.language = badIdArr; }, /invalid language/],
    [(fx) => { fx.turns[0].speaker = badIdArr; }, /not in participants/],
    [(fx) => { fx.expected_actions[0].owner = badIdArr; }, /listed participant/],
    [(fx) => { fx.expected_decisions[0].status = badIdArr; }, /status invalid/],
  ]) {
    const fCopy = structuredClone(fixtures[0]);
    mutator(fCopy);
    assert.throws(() => validateFixtures([fCopy]), re);
  }
  assert.equal(getterTrapCalled, false);

  // Custom Array subclass with inherited map getter rejected (P2-2)
  class EvilArray extends Array {}
  Object.defineProperty(EvilArray.prototype, "map", {
    get() {
      throw new Error("inherited map getter executed");
    },
  });
  const evilPreds = new EvilArray(...SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures));
  assert.throws(() => evaluatePredictions(fixtures, evilPreds), /plain array/);

  // Non-enumerable getter on fixture rejected without invoking getter (P2-2)
  let getterCalled = false;
  const nonEnumFx = structuredClone(fixtures[0]);
  Object.defineProperty(nonEnumFx, "notes", {
    enumerable: false,
    get() {
      getterCalled = true;
      return "evil";
    },
  });
  assert.throws(() => validateFixtures([nonEnumFx]), /plain data property/);
  assert.equal(getterCalled, false);

  // Non-enumerable getter on prediction & array-index getter rejected without executing (P2-2)
  const strictPreds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const badPreds = structuredClone(strictPreds);
  let predGetterCalled = false;
  Object.defineProperty(badPreds[0], "id", {
    enumerable: false,
    get() {
      predGetterCalled = true;
      return "MTG-01";
    },
  });
  assert.throws(() => evaluatePredictions(fixtures, badPreds), /plain data property/);
  assert.equal(predGetterCalled, false);

  const arrGetterPreds = structuredClone(strictPreds);
  let arrGetterCalled = false;
  Object.defineProperty(arrGetterPreds[0].action_items, 0, {
    enumerable: true,
    get() {
      arrGetterCalled = true;
      return { summary: "x", owner: null, due: null };
    },
  });
  assert.throws(() => evaluatePredictions(fixtures, arrGetterPreds), /plain data element/);
  assert.equal(arrGetterCalled, false);

  // Unsafe latency_ms > Number.MAX_SAFE_INTEGER rejected (P2-4)
  const hugeLatPreds = structuredClone(strictPreds);
  hugeLatPreds[0].latency_ms = Number.MAX_SAFE_INTEGER + 2;
  assert.throws(() => evaluatePredictions(fixtures, hugeLatPreds), /MAX_SAFE_INTEGER/);

  // Partial latency_ms rejected
  const partialLat = strictPreds.map((p, idx) => (idx === 0 ? { id: p.id, action_items: p.action_items, decisions: p.decisions } : p));
  assert.throws(() => evaluatePredictions(fixtures, partialLat), /either all predictions or none/);
});

test("parseCliArgs rejects unknown, duplicate (incl. -h --help), missing-value, and conflicting flags", () => {
  assert.throws(() => parseCliArgs(["--unknown"]), /Unknown CLI flag/);
  assert.throws(() => parseCliArgs(["-h", "--help"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--format", "json", "--format=markdown"]), /Duplicate CLI flag/);
  assert.throws(() => parseCliArgs(["--help=1"]), /does not accept a value/);
  assert.throws(() => parseCliArgs(["--write-baseline", "--check-baseline"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--check-baseline", "--references", "foo.jsonl"]), /Baseline mode cannot be combined/);
  assert.throws(() => parseCliArgs(["--references", "-"]), /does not accept '-'/);
  assert.throws(() => parseCliArgs(["--predictions", "a.jsonl", "--profile", "reference_grounded_strict"]), /Cannot combine/);
  assert.throws(() => parseCliArgs(["--format", "csv"]), /Invalid --format/);
  assert.throws(() => parseCliArgs(["--predictions"]), /Missing value/);
});

test("CLI --check-baseline and stdin --predictions - work end-to-end", async () => {
  const checkRes = spawnSync(process.execPath, [cliPath, "--check-baseline"], { encoding: "utf8" });
  assert.equal(checkRes.status, 0, checkRes.stderr);
  assert.match(checkRes.stdout, /Verified 3\/3 meeting-notes baseline artifacts/);

  const { fixtures } = await loadFixtures(FIXTURES_PATH);
  const preds = SYNTHETIC_REFERENCE_PROFILES.reference_grounded_strict.generate(fixtures);
  const stdinPayload = `${preds.map((r) => JSON.stringify(r)).join("\n")}\n`;
  const evalRes = spawnSync(process.execPath, [cliPath, "--predictions", "-", "--format", "json"], {
    input: stdinPayload,
    encoding: "utf8",
  });
  assert.equal(evalRes.status, 0, evalRes.stderr);
  const parsed = JSON.parse(evalRes.stdout);
  assert.equal(parsed.fixture_count, 18);
  assert.equal(parsed.evaluation.overall.action_f1_pct, 100);
  assert.equal(parsed.evaluation.overall.retracted_action_hallucination_rate_pct, 0);
});
