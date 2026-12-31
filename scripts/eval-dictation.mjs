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

// Unicode non-CJK word/number continuation characters: all Unicode numbers (\p{N}),
// underscore, and all letters outside Han/Hiragana/Katakana/Hangul (so Latin/accented/fullwidth
// extensions like "caféteria" or "10２" are rejected, while Latin entities adjacent to CJK text
// without spaces remain matchable).
const NON_CJK_WORD_CHAR_RE = /(?:[\p{N}_]|(?![\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}])\p{L})/u;
const ANY_LETTER_OR_DIGIT_RE = /[\p{L}\p{N}_]/u;
const CJK_SCRIPT_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const MARK_OR_FORMAT_RE = /[\p{M}\p{Cf}]/u;
const UNICODE_DIGIT_RE = /\p{N}/u;
// Numeric/currency left-forbidden signs: currency symbols (\p{Sc}), dashes (\p{Pd}), math symbols (\p{Sm}, incl. U+2212 − and +),
// and decimal/group/fraction separators (colons are handled contextually via RATIO_COLON_RE + isPureNumericTokenEndingAt).
const NUMERIC_LEFT_FORBIDDEN_RE = /[\p{Sc}\p{Pd}\p{Sm}.．,，٫٬/／⁄\u2044\u2215]/u;
const UNARY_SIGN_RE = /[-+\u2212\uFF0D\uFF0B\uFE63\uFE62]/u;
const INLINE_SPACE_RE = /^[\p{Zs}\t]$/u;
const DECIMAL_OR_GROUP_SEP_RE = /[.．,，٫٬'\u2019\u00A0\u202F\u2009]/u;
const PERCENT_OR_RATIO_RE = /[%％٪‰‱]/u;
const SLASH_RE = /[/／⁄\u2044\u2215]/u;
const SIGN_OR_DASH_RE = /[\p{Pd}\u2212]/u;
const EXPONENT_OR_SUPER_RE = /[\^\u2070-\u209F\u00B2\u00B3\u00B9]/u;
const VULGAR_FRACTION_RE = /[\u00BC-\u00BE\u2150-\u215E]/u;
const RATIO_COLON_RE = /^[:：\u2236]$/u;
const UNIT_MUL_SEP_RE = /^[\p{Zs}\t·∙⋅×*]$/u;
const DNS_LABEL_CHAR_RE = /^[\p{L}\p{N}-]$/u;
const PURE_CJK_LABEL_RE = /^[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}\p{N}-]+$/u;
const ASCII_TLD_RE = /^[A-Za-z]{2,10}$/;
const TIME_SUFFIX_RE = /^(?:UTC|GMT|JST|EST|EDT|PST|PDT|CST|CDT|MST|MDT|CET|CEST|IST|AM|PM)$/i;

// Positive allowlists for valid natural-prose boundaries around structured entities
// (path, url, email, code_identifier, ticket, product_or_version).
// Accepts Unicode prose whitespace (\p{Zs}, incl. U+00A0 NBSP) while keeping numeric grouping rules separate.
const PROSE_LEFT_DELIM_RE =
  /^[\p{Zs}\t\r\n([{"'`«‹\u201C\u2018「『（【《<，。、：；\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
const PROSE_RIGHT_DELIM_RE =
  /^[\p{Zs}\t\r\n)\]}"'`»›\u201D\u2019」』）】》>\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
const PROSE_CLOSING_OR_SPACE_RE = /^[\p{Zs}\t\r\n)\]}"'`»›\u201D\u2019」』）】》>]$/u;
const ASCII_CLAUSE_PUNCT_RE = /^[.,;:!?]$/;
const CJK_CLAUSE_PUNCT_RE = /^[。，、：；！？｡]$/u;
const DOT_OR_IDNA_SEP_RE = /^[.．。｡]$/u;
const ASCII_LDH_LABEL_RE = /^[A-Za-z0-9-]+$/;
const EMAIL_OUTER_LEFT_BOUNDARY_RE =
  /^[\p{Zs}\t\r\n([<「『（【《，。、：；\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]$/u;
const EMAIL_ATEXT_PAIRED_DELIM = new Map([
  ["'", "'"],
  ["`", "`"],
  ["{", "}"],
]);
const EMAIL_ATEXT_QUOTE_OR_BRACE_RE = /^['`{"«‹\u201C\u2018]$/u;
const TIME_SEP_RE = /^[:：.]$/;

const KNOWN_CLI_FLAGS = new Set([
  "-h",
  "--help",
  "--write-baseline",
  "--check-baseline",
  "--references",
  "--predictions",
  "--format",
  "--profile",
]);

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

function isPureIdnaLabel(label) {
  if (!label) return false;
  if (PURE_CJK_LABEL_RE.test(label)) return true;
  return ASCII_LDH_LABEL_RE.test(label.normalize("NFKC"));
}

function isAllowedStructuredRightBoundary(hayCPs, endIdx, entityType) {
  const next = endIdx < hayCPs.length ? hayCPs[endIdx] : "";
  const next2 = endIdx + 1 < hayCPs.length ? hayCPs[endIdx + 1] : "";
  if (!next) return true;
  if (PROSE_RIGHT_DELIM_RE.test(next)) return true;
  // Allow label colon before a numeric value on code_identifier (e.g. "P50:500 ms", "P50：500 ms") while still blocking URL ports (:8080)
  if (entityType === "code_identifier" && (next === ":" || next === "：") && next2 && UNICODE_DIGIT_RE.test(next2)) {
    return true;
  }
  // ASCII clause punctuation (. , ; : ! ?) is valid ONLY at sentence/clause end (followed by EOS, whitespace, or closing delim),
  // rejecting URL/path/domain/identifier continuations like /4092,4093, /4092;v=2, /4092?x=1, .conf.~1~, .conf.备份, v2.4.1.9.
  if (ASCII_CLAUSE_PUNCT_RE.test(next)) {
    return !next2 || PROSE_CLOSING_OR_SPACE_RE.test(next2);
  }
  // CJK clause punctuation (。 ， 、 ： ； ！ ？ ｡) is valid at EOS, space, closing delim, or before CJK prose,
  // while rejecting NFKC-normalized IDNA domain chains (support@example.test。公司.cn, 。公司。ｃｎ, 。公司。中国.cn)
  // and preserving Chinese follow-up sentences containing ASCII tokens (请发给support@example.test。请查看README.md。).
  if (CJK_CLAUSE_PUNCT_RE.test(next)) {
    if (!next2 || PROSE_CLOSING_OR_SPACE_RE.test(next2)) return true;
    if (CJK_SCRIPT_RE.test(next2)) {
      if (entityType === "email" && (next === "。" || next === "｡")) {
        let pos = endIdx + 1;
        const labels = [];
        const seps = [];
        while (pos < hayCPs.length && labels.length < 4) {
          let label = "";
          while (pos < hayCPs.length && DNS_LABEL_CHAR_RE.test(hayCPs[pos])) {
            label += hayCPs[pos];
            pos += 1;
          }
          if (!isPureIdnaLabel(label)) break;
          labels.push(label);
          if (pos < hayCPs.length && DOT_OR_IDNA_SEP_RE.test(hayCPs[pos])) {
            seps.push(hayCPs[pos]);
            pos += 1;
          } else {
            break;
          }
        }
        if (labels.length >= 2) {
          const lastNfkc = labels[labels.length - 1].normalize("NFKC");
          const hasAsciiDot = seps.slice(0, labels.length - 1).some((s) => s === "." || s === "．");
          if (hasAsciiDot || ASCII_TLD_RE.test(lastNfkc)) {
            return false;
          }
        }
      }
      return true;
    }
    return false;
  }
  return false;
}

function isPureNumericTokenEndingAt(hayCPs, idx) {
  if (idx < 0 || !UNICODE_DIGIT_RE.test(hayCPs[idx])) return false;
  let k = idx;
  while (k >= 0 && UNICODE_DIGIT_RE.test(hayCPs[k])) k -= 1;
  // Exclude non-CJK alphanumeric labels like P50 or P95, while allowing CJK prose directly before numbers (e.g. "控制在1 500 ms")
  return k < 0 || !NON_CJK_WORD_CHAR_RE.test(hayCPs[k]);
}

function hasExponentAt(hayCPs, idx) {
  let k = idx;
  while (k < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[k])) k += 1;
  if (k >= hayCPs.length) return false;
  if (EXPONENT_OR_SUPER_RE.test(hayCPs[k])) return true;
  if (hayCPs[k] === "*" && k + 1 < hayCPs.length && hayCPs[k + 1] === "*") return true;
  return false;
}

function hasOperandAfterOp(hayCPs, idx, allowLetters = false) {
  let k = idx;
  while (k < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[k])) k += 1;
  if (k < hayCPs.length && hayCPs[k] === "(") {
    k += 1;
    while (k < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[k])) k += 1;
  }
  if (k < hayCPs.length && UNARY_SIGN_RE.test(hayCPs[k])) {
    k += 1;
    while (k < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[k])) k += 1;
  }
  if (k >= hayCPs.length) return false;
  return allowLetters ? ANY_LETTER_OR_DIGIT_RE.test(hayCPs[k]) : UNICODE_DIGIT_RE.test(hayCPs[k]);
}

function isEntityBoundaryValid(hayCPs, startIdx, endIdx, needleCPs, entityType) {
  const prev = startIdx > 0 ? hayCPs[startIdx - 1] : "";
  const next = endIdx < hayCPs.length ? hayCPs[endIdx] : "";
  const next2 = endIdx + 1 < hayCPs.length ? hayCPs[endIdx + 1] : "";
  const first = needleCPs[0];
  const last = needleCPs[needleCPs.length - 1];

  // 0. Combining marks (\p{M}) and format/joiner controls (\p{Cf}, e.g. ZWNJ/ZWJ) directly attached to either edge alter the token
  if (prev && MARK_OR_FORMAT_RE.test(prev)) return false;
  if (next && MARK_OR_FORMAT_RE.test(next)) return false;

  // 1. Universal Unicode non-CJK word/digit continuation guard
  if (NON_CJK_WORD_CHAR_RE.test(first) && prev && NON_CJK_WORD_CHAR_RE.test(prev)) {
    return false;
  }
  if (NON_CJK_WORD_CHAR_RE.test(last) && next && NON_CJK_WORD_CHAR_RE.test(next)) {
    return false;
  }

  // 2. Symmetric numeric & currency boundary checks (contiguous & spaced signs, symmetric thousands grouping,
  // symmetric exponents/fractions/ratios including signed & parenthesized operands, superscripts, mixed/vulgar fractions,
  // and compound/inverse units like 24 GB/秒, 24 GB·s⁻¹, 24 GB·s**-1, 24 GB·s ^ -1)
  if (entityType === "currency" || entityType === "number") {
    if (prev && (NON_CJK_WORD_CHAR_RE.test(prev) || NUMERIC_LEFT_FORBIDDEN_RE.test(prev))) {
      return false;
    }
    // Left-side tight grouping separator preceded by pure numeric token (e.g. "1’488 ms", "1\u00A0488 ms", "控制在1\u202F500 ms")
    if (
      prev &&
      DECIMAL_OR_GROUP_SEP_RE.test(prev) &&
      startIdx > 1 &&
      isPureNumericTokenEndingAt(hayCPs, startIdx - 2) &&
      UNICODE_DIGIT_RE.test(first)
    ) {
      return false;
    }
    // Left-side inline whitespace checks: spaced unary sign, fraction slash, exponent (^ or **), ratio colon,
    // parenthesized exponent/fraction ("2^(10)", "2 ** (10)"), or left thousands grouping ("控制在1 500 ms")
    let pIdx = startIdx - 1;
    while (pIdx >= 0 && INLINE_SPACE_RE.test(hayCPs[pIdx])) pIdx -= 1;
    if (pIdx >= 0 && hayCPs[pIdx] === "(") {
      let rClose = endIdx;
      while (rClose < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[rClose])) rClose += 1;
      if (rClose < hayCPs.length && hayCPs[rClose] === ")") {
        pIdx -= 1;
        while (pIdx >= 0 && INLINE_SPACE_RE.test(hayCPs[pIdx])) pIdx -= 1;
      }
    }
    if (pIdx >= 0) {
      const leftTok = hayCPs[pIdx];
      if (UNARY_SIGN_RE.test(leftTok) || SLASH_RE.test(leftTok) || leftTok === "^") {
        return false;
      }
      if (leftTok === "*" && pIdx > 0 && hayCPs[pIdx - 1] === "*") {
        return false;
      }
      if (RATIO_COLON_RE.test(leftTok)) {
        let beforeColon = pIdx - 1;
        while (beforeColon >= 0 && INLINE_SPACE_RE.test(hayCPs[beforeColon])) beforeColon -= 1;
        if (isPureNumericTokenEndingAt(hayCPs, beforeColon)) return false;
      }
      // Left space-grouped thousands when entity begins with 3 exact digits and left token is a pure number (allows "P50 500 ms")
      const startsWith3Digits =
        needleCPs.length >= 3 &&
        UNICODE_DIGIT_RE.test(needleCPs[0]) &&
        UNICODE_DIGIT_RE.test(needleCPs[1]) &&
        UNICODE_DIGIT_RE.test(needleCPs[2]) &&
        (needleCPs.length === 3 || !UNICODE_DIGIT_RE.test(needleCPs[3]));
      if (pIdx < startIdx - 1 && startsWith3Digits && isPureNumericTokenEndingAt(hayCPs, pIdx)) {
        return false;
      }
    }

    if (
      next &&
      (NON_CJK_WORD_CHAR_RE.test(next) ||
        PERCENT_OR_RATIO_RE.test(next) ||
        VULGAR_FRACTION_RE.test(next))
    ) {
      return false;
    }
    if (hasExponentAt(hayCPs, endIdx)) return false;

    let nIdx = endIdx;
    while (nIdx < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[nIdx])) nIdx += 1;
    if (nIdx < hayCPs.length) {
      const rightTok = hayCPs[nIdx];
      if (VULGAR_FRACTION_RE.test(rightTok)) return false;
      // Ratio colon followed by optional space/sign/parens + digit (e.g. "10:30", "10 ∶ 30", "10 ∶ −2 s")
      if (RATIO_COLON_RE.test(rightTok) && hasOperandAfterOp(hayCPs, nIdx + 1, false)) {
        return false;
      }
      if (nIdx > endIdx) {
        if (PERCENT_OR_RATIO_RE.test(rightTok)) return false;
        // Space-grouped thousands ("10 000 s") or mixed fraction ("10 1/2 s")
        if (UNICODE_DIGIT_RE.test(rightTok)) {
          let dEnd = nIdx;
          while (dEnd < hayCPs.length && UNICODE_DIGIT_RE.test(hayCPs[dEnd])) dEnd += 1;
          if (dEnd - nIdx === 3) return false;
          let fIdx = dEnd;
          while (fIdx < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[fIdx])) fIdx += 1;
          if (fIdx < hayCPs.length && SLASH_RE.test(hayCPs[fIdx]) && hasOperandAfterOp(hayCPs, fIdx + 1, false)) {
            return false;
          }
        }
      }
      // Spaced or attached fraction/compound-unit slash including signed/parenthesized denominators and CJK units
      if (SLASH_RE.test(rightTok) && hasOperandAfterOp(hayCPs, nIdx + 1, true)) {
        return false;
      }
    }

    // Inverse-unit compound notation across all exponent syntaxes ("24 GB·s⁻¹", "24 GB s⁻¹", "24 GB·秒⁻¹", "24 GB·s**-1", "24 GB·s ^ -1")
    if (next && UNIT_MUL_SEP_RE.test(next)) {
      let uIdx = endIdx;
      while (uIdx < hayCPs.length && UNIT_MUL_SEP_RE.test(hayCPs[uIdx])) uIdx += 1;
      let uEnd = uIdx;
      while (uEnd < hayCPs.length && ANY_LETTER_OR_DIGIT_RE.test(hayCPs[uEnd])) uEnd += 1;
      if (uEnd > uIdx && hasExponentAt(hayCPs, uEnd)) {
        return false;
      }
    }

    if (next && DECIMAL_OR_GROUP_SEP_RE.test(next) && next2 && UNICODE_DIGIT_RE.test(next2)) return false;
    if (next && SIGN_OR_DASH_RE.test(next) && next2 && NON_CJK_WORD_CHAR_RE.test(next2)) return false;
    return true;
  }

  // 3. Timestamp / time boundary checks (reject contiguous & spaced clock prefixes like "09:15:30 UTC" / "会议定于09: 15:30 UTC"
  // and attached/spaced numeric TZ offsets like "15:30 UTC - 0500", while allowing prose colon "15:30 UTC: please confirm."
  // and explicit time ranges like "15:30 UTC - 16:30 UTC")
  if (entityType === "time") {
    if (prev && (NON_CJK_WORD_CHAR_RE.test(prev) || TIME_SEP_RE.test(prev))) return false;
    let tpIdx = startIdx - 1;
    while (tpIdx >= 0 && INLINE_SPACE_RE.test(hayCPs[tpIdx])) tpIdx -= 1;
    if (tpIdx >= 0 && TIME_SEP_RE.test(hayCPs[tpIdx])) {
      let beforeSep = tpIdx - 1;
      while (beforeSep >= 0 && INLINE_SPACE_RE.test(hayCPs[beforeSep])) beforeSep -= 1;
      if (isPureNumericTokenEndingAt(hayCPs, beforeSep)) return false;
    }

    if (next && NON_CJK_WORD_CHAR_RE.test(next)) return false;
    if ((next === ":" || next === "：" || next === "." || next === "．") && next2 && UNICODE_DIGIT_RE.test(next2)) {
      return false;
    }
    let tzIdx = endIdx;
    while (tzIdx < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[tzIdx])) tzIdx += 1;
    if (tzIdx < hayCPs.length && UNARY_SIGN_RE.test(hayCPs[tzIdx])) {
      let afterSign = tzIdx + 1;
      while (afterSign < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[afterSign])) afterSign += 1;
      if (afterSign < hayCPs.length && UNICODE_DIGIT_RE.test(hayCPs[afterSign])) {
        // Distinguish prose time ranges ("15:30 UTC - 16:30 UTC") from numeric/compact TZ offsets ("15:30 UTC - 0500", "15:30 UTC - 05:00"):
        // compact 4-digit offsets without colon/suffix are ALWAYS rejected as TZ offsets.
        const isSpacedHyphenRange = tzIdx > endIdx && afterSign > tzIdx + 1 && hayCPs[tzIdx] === "-";
        if (isSpacedHyphenRange) {
          let numEnd = afterSign;
          while (numEnd < hayCPs.length && UNICODE_DIGIT_RE.test(hayCPs[numEnd])) numEnd += 1;
          const leadNum = Number(hayCPs.slice(afterSign, numEnd).join(""));
          let afterClock = numEnd;
          let hasColon = false;
          if (afterClock < hayCPs.length && (hayCPs[afterClock] === ":" || hayCPs[afterClock] === "：")) {
            hasColon = true;
            afterClock += 1;
            while (afterClock < hayCPs.length && UNICODE_DIGIT_RE.test(hayCPs[afterClock])) afterClock += 1;
          }
          while (afterClock < hayCPs.length && INLINE_SPACE_RE.test(hayCPs[afterClock])) afterClock += 1;
          let sufEnd = afterClock;
          while (sufEnd < hayCPs.length && /[A-Za-z]/.test(hayCPs[sufEnd])) sufEnd += 1;
          const suf = hayCPs.slice(afterClock, sufEnd).join("");
          if ((hasColon && Number.isFinite(leadNum) && leadNum > 14 && leadNum <= 23) || TIME_SUFFIX_RE.test(suf)) {
            return true;
          }
        }
        return false;
      }
    }
    return true;
  }

  // 4. Structured token allowlist (path, url, email, code_identifier, ticket, product_or_version)
  if (
    entityType === "path" ||
    entityType === "url" ||
    entityType === "email" ||
    entityType === "code_identifier" ||
    entityType === "ticket" ||
    entityType === "product_or_version"
  ) {
    if (prev) {
      if (!PROSE_LEFT_DELIM_RE.test(prev)) return false;
      // For emails, RFC 5322 local-part characters like ', `, and { are only valid opening prose delimiters
      // when preceded by an outer prose boundary AND closed by their matching delimiter on the right.
      if (entityType === "email" && EMAIL_ATEXT_QUOTE_OR_BRACE_RE.test(prev)) {
        const beforePrev = startIdx > 1 ? hayCPs[startIdx - 2] : "";
        if (beforePrev && !EMAIL_OUTER_LEFT_BOUNDARY_RE.test(beforePrev)) {
          return false;
        }
        const expectedClose = EMAIL_ATEXT_PAIRED_DELIM.get(prev);
        if (expectedClose && next !== expectedClose) {
          return false;
        }
      }
    }
    return isAllowedStructuredRightBoundary(hayCPs, endIdx, entityType);
  }

  // 5. Default / person / date / safety_negation: prevent hyphenated extensions
  if (prev && SIGN_OR_DASH_RE.test(prev) && startIdx > 1 && NON_CJK_WORD_CHAR_RE.test(hayCPs[startIdx - 2])) return false;
  if (next && SIGN_OR_DASH_RE.test(next) && next2 && NON_CJK_WORD_CHAR_RE.test(next2)) return false;
  return true;
}

export function countEntityOccurrences(text, entityText, entityType = "default") {
  const hayCPs = Array.from(String(text).normalize("NFC"));
  const needleCPs = Array.from(String(entityText).normalize("NFC"));
  const nLen = needleCPs.length;
  if (nLen === 0 || nLen > hayCPs.length) return 0;

  let count = 0;
  let i = 0;
  while (i <= hayCPs.length - nLen) {
    let matched = true;
    for (let j = 0; j < nLen; j += 1) {
      if (hayCPs[i + j] !== needleCPs[j]) {
        matched = false;
        break;
      }
    }
    if (matched && isEntityBoundaryValid(hayCPs, i, i + nLen, needleCPs, entityType)) {
      count += 1;
      i += nLen;
    } else {
      i += 1;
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
  // Overflow-safe incremental mean (handles large finite numbers such as 1e308 without Infinity)
  let mean = 0;
  for (let i = 0; i < n; i += 1) {
    mean += (sorted[i] - mean) / (i + 1);
  }
  const roundedMean = Math.abs(mean) < 1e14 ? Math.round(mean * 10) / 10 : mean;
  return {
    count: n,
    min: sorted[0],
    p50: quantile(50),
    p90: quantile(90),
    p95: quantile(95),
    p99: quantile(99),
    max: sorted[n - 1],
    mean: roundedMean,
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

    for (const strField of ["category", "language", "reference_text"]) {
      if (typeof row[strField] !== "string" || row[strField].trim() === "") {
        throw new Error(`Fixture line ${line}: ${strField} must be a non-empty string`);
      }
    }
    if (Array.from(row.language).length < 2 || !/^[^\s\u0085][^\r\n\u000B\u000C\u0085\u2028\u2029]*[^\s\u0085]$/u.test(row.language)) {
      throw new Error(`Fixture line ${line}: language must be a single-line trimmed string of >= 2 Unicode code points`);
    }
    // Validate optional baseline fields whenever present (even on custom reference corpora)
    for (const optField of baselineOnlyFields) {
      if (optField in row) {
        if (typeof row[optField] !== "string" || row[optField].trim() === "") {
          throw new Error(`Fixture line ${line}: ${optField} must be a non-empty string when present`);
        }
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
      const canonicalEntText = ent.text.normalize("NFC");
      if (seenEntTexts.has(canonicalEntText)) {
        throw new Error(`Fixture ${row.id}: duplicate entity text ${JSON.stringify(ent.text)} after NFC normalization (use count instead)`);
      }
      seenEntTexts.add(canonicalEntText);
      if (!VALID_ENTITY_TYPES.has(ent.type)) {
        throw new Error(`Fixture ${row.id}: unrecognized entity.type ${String(ent.type)}`);
      }
      const expectedCount = ent.count === undefined ? 1 : ent.count;
      if (!Number.isInteger(expectedCount) || expectedCount < 1) {
        throw new Error(`Fixture ${row.id}: entity.count must be a positive integer`);
      }
      const actualInRef = countEntityOccurrences(row.reference_text, canonicalEntText, ent.type);
      if (actualInRef !== expectedCount) {
        throw new Error(
          `Fixture ${row.id}: entity ${JSON.stringify(ent.text)} (${ent.type}) occurs ${actualInRef} time(s) in reference_text, expected ${expectedCount}`,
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
      const canonicalEntText = ent.text.normalize("NFC");
      const reqCount = ent.count === undefined ? 1 : ent.count;
      const hypCount = countEntityOccurrences(hypRaw, canonicalEntText, ent.type);
      const kept = Math.min(hypCount, reqCount);
      caseEntTotal += reqCount;
      caseEntPreserved += kept;
      if (kept < reqCount) {
        missedEntities.push({
          text: canonicalEntText,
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
      description: "Reference target control (fixture reference_text echoed verbatim)",
      predictions: fixtures.map((fx) => ({ id: fx.id, hypothesis: fx.reference_text })),
    },
    {
      name: "raw_asr_unformatted",
      description: "Controlled raw ASR input stream from fixtures (raw_asr_input)",
      predictions: fixtures.map((fx) => ({ id: fx.id, hypothesis: fx.raw_asr_input })),
    },
    {
      name: "over_aggressive_rewrite",
      description: "Controlled synthetic rewrite input from fixtures (synthetic_over_aggressive_hypothesis)",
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
      "100% synthetic, zero-PII fixtures evaluating deterministic harness verification profiles (not commercial ASR/LLM product rankings). All figures are computed directly from the fixture JSONL inputs.",
    dataset_provenance: {
      fixture_count: fixtures.length,
      fixtures_sha256_12: fixturesSha25612,
      languages: [...new Set(fixtures.map((f) => f.language))],
      total_entities: fixtures.reduce((sum, f) => sum + f.entities.reduce((s, e) => s + (e.count || 1), 0), 0),
    },
    metric_definitions: {
      normalized_wer_pct: "Micro-averaged word Levenshtein distance / reference words after Unicode NFC normalization, lowercase folding, and Unicode punctuation/symbol stripping.",
      normalized_cer_pct: "Micro-averaged Unicode codepoint Levenshtein distance / reference codepoints after Unicode NFC normalization, lowercase folding, punctuation/symbol stripping, and whitespace removal (supports CJK/code-switching).",
      surface_cer_pct: "Micro-averaged Unicode codepoint Levenshtein distance / reference codepoints after Unicode NFC normalization only (preserves casing, punctuation, whitespace, and symbols to measure surface editing burden).",
      surface_word_edit_rate_pct: "Micro-averaged whitespace-token Levenshtein distance / reference tokens after Unicode NFC normalization only (preserves casing and punctuation).",
      entity_preservation_pct: "Case-sensitive, Unicode NFC-normalized, entity-type-aware boundary-checked and multiplicity-checked ground-truth entity preservation across names, dates, times, currencies, numbers, URLs, paths, emails, tickets, versions, code identifiers, and safety negations.",
      latency_ms: "Optional per-case latency summary using nearest-rank percentiles (P50/P90/P95/P99) and overflow-safe mean; serializes as null when predictions do not supply latency_ms.",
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
    "## 1. Synthetic Harness Profile Scorecard",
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
    const missedTotal = overProfile.summary.entities_total - overProfile.summary.entities_preserved;
    const overFinding =
      missedTotal > 0
        ? `- **Entity preservation vs. WER (${mdCode(overProfile.profile)})**: Measured \`${overProfile.summary.normalized_wer_pct.toFixed(1)}%\` normalized WER and \`${overProfile.summary.surface_cer_pct.toFixed(1)}%\` surface CER, with \`${missedTotal}\` missed ground-truth entities across \`${overProfile.summary.entity_corrupted_cases}/${overProfile.case_count}\` cases (\`${overProfile.summary.entity_preservation_pct.toFixed(1)}%\` entity preservation; affected entity types: ${corruptedTypes.map((t) => mdCode(t)).join(", ")}).`
        : `- **Entity preservation vs. WER (${mdCode(overProfile.profile)})**: Measured \`${overProfile.summary.normalized_wer_pct.toFixed(1)}%\` normalized WER, \`${overProfile.summary.surface_cer_pct.toFixed(1)}%\` surface CER, and \`${overProfile.summary.entity_preservation_pct.toFixed(1)}%\` entity preservation (\`${overProfile.summary.entities_preserved}/${overProfile.summary.entities_total}\`; no corrupted entities observed in this run).`;
    lines.push(
      "",
      `- **Surface edit burden (${mdCode(rawProfile.profile)})**: Measured \`${rawProfile.summary.surface_cer_pct.toFixed(1)}%\` surface character edit burden, \`${rawProfile.summary.normalized_wer_pct.toFixed(1)}%\` normalized WER, and \`${rawProfile.summary.entity_preservation_pct.toFixed(1)}%\` exact entity preservation (\`${rawProfile.summary.entities_preserved}/${rawProfile.summary.entities_total}\`).`,
      overFinding,
    );
  }

  lines.push(
    "",
    `## 2. Entity Corruptions Observed on ${mdCode("over_aggressive_rewrite")} (\`${corruptedCases.length}\` Cases)`,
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
    "Supply a JSONL file (or `-` for stdin) containing `{ \"id\": \"DICT-01\", \"hypothesis\": \"...\", \"latency_ms\": 412 }` for every fixture ID (`latency_ms` is optional, but if supplied must appear on every row). Custom `--references` JSONL files require `id`, `category`, `language` (trimmed length >= 2), `reference_text`, and `entities` (`raw_asr_input` and `synthetic_over_aggressive_hypothesis` are optional on custom corpora, and validated as non-empty strings when present):",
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

function readOptionValue(argv, index, flag, { allowDash = false } = {}) {
  const val = argv[index + 1];
  if (val === undefined || val === "") {
    throw new Error(`${flag} requires a value`);
  }
  if (KNOWN_CLI_FLAGS.has(val) || (val.startsWith("-") && !(allowDash && val === "-"))) {
    throw new Error(`${flag} received flag-like token ${val} instead of a value`);
  }
  return val;
}

export function parseCliArgs(argv) {
  const opts = {
    mode: null,
    references: fileURLToPath(FIXTURES_PATH),
    predictions: null,
    format: "markdown",
    profile: "custom",
    help: false,
  };
  const evalOnlyFlags = [];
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
      opts.references = readOptionValue(argv, i, "--references");
      i += 1;
      evalOnlyFlags.push("--references");
    } else if (arg === "--predictions") {
      opts.predictions = readOptionValue(argv, i, "--predictions", { allowDash: true });
      i += 1;
      evalOnlyFlags.push("--predictions");
    } else if (arg === "--format") {
      const val = readOptionValue(argv, i, "--format");
      i += 1;
      if (val !== "markdown" && val !== "json") throw new Error("--format must be markdown or json");
      opts.format = val;
      evalOnlyFlags.push("--format");
    } else if (arg === "--profile") {
      opts.profile = readOptionValue(argv, i, "--profile");
      i += 1;
      evalOnlyFlags.push("--profile");
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  if ((opts.mode === "write-baseline" || opts.mode === "check-baseline") && evalOnlyFlags.length > 0) {
    throw new Error(`--${opts.mode} cannot be combined with ${evalOnlyFlags.join(", ")}`);
  }
  if (!opts.mode) opts.mode = "eval";
  return opts;
}

export function cliHelp() {
  return `Zero-dependency dictation & transcript-polish evaluation CLI.

Usage:
  npm run --silent eval:dictation -- --references <jsonl> --predictions <jsonl|-> [--format markdown|json] [--profile name]
  npm run eval:dictation:baseline
  npm run eval:dictation:check`;
}

async function readInputPathOrStdin(target) {
  if (target === "-") {
    const chunks = [];
    for await (const chunk of process.stdin) chunks.push(chunk);
    return Buffer.concat(chunks).toString("utf8");
  }
  return readFile(target, "utf8");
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
    throw new Error("--predictions <path|-> is required (or pass --write-baseline / --check-baseline)");
  }
  const [rawRefs, rawPreds] = await Promise.all([
    readFile(opts.references, "utf8"),
    readInputPathOrStdin(opts.predictions),
  ]);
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
