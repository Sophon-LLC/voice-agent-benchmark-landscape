import { createHash } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
import { dirname } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";

import { mdCode, mdTableCode } from "./analyze-coverage.mjs";
import { roundRatePct } from "./eval-dictation.mjs";
import {
  computeLatencyStats,
  isSingleLineNonEmpty,
  parseStrictJsonLine,
} from "./eval-voice-action-safety.mjs";

const rootUrl = new URL("../", import.meta.url);
export const REPO_BLOB_BASE = "https://github.com/Sophon-LLC/voice-agent-benchmark-landscape/blob/main";

export const FIXTURES_PATH = new URL("data/meeting-notes-eval-fixtures.jsonl", rootUrl);
export const FIXTURES_SCHEMA_PATH = new URL("data/meeting-notes-eval-schema.json", rootUrl);

export const BASELINE_OUTPUT_PATHS = {
  json: new URL("results/meeting-notes-eval-baseline.json", rootUrl),
  resultsMd: new URL("results/MEETING-NOTES-EVAL-BASELINE.md", rootUrl),
  docsMd: new URL("docs/MEETING_NOTES_EVAL_BASELINE.md", rootUrl),
};

export const VALID_CATEGORIES = new Set([
  "direct_action_and_decision",
  "retracted_or_superseded_action",
  "unstated_owner_or_deadline",
  "cross_speaker_attribution_trap",
  "tentative_brainstorm_vs_decision",
  "multilingual_code_switch_meeting",
]);

export const VALID_DECISION_STATUSES = new Set([
  "decided",
  "deferred",
  "open_question",
]);

const ID_RE = /^[A-Z0-9][A-Z0-9_-]{1,31}$/;
const LANGUAGE_TAG_RE = /^[a-z]{2,3}(?:-[a-zA-Z0-9]{2,8})*$/;
const ISO_DATE_RE = /^\d{4}-(?:0[1-9]|1[0-2])-(?:0[1-9]|[12]\d|3[01])$/;
const PURE_NUMERIC_RE = /^\d+(?:\.\d+)?$/;
const DIGIT_CHAR_RE = /^\p{N}$/u;
const LEXICAL_CHAR_RE = /^[\p{Script=Latin}\p{N}_]$/u;
const IDENT_CHAR_RE = /^[\p{Script=Latin}\p{N}_@]$/u;
const ALNUM_CHAR_RE = /^[\p{Script=Latin}\p{N}]$/u;
// Complete RFC 5322 §3.2.3 atext + dot + @ for email local-part boundary protection
const EMAIL_LOCAL_NEIGHBOR_RE = /^[\p{Script=Latin}\p{N}!#$%&'*+\-/=?^_`{|}~.@]$/u;
const FORBIDDEN_KEYS = new Set(["__proto__", "constructor", "prototype"]);

const DIRECT_NEG_WORDS = new Set([
  "no",
  "not",
  "never",
  "neither",
  "nor",
  "without",
  "don't",
  "dont",
  "doesn't",
  "doesnt",
  "didn't",
  "didnt",
  "won't",
  "wont",
  "cannot",
  "can't",
  "cant",
  "shouldn't",
  "shouldnt",
  "mustn't",
  "mustnt",
  "wouldn't",
  "wouldnt",
  "couldn't",
  "couldnt",
  "shan't",
  "shant",
  "mayn't",
  "mightn't",
  "needn't",
  "oughtn't",
  "daren't",
  "isn't",
  "isnt",
  "aren't",
  "arent",
  "wasn't",
  "wasnt",
  "weren't",
  "werent",
  "hasn't",
  "hasnt",
  "haven't",
  "havent",
  "hadn't",
  "hadnt",
]);
const NEGATIVE_IMPLICATIVE_VERBS = new Set(["forget", "fail", "hesitate", "neglect", "omit"]);
const DISABLE_VERBS = new Set(["disable", "disabled", "disabling"]);
const ENABLE_VERBS = new Set(["enable", "enabled", "enabling"]);
const NON_FINITE_AUX_WORDS = new Set(["be", "been", "being"]);
const FINITE_AUX_WORDS = new Set([
  "do",
  "does",
  "did",
  "will",
  "would",
  "shall",
  "should",
  "must",
  "can",
  "may",
  "might",
  "is",
  "are",
  "was",
  "were",
  "am",
  "has",
  "have",
  "had",
  "don't",
  "dont",
  "doesn't",
  "doesnt",
  "didn't",
  "didnt",
  "won't",
  "wont",
  "cannot",
  "can't",
  "cant",
  "shouldn't",
  "shouldnt",
  "mustn't",
  "mustnt",
  "wouldn't",
  "wouldnt",
  "couldn't",
  "couldnt",
  "shan't",
  "shant",
  "mayn't",
  "mightn't",
  "needn't",
  "oughtn't",
  "daren't",
  "isn't",
  "isnt",
  "aren't",
  "arent",
  "wasn't",
  "wasnt",
  "weren't",
  "werent",
  "hasn't",
  "hasnt",
  "haven't",
  "havent",
  "hadn't",
  "hadnt",
]);
const SUBJECT_CONTROL_TO_VERBS = new Set([
  "allowed",
  "permitted",
  "authorized",
  "required",
  "expected",
  "forced",
  "supposed",
  "able",
  "unable",
  "going",
  "about",
  "trying",
  "try",
  "tried",
  "attempt",
  "attempts",
  "attempted",
  "attempting",
  "agree",
  "agrees",
  "agreed",
  "agreeing",
  "want",
  "wants",
  "wanted",
  "need",
  "needs",
  "needed",
  "needing",
  "have",
  "has",
  "had",
  "having",
  "plan",
  "plans",
  "planned",
  "planning",
  "intend",
  "intends",
  "intended",
  "decide",
  "decides",
  "decided",
  "choose",
  "chooses",
  "chose",
  "chosen",
  "likely",
  "ready",
  "willing",
  "reason",
]);
const OBJECT_CONTROL_TO_VERBS = new Set([
  "allow",
  "allows",
  "allowed",
  "allowing",
  "permit",
  "permits",
  "permitted",
  "permitting",
  "authorize",
  "authorizes",
  "authorized",
  "authorizing",
  "require",
  "requires",
  "required",
  "requiring",
  "ask",
  "asks",
  "asked",
  "asking",
  "tell",
  "tells",
  "told",
  "telling",
  "expect",
  "expects",
  "expected",
  "expecting",
  "force",
  "forces",
  "forced",
  "forcing",
  "get",
  "gets",
  "got",
  "getting",
]);
const PARTICIPIAL_OBJECT_CONTROL_VERBS = new Set([
  "allowed",
  "permitted",
  "authorized",
  "required",
  "expected",
  "forced",
]);
const ADJUNCT_PREPOSITIONS = new Set([
  "under",
  "by",
  "in",
  "at",
  "for",
  "on",
  "during",
  "within",
  "across",
]);
const PERSONAL_SUBJECT_PRONOUNS = new Set(["we", "they", "he", "she", "it", "you", "i"]);
const CONDITIONAL_SUBORDINATORS = new Set(["if", "when", "whenever", "because", "since", "once"]);
const SUBJECT_NP_STOP_WORDS = new Set([
  "who",
  "whom",
  "whose",
  "which",
  "that",
  "if",
  "when",
  "whenever",
  "because",
  "since",
  "once",
  "after",
  "before",
]);
const NEGATED_VERB_PHRASE_RE = /^(?:do\s+not|don't|dont|not)\s+([a-z][a-z0-9_-]*)$/i;
const CAUSATIVE_BARE_VERBS = new Set(["let", "lets", "letting", "make", "makes", "made", "making"]);
const DELAY_VERBS = new Set([
  "wait",
  "waiting",
  "delay",
  "delaying",
  "postpone",
  "postponing",
  "defer",
  "deferring",
  "pause",
  "pausing",
  "hesitate",
  "hesitating",
]);
const DIRECT_DELAY_VERBS = new Set([
  "delay",
  "delaying",
  "postpone",
  "postponing",
  "defer",
  "deferring",
  "pause",
  "pausing",
]);
const SPINE_ADVERBS = new Set([
  "ever",
  "even",
  "just",
  "simply",
  "still",
  "now",
  "then",
  "later",
  "otherwise",
  "else",
  "afterward",
  "afterwards",
  "thereafter",
  "again",
  "actually",
  "first",
  "really",
  "already",
  "always",
  "also",
  "yet",
  "longer",
  "anymore",
  "further",
  "any",
  "all",
  "at",
  "under",
  "circumstances",
  "for",
  "reason",
]);
const DETERMINER_WORDS = new Set(["the", "a", "an", "this", "that", "these", "those", "my", "our", "your", "their"]);
const DELAY_NP_HEADS = new Set(["list", "lists", "queue", "queues", "room", "rooms", "period", "periods", "state"]);
const REPORTING_THAT_VERBS = new Set([
  "know",
  "knows",
  "knew",
  "confirm",
  "confirms",
  "confirmed",
  "decide",
  "decides",
  "decided",
  "agree",
  "agrees",
  "agreed",
  "note",
  "notes",
  "noted",
  "state",
  "states",
  "stated",
  "ensure",
  "ensures",
  "ensured",
  "verify",
  "verifies",
  "verified",
  "say",
  "says",
  "said",
  "report",
  "reports",
  "reported",
  "sure",
  "clear",
]);
const REL_PRONOUN_WORDS = new Set(["who", "whom", "whose", "which", "that"]);
const POSITIVE_SUBJECT_DETERMINERS = new Set([
  "the",
  "a",
  "an",
  "this",
  "these",
  "those",
  "my",
  "our",
  "your",
  "their",
  "every",
  "each",
  "some",
  "most",
  "all",
  "any",
]);
const NP_INTERNAL_PREPOSITIONS = new Set(["with", "without", "of", "from", "on", "in", "for", "at", "to"]);
const REL_ANTECEDENT_NOUNS = new Set([
  "anyone",
  "someone",
  "everyone",
  "nobody",
  "people",
  "person",
  "users",
  "user",
  "operators",
  "operator",
  "scripts",
  "script",
  "things",
  "thing",
]);
const NEGATIVE_SUBJECT_PRONOUNS = new Set(["nobody", "nothing", "none"]);
const NEG_QUANTIFIER_EXCLUSION_PREV = new Set(["with", "have", "has", "had", "having", "is", "are", "was", "were"]);
const CLAUSE_COORD_WORDS = new Set([
  "and",
  "but",
  "instead",
  "while",
  "however",
  "unless",
  "whereas",
  "although",
  "though",
]);
const CLAUSE_BREAK_RE = /[,;.:!?()[\]{}—–/，、；。！？：]/;
// Full Unicode Dash property (all 31 Dash code points incl. U+2011, U+2012, U+2053, U+207B, U+208B, U+2212) plus wave/tilde/ellipsis range separators
const RANGE_DASH_RE = /^(?:\p{Dash}|~|\u301C|\uFF5E|\u2026)$/u;
const DECIMAL_SEP_RE = /^[.\uFF0E\uFE52\u066B]$/;
const GROUPING_SEP_RE = /^[,\uFF0C\uFE50\u066C'_]$/;
const IDENT_SEP_RE = /^[-._]$/;
const FULLWIDTH_VERSION_DOT_RE = /^[\uFF0E\uFE52\uFF61]$/;
const DOMAIN_SEP_RE = /^[-._\u3002\uFF0E\uFF61]$/;
const DOMAIN_EXPLICIT_DOT_RE = /^[.\uFF0E\uFF61]$/;
const DOMAIN_TLD_RE = /\.(?:[a-z]{2,}|xn--[a-z0-9-]+)$/i;
const DOMAIN_LABEL_CHAR_RE = /^[\p{L}\p{N}_]$/u;
const ASCII_DNS_LABEL_RE = /^[A-Za-z0-9-]+$/;
const TITLE_CASE_NAME_RE = /^[A-Z][a-z]+$/;
const LATIN_LETTER_RE = /^\p{Script=Latin}$/u;
const NUMERIC_MAGNITUDE_PREFIX_RE = /[十百千万萬亿億兆]\s*$/;
const NUMERIC_LEFT_NEG_RE =
  /(?:不是|而非|不再是|不再为|非|除了)\s*['"`\u2018\u201C\u300C\u300E]?$|\b(?:not(?:\s+(?:to|at|for|as|by|every|per))?|no\s+longer|never|instead\s+of|rather\s+than|other\s+than|except(?:\s+for)?|excluding|without)\s+(?:the\s+|a\s+|an\s+|every\s+|per\s+)?['"`\u2018\u201C\u300C\u300E]?$/i;
const NUMERIC_MAGNITUDE_SUFFIX_RE = /^\s*(?:[十百千万萬亿億兆倍]|(?:thousand|million|billion|trillion)\b)/i;
const NUMERIC_CJK_UNIT =
  "(?:(?:件|回|次|条|个|日|天|秒|分钟|分|小时|時間|時|リクエスト)(?:\\s*[\\/\\uFF0F]\\s*(?:秒|分钟|分|小时|時間|時|日|天|s|sec|min|hr|h|d))?|[\\/\\uFF0F]\\s*(?:分钟|分|秒|小时|時間|時|日|天)|req\\s*[\\/\\uFF0F]\\s*min|rpm)";
const NUMERIC_EN_UNIT =
  "(?:(?:\\p{Dash})?(?:(?:calendar|business|working|full|consecutive|rolling|total|fiscal|standard|whole)(?:\\s+|\\p{Dash})){0,2}(?:\\p{Dash})?[a-z]+(?:\\s*[\\/\\uFF0F]\\s*[a-z]+)?(?:\\s+(?:per|every)\\s+[a-z]+)?['\"`\\u2019\\u201D]?)";
const NUMERIC_SHARED_UNIT = `(?:${NUMERIC_CJK_UNIT}|${NUMERIC_EN_UNIT})`;
const NUMERIC_DEST_NUM = "\\p{Nd}+(?:[,，\\uFE50\\u066C'_\\u2019.\\uFF0E\\uFE52\\u066B]\\p{Nd}+)*";
const NUMERIC_JA_FROM_RANGE_RE = new RegExp(
  `^[\\s\\u3000]*(?:${NUMERIC_SHARED_UNIT})?[\\s\\u3000]*(?:から[^。！？!?\\n,;]*?\\p{Nd}|を[^。！？!?\\n,;]{0,8}${NUMERIC_DEST_NUM}(?:[\\s\\u3000]*${NUMERIC_SHARED_UNIT})?(?:[^。！？!?\\n,;]{0,12})?[\\s\\u3000]*(?:に変更|に引き上げ|に引き下げ|に増|に減|に改|へ変更|へ))`,
  "iu",
);
const NUMERIC_JA_NEG_REPLACE_RE = new RegExp(
  `^[\\s\\u3000]*(?:${NUMERIC_SHARED_UNIT})?[\\s\\u3000]*(?:のまま)?(?:ではなく|じゃなく|でなく|ではない|じゃない|にせず|にしない|としない|とはしない|[にでと]?(?:設定|確定|合意|固定|決定)(?:せず|しない|しません|しなかった|しないで|していない|してない|できない|されない|してはならない|してはいけない|してはなりません|してはいけません|してはだめ|してはダメ)|をやめ|を取り消|を撤回|以外|未満)`,
  "iu",
);
const NUMERIC_ZH_REPLACE_RE = new RegExp(
  `^[\\s\\u3000]*(?:${NUMERIC_SHARED_UNIT})?[\\s\\u3000]*(?:改为|改成|调整为|变成|变更为|变更|提高到|提升到|降至|降到|到)[^。！？!?\\n,;]*?\\p{Nd}`,
  "iu",
);
const NUMERIC_EN_TO_RANGE_RE = new RegExp(`^\\s*(?:${NUMERIC_SHARED_UNIT}\\s+)?to\\s+['"\`\\u2018\\u201C]?\\p{Nd}`, "iu");
const NUMERIC_BETWEEN_LEFT_PREFIX_RE = /\bbetween\s+['"`\u2018\u201C]?$/i;
const NUMERIC_BETWEEN_LEFT_SECOND_RE = /\bbetween\s+['"`\u2018\u201C]?\p{Nd}[^\n,;]{0,24}\band\s+['"`\u2018\u201C]?$/iu;
const NUMERIC_BETWEEN_RIGHT_AND_RE = new RegExp(
  `^\\s*(?:${NUMERIC_SHARED_UNIT}\\s+)?and\\s+['"\`\\u2018\\u201C]?\\p{Nd}`,
  "iu",
);
const NUMERIC_ARROW_REPLACE_RE = new RegExp(
  `^[\\s\\u3000]*(?:${NUMERIC_SHARED_UNIT}[\\s\\u3000]*)?(?:→|⇒|->|➡|➔|⟶|⟹)[^。！？!?\\n,;]{0,8}\\p{Nd}`,
  "iu",
);
const PROSE_DECIMAL_PREFIX_RE =
  /(?:为|是|达|至|约|占|到|在|成|增|降|超|第|约有|高达|低于|高于|达到|约为|设为|改为|定为|升级到|升至|降至|[:：=])v?\d+$/i;
const REPORTING_HEADER_FALLBACK_TERMS = new Set(["confirmed", "確定", "合意"]);
const TOPIC_NOUN_FALLBACK_TERMS = new Set([
  "default",
  "confirmed",
  "opt-in",
  "retention",
  "standard",
  "rotation",
  "limit",
  "bundle",
  "vim",
  "multi-currency",
  "lua",
  "survey",
  "问卷",
  "レート",
  "上限",
  "確定",
  "合意",
]);
const NEG_CLAUSE_LOOKAHEAD =
  "(?:(?:(?:nobody|nothing|none|no\\s+(?:one|[a-z0-9_-]+(?:\\s+[a-z0-9_-]+){0,2})|neither(?:\\s+[a-z0-9_-]+){0,2})\\s+(?:will|would|shall|should|must|can|could|may|might|do|does|did|is|are|was|were|has|have|had))|(?:(?:we|they|it|he|she|you|i|(?:the|our|their|my|your|this|that)\\s+[a-z0-9_-]+(?:\\s+[a-z0-9_-]+){0,3}|[a-z][a-z0-9_-]+(?:\\s+[a-z][a-z0-9_-]+){0,3})\\s+)?(?:(?:do|does|did|will|would|shall|should|must|can|could|may|might|is|are|was|were|am|has|have|had|need|ought|dare)\\s+(?:not|never)|(?:don't|dont|doesn't|doesnt|didn't|didnt|won't|wont|wouldn't|wouldnt|shan't|shant|shouldn't|shouldnt|mustn't|mustnt|cannot|can't|cant|couldn't|couldnt|mayn't|mightn't|isn't|isnt|aren't|arent|wasn't|wasnt|weren't|werent|hasn't|hasnt|haven't|havent|hadn't|hadnt|needn't|oughtn't|daren't)|never|not|no\\s+longer))\\b";
const CLAUSE_BIND_SPLIT_RE = new RegExp(
  `(?:\\.(?=\\s|$)|[!?;。！？；\\n]|(?:,\\s*|\\s+)(?:but|however|whereas|while|even\\s+though|although|though)\\s+|,\\s*(?:yet|then|so)\\s+|\\s+(?:yet|and)\\s+(?=${NEG_CLAUSE_LOOKAHEAD}))+`,
  "i",
);
const IND_AND_VERB_CLAUSE_RE =
  /(?:,\s*|\s+)(?:and|yet)\s+(?=(?:(?:we|they|it|he|she|you|i|(?:the|our|their|my|your)\s+[a-z0-9_-]+(?:\s+[a-z0-9_-]+){0,3}|[a-z][a-z0-9_-]+(?:\s+[a-z][a-z0-9_-]+){0,3})\s+)?(?:(?:will|would|should|shall|must|can|could|may|might|did|do|does|have|has|had|are|is|was|were)\s+)?(?:(?:recently|already|also|then|now|immediately|just|still)\s+)?(?:cancel|cancelled|canceled|abort|aborted|halt|halted|skip|skipped|retract|retracted|scratch|scratched|perform|execute|run|resume|restart|retry|rerun|re-run|schedule|trigger|rotate|export|push|publish|drop|delete|remove|keep|retain|preserve|set|enable|disable|approve|reject|adopt|ship|launch|complete|update|add|finalize|fix|record|draft|profile|share|write|document|archive|open|include|exclude|merge|lock|standardize|revert)\b)/gi;
const SHARED_TRAILING_SUBORDINATORS =
  "(?:even\\s+if|only\\s+if|as\\s+soon\\s+as|provided(?:\\s+that)?|assuming(?:\\s+that)?|whether(?:\\s+or\\s+not)?|regardless\\s+of\\s+whether|after|before|once|when|whenever|until|because|since|unless|if)";
const TRAILING_SUB_CLAUSE_SPLIT_RE = new RegExp(
  `(?:,\\s*|\\s+)(?=${SHARED_TRAILING_SUBORDINATORS}\\s+(?:(?:cancelling|canceling|aborting|halting|skipping|retracting|scratching)\\b|(?:(?:the|a|an|this|that|our|their|my|your)\\s+#?[a-z0-9_.-]+(?:\\s+#?[a-z0-9_.-]+){0,2}|we|they|it|he|she|you|i|[a-zA-Z#][a-zA-Z0-9_.-]*(?:\\s+#?[a-zA-Z0-9_.-]+){0,2})\\s+(?:is|are|was|were|has|have|had|will|would|shall|should|can|could|may|might|did|do|does|isn't|aren't|wasn't|weren't|hasn't|haven't|hadn't|won't|wouldn't|shouldn't|can't|couldn't|don't|doesn't|didn't|cancel|cancels|cancelled|canceled|abort|aborts|aborted|halt|halts|halted|skip|skips|skipped|retract|retracts|retracted|scratch|scratches|scratched)\\b))`,
  "gi",
);
const INITIAL_TEMPORAL_SUB_CLAUSE_RE = new RegExp(
  `^(?:${SHARED_TRAILING_SUBORDINATORS}|even\\s+though|although|though|while)\\s+[^,]{3,90},\\s+`,
  "i",
);
const HAS_CJK_CHAR_RE = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u;
const CJK_COMMA_SPLIT_RE = /[，、,](?!\d)/gu;
const TRAILING_STANDALONE_PAREN_AFTER_STOP_RE =
  /([.!?;。！？；])\s*(\([^)]+\)|（[^）]+）|\[[^\]]+\](?!\()|【[^】]+】)/g;
const TRAILING_SUBJECTLESS_CANCEL_AFTER_STOP_RE =
  /([.!?;。！？；])\s*((?:(?:cancelled|canceled|aborted|halted|skipped|retracted|scratched|dropped|postponed|deferred|abandoned|discarded|shelved|voided|withdrawn|obsolete)|(?:do\s+not|don't|dont|must\s+not|mustn't|should\s+not|shouldn't|will\s+not|won't|cannot|can't|never)\s+(?:be\s+)?([a-z][a-z0-9_-]*)(?:\s+(?:up|out|on|off|in|over|back|it|them|this|that)){0,2}|(?:not\s+to\s+be\s+[a-z][a-z0-9_-]*(?:\s+by\s+(?:anyone|(?:the\s+)?[a-z][a-z0-9_-]*))?)|(?:(?:no\s+longer|not)\s+(?:needed|required|approved|authorized|permitted|allowed|applicable))|(?:no\s+(?:further\s+)?(?:action|work|follow-?up)\s+(?:needed|required))|(?:已)?(?:取消|撤销|撤回|中止|终止|放弃|暂缓|搁置)|(?:不要|不再|无需|不必|切勿|严禁|禁止)([\p{Script=Han}]{1,6})|キャンセル))[.!?。！？\s]*$/iu;
const GENERIC_TRAILER_PROHIBITION_VERBS = new Set([
  "complete",
  "execute",
  "perform",
  "run",
  "do",
  "proceed",
  "follow",
  "take",
]);
const GENERIC_TRAILER_PROHIBITION_CJK = new Set(["完成", "执行", "处理", "进行"]);
const ZH_SHORT_SUBJECTLESS_NEG_RE =
  /^(?:已|已经|将|会|决定|暂|先|都|均|均已)?(?:不再|不要|不会|不能|不可|不应|不得|不必|不用|暂不|先不|没有|没|未|不|取消|撤销|撤回|中止|终止|放弃|暂缓|搁置)[^，,；;。！？!?\n]{0,8}[。！？!?]?$/;
const ZH_HAS_AFFIRM_EXEC_VERB_RE =
  /(?:发送|发布|发放|发起|发|执行|进行|启用|开启|打开|保留|纳入|合进|设置|设定|批准|采用|实施|提交|创建|安排|推送|导出|更新|补齐|跑完|完成|取消|撤销|撤回|中止|终止|放弃|暂缓|搁置)/;
const SHARED_OBJ_COORD_LEFT_VERBS = new Set([
  "cancel",
  "cancelled",
  "canceled",
  "abort",
  "aborted",
  "halt",
  "halted",
  "skip",
  "skipped",
  "retract",
  "retracted",
  "scratch",
  "scratched",
  "perform",
  "execute",
  "run",
  "resume",
  "restart",
  "retry",
  "rerun",
  "re-run",
  "schedule",
  "trigger",
  "rotate",
  "rotating",
  "export",
  "exporting",
  "push",
  "publish",
  "drop",
  "dropping",
  "delete",
  "deleting",
  "remove",
  "removing",
  "keep",
  "retain",
  "preserve",
  "set",
  "enable",
  "disable",
  "approve",
  "reject",
  "adopt",
  "ship",
  "launch",
  "include",
  "including",
  "exclude",
  "excluding",
  "merge",
  "merging",
  "lock",
  "standardize",
  "revert",
  "reverting",
  "allow",
  "permit",
  "authorize",
  "wait",
  "delay",
  "postpone",
  "defer",
  "pause",
  "hesitate",
]);
const NP_GOVERNING_ACTION_VERBS = new Set([
  "perform",
  "performs",
  "performed",
  "performing",
  "execute",
  "executes",
  "executed",
  "executing",
  "run",
  "runs",
  "running",
  "resume",
  "resumes",
  "resumed",
  "restart",
  "retry",
  "rerun",
  "re-run",
  "schedule",
  "schedules",
  "scheduled",
  "trigger",
  "triggers",
  "triggered",
  "complete",
  "completes",
  "completed",
  "completing",
  "finish",
  "finishes",
  "finished",
  "start",
  "initiate",
  "continue",
  "do",
  "enable",
  "enables",
  "enabled",
  "enabling",
  "export",
  "exports",
  "exported",
  "exporting",
  "push",
  "publish",
  "publishes",
  "published",
  "publishing",
  "cut",
  "cuts",
  "cutting",
  "update",
  "updates",
  "updated",
  "updating",
  "add",
  "adds",
  "added",
  "adding",
  "finalize",
  "finalizes",
  "finalized",
  "finalizing",
  "fix",
  "fixes",
  "fixed",
  "fixing",
  "record",
  "records",
  "recorded",
  "recording",
  "draft",
  "drafts",
  "drafted",
  "drafting",
  "profile",
  "profiles",
  "profiled",
  "profiling",
  "share",
  "shares",
  "shared",
  "sharing",
  "write",
  "writes",
  "wrote",
  "written",
  "writing",
  "document",
  "documents",
  "documented",
  "documenting",
  "archive",
  "archives",
  "archived",
  "archiving",
  "submit",
  "deliver",
  "prepare",
  "review",
  "check",
  "test",
  "verify",
  "patch",
  "deploy",
  "upload",
  "handle",
  "take",
  "own",
  "ship",
  "ships",
  "shipped",
  "launch",
  "send",
  "approve",
  "approves",
  "approved",
  "adopt",
  "implement",
  "build",
  "create",
  "open",
  "keep",
  "keeps",
  "kept",
  "retain",
  "preserve",
  "set",
  "assign",
  "commit",
  "rotate",
  "rotates",
  "rotated",
  "rotating",
]);
const NP_GOVERNING_CANCEL_VERBS = new Set([
  "cancel",
  "cancels",
  "cancelled",
  "canceled",
  "cancelling",
  "canceling",
  "abort",
  "aborts",
  "aborted",
  "aborting",
  "halt",
  "halts",
  "halted",
  "halting",
  "skip",
  "skips",
  "skipped",
  "skipping",
  "retract",
  "retracts",
  "retracted",
  "retracting",
  "scratch",
  "scratches",
  "scratched",
  "scratching",
  "disable",
  "disables",
  "disabled",
  "disabling",
  "drop",
  "drops",
  "dropped",
  "dropping",
  "delete",
  "deletes",
  "deleted",
  "deleting",
  "remove",
  "removes",
  "removed",
  "removing",
  "avoid",
  "avoids",
  "avoided",
  "avoiding",
  "stop",
  "stops",
  "stopped",
  "stopping",
]);
const POLICY_ADJECTIVE_DISALLOWED = new Set(["indefinite", "unlimited", "automatic"]);
const DIRECT_ANAPHORA_RE =
  /\b(?:it|them)\b|\b(?:this|that)\s+one\b|(?:它|それ|これ)|\b(?:this|that)\b(?=\s*(?:$|[.,;!?]|immediately|now|today|soon|too|also|instead|anyway))/i;
const ACTION_ANAPHORA_RE =
  /\b(?:it|them)\b|\b(?:this|that)\s+(?:one|task|action|item|work|deliverable|step|change|update|fix|check|runbook|doc|document|entry)\b|\bthe\s+(?:task|action|item|work|deliverable)\b|(?:它|该任务|这项|该项|これ|それ)/i;
const PLEONASTIC_IT_EXTRAPOSITION_RE =
  /^\s*it\s+(?:is|was|will\s+be|would\s+be|may\s+be|might\s+be|should\s+be|can\s+be|remains|seems|appears)\s+(?:not\s+)?(?:[a-z]+\s+){1,4}to\s+/i;
const TRAILING_CONDITIONAL_TAIL_RE = new RegExp(`\\s+(?:${SHARED_TRAILING_SUBORDINATORS}|while|where)\\b.*$`, "i");
const ZH_NEG_HEAD =
  "(?:不再|不要|不会|不能|不可|不可以|不应|不应该|不得|不必|不用|不需|不需要|不打算|不准备|不计划|不考虑|不建议|不支持|不同意|不批准|不决定|暂不|先不|决不|绝不|永不|拒不|并不|并未|并没有|没有|没|未|未能|未曾|尚未|切勿|勿|禁止|严禁|不)";
const ZH_DOUBLE_NEG_RE = /(?:不能不|不会不|不得不|并非不|并不是不|不是不|无不|不敢不)\s*$/;
const ZH_PRE_VERB_NEG_RE = new RegExp(`${ZH_NEG_HEAD}\\s*(?:再|继续|去|予|予以)?\\s*(?:被|遭|受|获)?\\s*$`);
const ZH_BA_DISPOSAL_NEG_RE = new RegExp(
  `${ZH_NEG_HEAD}\\s*(?:再|继续)?\\s*(?:把|将|被|让|由|在|于|向|对|给|替|为|按|从)[^，,；;。！？!?\\n]{1,40}$`,
);
const ZH_EXEC_NOUN_NEG_RE = new RegExp(
  `${ZH_NEG_HEAD}\\s*(?:再|继续)?\\s*(?:被)?\\s*(?:(?:在|于|向|对|给|替|为|按|从)[^，,；;。！？!?\\n]{1,28})?(?:发送|发布|发放|发起|发|执行|进行|启用|开启|打开|保留|纳入|合进|设置|设定|批准|采用|实施|提交|创建|安排|推送|导出|更新|补齐|跑完|跑|完成|记录|编写|归档|修复)[^，,；;。！？!?\\n]{0,18}$`,
);
const ZH_POST_TOPIC_NEG_RE = new RegExp(
  `^[\\s\\u3000，,]*(?:已|已经|将|会|决定|暂|先|都|均|均已|全部)?${ZH_NEG_HEAD}\\s*(?:再|继续|予|予以)?\\s*(?:被|遭|受|获)?\\s*(?:发送|发布|发放|发起|发|执行|进行|启用|开启|打开|保留|纳入|合进|设置|设定|批准|采用|实施|提交|创建|安排|推送|导出|更新|补齐|跑完|跑|完成|写|做|改|查|测|修|建|录|旋转|轮换)`,
);
const ZH_CLAUSE_ACTION_NEG_RE = new RegExp(
  `(?:^|[\\s，、,；;。！？!?:：])(?:(?:但|但是|不过|却|然而|其实|实际上|还是|而且|并|并且)\\s*)?(?:(?:我们|我|团队|大家|[A-Za-z][A-Za-z0-9_-]*(?:\\s+[A-Za-z][A-Za-z0-9_-]*)?)\\s*)?(?:决定|确认|同意|已|已经)?${ZH_NEG_HEAD}\\s*(?:再|继续)?\\s*(?:把|将|被)?\\s*(?:(?:在|于|向|对|给|替|为|按|从)[^，、,；;。！？!?\\n]{1,28})?(?:发送|发布|发放|发起|发|执行|进行|启用|开启|打开|保留|纳入|合进|设置|设定|批准|采用|实施|提交|创建|安排|推送|导出|更新|补齐|跑完|跑|完成|记录|编写|写|做|改|查|测|修|建|录|归档|修复|共享|共有)`,
);
const JA_POST_VERB_NEG_RE =
  /^[\s\u3000]*(?:(?:は|も|とは|と|には|に)?(?:し(?:ない|ません|なかった|ませんでした|ないで|ていない|ていません|ていなかった|てない|たくない|たくありません|てはならない|てはいけない|てはなりません|てはいけません|てはだめ|てはダメ|ちゃいけない|ちゃだめ)|せず|でき(?:ない|ません|なかった|ませんでした)|され(?:ない|ません|なかった|ませんでした|ないで)|するな)|(?:するべき|すべき|べき|済み)?(?:では|で|じゃ)(?:ない|なく|ありません|なかった))/;
const JA_CLAUSE_END_NEG_RE =
  /(?:し(?:ない|ません|なかった|ませんでした|ないで|ていない|ていません|てない|てはならない|てはいけない|てはなりません|てはいけません)|せず|でき(?:ない|ません|なかった)|され(?:ない|ません|なかった)|するな|(?:すべき|べき|では|じゃ)ない)(?:ください|下さい|こと(?:にした|にしました|にする|にします|になった|になりました)?|方針(?:です|だ)?|予定(?:です|だ)?|つもり(?:です|だ)?|ように|と(?:決めた|決めました|決定した|決定しました|合意した|合意しました))?[\s\u3000。！？!?]*$/;
const JA_DOUBLE_NEG_SUFFIX_RE =
  /^[\s\u3000]*(?:は|も)?し(?:ない|ません)(?:わけ|こと)(?:では|で|じゃ|は)(?:ない|ありません)/;
const SERIAL_VERB_LIST_NEG_RE =
  /\b(?:not|never|don't|dont|doesn't|doesnt|didn't|didnt|won't|wont|wouldn't|wouldnt|shan't|shant|shouldn't|shouldnt|mustn't|mustnt|cannot|can't|cant|couldn't|couldnt|mayn't|mightn't|needn't|oughtn't|to|will|would|shall|should|must|can|could|may|might)\s+(?:(?:[a-z]+ly|ever|also|still|just|simply|even|otherwise)\s+)*[a-z]+(?:(?:,\s*(?:(?:[a-z]+ly|ever|also|still|just|simply|even|otherwise)\s+)*[a-z]+)+(?:\s*,?\s*(?:or|and))?|,\s*(?:or|and)?)(?:\s+(?:[a-z]+ly|then|ever|also|still|just|simply|even|later|otherwise))*\s*$/i;
const SERIAL_PARTICIPLE_LIST_RE =
  /\b(?:the|a|an|this|that|these|those|my|our|your|their)\s+(?:(?:[a-z]+ly|now|once)\s+)?[a-z]+ed(?:,\s*(?:(?:[a-z]+ly|now|once)\s+)?[a-z]+ed)+(?:\s*,?\s*(?:and|or))?(?:\s+[a-z0-9_-]+){0,5}\s*$/i;

const DURATION_UNIT_AFTER_NUM_RE =
  /^[\s\u3000\p{Dash}]*(?:(?:calendar|business|working|full|consecutive|rolling|total|fiscal|standard|whole)[\s\u3000\p{Dash}]+){0,2}(?:(years?|yrs?|y|年)|(months?|mos?|个月|ヶ月|か月|カ月)|(weeks?|wks?|w|周|週)|(days?|d|天|日間|日)(?!\s*[\/／])|(hours?|hrs?|hr|h|小时|時間)|(minutes?|mins?|min|m|分钟|分)|(seconds?|secs?|sec|s|秒)|(milliseconds?|ms))\b/iu;
const DURATION_UNIT_CJK_AFTER_NUM_RE =
  /^[\s\u3000]*(?:(年)|(个月|ヶ月|か月|カ月)|(周|週)|(天|日間|日)|(小时|時間)|(分钟|分)|(秒))/u;
const RATE_PERIOD_AFTER_NUM_RE =
  /^[\s\u3000'"`\u2018\u2019\u201C\u201D]*(?:(?:[a-z0-9_-]+[\s\u3000]+){0,2}(?:requests?|reqs?|queries|calls|events|ops|件|回|次|条|リクエスト)[\s\u3000'"`\u2018\u2019\u201C\u201D]*)?(?:(?:(?:per|every|an?|[\/／])[\s\u3000]*(?:(\d+(?:\.\d+)?|two|three|four|five|six|seven|eight|nine|ten|fifteen|thirty|sixty)[\s\u3000\p{Dash}]*)?(?:(seconds?|secs?|sec|s(?![a-z])|秒)|(minutes?|mins?|min|m(?![a-z])|分钟|分)|(hours?|hrs?|hr|h(?![a-z])|小时|時間|時)|(days?|d(?![a-z])|天|日)|(weeks?|wks?|wk|w(?![a-z])|周|週)|(months?|mos?|mo(?![a-z])|个月|ヶ月|か月)|(years?|yrs?|yr|y(?![a-z])|年)))|(rps|qps)\b|(rpm)\b|(rph)\b)/iu;
const RATE_PERIOD_BEFORE_NUM_RE =
  /(?:(?:(\d+(?:\.\d+)?)[\s\u3000]*)?(?:(秒)|(分間?)|(時間|時|小时)|(日|天)|(週|周)|(ヶ月|か月|个月)|(年))(?:ごと(?:に)?|毎(?:に)?|あたり(?:に)?|当たり(?:に)?|につき)|(?:(毎秒|每秒)|(毎分|每分钟|每分)|(毎時|毎時間|每小时)|(毎日|每天)|(毎週|每周)|(毎月|每月)|(毎年|每年)))[\s\u3000]*$/u;
const RATE_PERIOD_CJK_PREFIX_MULT_RE =
  /(?:每|毎)[\s\u3000]*(\d+(?:\.\d+)?)[\s\u3000]*(?:(秒)|(分钟|分間?|分)|(小时|時間|時)|(天|日)|(周|週)|(个月|ヶ月|か月)|(年))[\s\u3000]*$/u;
const ENGLISH_NEG_CUE_PREFIX =
  "\\b(?:do\\s+not|don't|dont|does\\s+not|doesn't|doesnt|did\\s+not|didn't|didnt|will\\s+not|won't|wont|would\\s+not|wouldn't|wouldnt|shall\\s+not|shan't|shant|should\\s+not|shouldn't|shouldnt|must\\s+not|mustn't|mustnt|cannot|can\\s+not|can't|cant|could\\s+not|couldn't|couldnt|may\\s+not|might\\s+not|need\\s+not|needn't|ought\\s+not|oughtn't|is\\s+not|isn't|isnt|are\\s+not|aren't|arent|was\\s+not|wasn't|wasnt|were\\s+not|weren't|werent|am\\s+not|has\\s+not|hasn't|hasnt|have\\s+not|haven't|havent|had\\s+not|hadn't|hadnt|no\\s+longer|never|no\\s+need\\s+to|refuse\\s+to|decline\\s+to|decided\\s+not\\s+to|agreed\\s+not\\s+to|(?:nobody|no\\s+(?:one|[a-z0-9_-]+(?:\\s+[a-z0-9_-]+)?))\\s+(?:will|would|shall|should|must|can|could|may|might))\\b";
const ENGLISH_CLAUSE_NEG_SHORT_RE =
  /\b(?:not\s+to\s+be\s+([a-z][a-z0-9_-]*)|not\s+(needed|required|approved|authorized|permitted|allowed|applicable|executed|performed|completed|done)|no\s+(?:further\s+)?(?:action|work|follow-?up)\s+(needed|required))\b/gi;
const ENGLISH_ACTION_NEG_CUE_RE = new RegExp(
  `${ENGLISH_NEG_CUE_PREFIX}\\s+(?:(?:be|been|being|to|ever|even|just|simply|still|now|again|actually|first|really|already|always|also|yet|longer|anymore|further|going|supposed|able|[a-z]+ly)\\s+)*(?:(?:allowed|permitted|authorized|required|expected|forced)\\s+to\\s+)?([a-z][a-z0-9_-]*)`,
  "gi",
);
const WITHOUT_GERUND_PHRASE_RE = /\bwithout\s+(?:(?:ever|also|even|actually|first|[a-z]+ly)\s+)*([a-z]+ing)\b([^.,;!?]*)/gi;
const SLOT_META_PAREN_RE =
  /\b(?:owner|assignee|unassigned|due|deadline|date|tbd|unstated|unspecified|no\s+owner|no\s+due|no\s+deadline|not\s+yet\s+committed)\b|(?:负责人|截止|未定|待定|未指定)/i;
const SLOT_ONLY_NEG_VERB_SET = new Set([
  "committed",
  "commit",
  "assigned",
  "assign",
  "set",
  "picked",
  "pick",
  "chosen",
  "choose",
  "confirmed",
  "confirm",
  "specified",
  "specify",
  "stated",
  "state",
  "provided",
  "provide",
  "given",
  "known",
  "determined",
  "decided",
]);
const PAREN_PROHIBITION_RE = new RegExp(
  `${ENGLISH_NEG_CUE_PREFIX}|\\b(?:not\\s+to\\s+be|not\\s+(?:needed|required|approved|authorized|permitted|allowed|applicable|executed|performed|completed|done)|no\\s+(?:further\\s+)?(?:action|work|follow-?up)\\s+(?:needed|required)|dropped|postponed|deferred|abandoned|discarded|shelved|voided|withdrawn|obsolete)\\b|(?:取消|撤销|撤回|中止|终止|放弃|暂缓|不要|不再|しない|しません)`,
  "i",
);
const PAREN_STATUS_CANCEL_TERMS = [
  "dropped",
  "postponed",
  "deferred",
  "abandoned",
  "discarded",
  "shelved",
  "voided",
  "withdrawn",
  "obsolete",
];
const IRREGULAR_PASSIVE_PARTICIPLES = new Set([
  "given",
  "sent",
  "shown",
  "told",
  "left",
  "paid",
  "brought",
  "fed",
  "taught",
  "lent",
  "made",
  "built",
  "bought",
  "found",
  "read",
  "set",
  "written",
  "chosen",
  "taken",
  "kept",
  "held",
  "sold",
  "heard",
  "seen",
  "done",
  "put",
  "cut",
  "hit",
  "got",
  "gotten",
  "run",
]);
const AFFIRMATIVE_EXEC_LEAD_WORDS = new Set([
  "perform",
  "execute",
  "run",
  "resume",
  "restart",
  "retry",
  "rerun",
  "re-run",
  "schedule",
  "trigger",
  "complete",
  "finish",
  "start",
  "initiate",
  "continue",
  "keep",
  "do",
  "with",
  "on",
  "for",
  "of",
]);
const NOMINAL_CANCEL_TERMS = [
  "cancel",
  "cancelled",
  "canceled",
  "abort",
  "aborted",
  "halt",
  "halted",
  "skip",
  "skipped",
  "retract",
  "retracted",
  "scratch",
  "scratched",
  "取消",
  "撤销",
  "撤回",
  "中止",
  "终止",
  "放弃",
  "暂缓",
  "搁置",
  "取り消",
  "見送",
  "却下",
  "キャンセル",
];
const NOMINAL_CANCEL_PARTICIPLES = new Set([
  "cancelled",
  "canceled",
  "aborted",
  "halted",
  "skipped",
  "retracted",
  "scratched",
]);
const ATTRIBUTIVE_CANCEL_ADVERBS = new Set([
  "previously",
  "formerly",
  "earlier",
  "originally",
  "once",
  "recently",
  "newly",
  "supposedly",
  "allegedly",
]);
const COPULA_WORDS = new Set(["is", "are", "was", "were", "be", "been", "being", "remains", "remained", "stays", "stayed"]);
const SUBJ_PP_BOUNDARY_PREPS = new Set([
  "on",
  "from",
  "in",
  "at",
  "with",
  "of",
  "for",
  "by",
  "without",
  "under",
  "to",
  "within",
  "across",
  "during",
  "about",
  "regarding",
]);
const ERGATIVE_SUB_VERBS = new Set([
  "fail",
  "fails",
  "failed",
  "pass",
  "passes",
  "passed",
  "crash",
  "crashes",
  "crashed",
  "stop",
  "stops",
  "stopped",
  "start",
  "starts",
  "started",
  "break",
  "breaks",
  "broke",
  "hang",
  "hangs",
  "hung",
  "stall",
  "stalls",
  "stalled",
  "expire",
  "expires",
  "expired",
  "succeed",
  "succeeds",
  "succeeded",
  "ask",
  "asks",
  "asked",
  "apply",
  "applies",
  "applied",
  "continue",
  "continues",
  "continued",
  "occur",
  "occurs",
  "occurred",
  "happen",
  "happens",
  "happened",
  "run",
  "runs",
  "ran",
  "change",
  "changes",
  "changed",
  "end",
  "ends",
  "ended",
  "finish",
  "finishes",
  "finished",
]);
const ADJECTIVE_MODIFIER_SUFFIX_RE = /(?:ary|ory|al|ic|ive|ous|able|ible|ful|less|ed|ing|ent|ant|ish)$/i;
const INTRANSITIVE_SUB_VERBS = new Set([
  "agree",
  "agrees",
  "agreed",
  "object",
  "objects",
  "objected",
  "wait",
  "waits",
  "waited",
  "opt",
  "opts",
  "opted",
  "vote",
  "votes",
  "voted",
  "reply",
  "replies",
  "replied",
  "respond",
  "responds",
  "responded",
  "consent",
  "consents",
  "consented",
  "comply",
  "complies",
  "complied",
  "proceed",
  "proceeds",
  "proceeded",
  "hesitate",
  "hesitates",
  "hesitated",
  "concur",
  "concurs",
  "concurred",
  "dissent",
  "dissents",
  "dissented",
  "arrive",
  "arrives",
  "arrived",
  "stay",
  "stays",
  "stayed",
  "remain",
  "remains",
  "remained",
  "intervene",
  "intervenes",
  "intervened",
  "participate",
  "participates",
  "participated",
]);
const SUBJECT_MODIFIER_WORDS = new Set([
  "staff",
  "systems",
  "operations",
  "ops",
  "business",
  "security",
  "support",
  "engineering",
  "admin",
  "administrative",
  "external",
  "internal",
  "senior",
  "junior",
  "lead",
  "principal",
  "oncall",
  "on-call",
  "guest",
  "unverified",
  "unauthorized",
  "untrained",
  "temporary",
  "contract",
  "third-party",
  "team",
  "platform",
  "product",
  "release",
  "billing",
  "finance",
  "legal",
  "compliance",
  "customer",
  "client",
  "service",
  "automated",
  "manual",
  "other",
  "single",
  "individual",
  "new",
  "existing",
  "current",
  "active",
  "inactive",
  "registered",
  "approved",
  "verified",
  "qualified",
  "eligible",
  "designated",
  "assigned",
  "primary",
  "secondary",
  "backup",
  "regional",
  "local",
  "remote",
  "mobile",
  "web",
  "api",
  "database",
  "data",
  "human",
  "backend",
  "frontend",
  "devops",
  "sre",
  "qa",
  "it",
  "hr",
  "accounts",
  "sales",
  "communications",
]);
const SUBORDINATE_OBJECT_NOUNS = new Set([
  "objection",
  "objections",
  "instruction",
  "instructions",
  "guidance",
  "order",
  "orders",
  "detail",
  "details",
  "update",
  "updates",
  "data",
  "output",
  "consent",
  "approval",
  "permission",
  "confirmation",
  "feedback",
  "evidence",
  "proof",
  "reason",
  "notice",
  "input",
  "action",
  "change",
  "error",
  "errors",
  "issue",
  "issues",
  "question",
  "questions",
  "concern",
  "concerns",
  "complaint",
  "request",
  "blocker",
  "warning",
  "warnings",
  "alert",
  "alerts",
  "response",
  "reply",
  "comment",
  "incident",
  "accident",
  "event",
  "content",
  "exception",
  "exceptions",
  "override",
  "form",
  "forms",
  "ticket",
  "tickets",
  "record",
  "report",
  "reports",
  "log",
  "logs",
  "signal",
  "signals",
]);
const ROLE_HEAD_NOUNS = new Set([
  "member",
  "members",
  "operator",
  "operators",
  "user",
  "users",
  "administrator",
  "administrators",
  "admin",
  "admins",
  "manager",
  "managers",
  "engineer",
  "engineers",
  "maintainer",
  "maintainers",
  "reviewer",
  "reviewers",
  "owner",
  "owners",
  "lead",
  "leads",
  "architect",
  "architects",
  "analyst",
  "analysts",
  "specialist",
  "specialists",
  "coordinator",
  "coordinators",
  "tester",
  "testers",
  "auditor",
  "auditors",
  "contributor",
  "contributors",
  "responder",
  "responders",
  "contractor",
  "contractors",
  "person",
  "people",
  "staff",
  "lead",
  "leads",
  "owner",
  "owners",
  "developer",
  "developers",
  "reviewer",
  "reviewers",
  "employee",
  "employees",
  "analyst",
  "analysts",
  "account",
  "accounts",
  "agent",
  "agents",
  "client",
  "clients",
  "representative",
  "representatives",
  "contractor",
  "contractors",
  "specialist",
  "specialists",
  "architect",
  "architects",
  "director",
  "directors",
  "officer",
  "officers",
  "coordinator",
  "coordinators",
  "supervisor",
  "supervisors",
  "technician",
  "technicians",
  "worker",
  "workers",
  "team",
  "teams",
]);
const EXPLICIT_NEGATED_PHRASE_RE = /^(?:no|not|do\s+not|don't|never|without|disable|disabled)\b/i;
const TEMPORAL_NO_PHRASE_RE = /\bno\s+(?:later|earlier|more|less|sooner|fewer)\s+than\b/gi;
const CONCESSIVE_NO_MATTER_RE = /\bno\s+matter\b/gi;
const WITHOUT_DELAY_MOD_WORD =
  "(?!(?:and|but|instead|while|however|nor|unless|whereas|although|though|no|not|never|neither|without|on|in|of|at|for|from)\\b)[^\\s]+";
const WITHOUT_DELAY_PHRASE_RE = new RegExp(
  `\\b(?:without|with\\s+no)(?:\\s+${WITHOUT_DELAY_MOD_WORD}){0,4}\\s+(?:delay|delays|hesitation|waiting|pause|ado)\\b(?!\\s+(?:list|lists|queue|queues|room|rooms|period|periods|state)\\b)`,
  "giu",
);

function safeFormatVal(value) {
  if (typeof value === "string") return JSON.stringify(value);
  if (value === null || value === undefined || typeof value === "boolean" || typeof value === "number") {
    return String(value);
  }
  if (Array.isArray(value)) return "[Array]";
  return `[${typeof value}]`;
}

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

function isPlainObject(value) {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/**
 * Inspect ALL own property descriptors (including non-enumerable & symbol keys) so getters/accessors
 * cannot execute silently on JavaScript API inputs.
 */
function assertCleanPlainObject(value, label) {
  if (!isPlainObject(value)) {
    throw new Error(`${label} must be a plain JSON object`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      throw new Error(`${label} contains non-string own symbol property`);
    }
    if (FORBIDDEN_KEYS.has(key)) {
      throw new Error(`${label} contains forbidden property key "${key}"`);
    }
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || typeof desc.get === "function" || typeof desc.set === "function") {
      throw new Error(`${label}.${key} must be a plain data property`);
    }
    if (!desc.enumerable) {
      throw new Error(`${label}.${key} must be an enumerable plain data property`);
    }
  }
}

/**
 * Inspect ALL own property descriptors on an array (including index accessors and stray properties)
 * before reading any elements.
 */
function assertCleanPlainArray(value, label) {
  if (!Array.isArray(value) || Object.getPrototypeOf(value) !== Array.prototype) {
    throw new Error(`${label} must be a plain array`);
  }
  for (const key of Reflect.ownKeys(value)) {
    if (typeof key !== "string") {
      throw new Error(`${label} contains non-string own symbol property`);
    }
    if (key === "length") continue;
    const desc = Object.getOwnPropertyDescriptor(value, key);
    if (!desc || typeof desc.get === "function" || typeof desc.set === "function") {
      throw new Error(`${label}[${key}] must be a plain data element`);
    }
    if (!/^(?:0|[1-9]\d*)$/.test(key) || Number(key) >= value.length) {
      throw new Error(`${label} contains unexpected own property "${key}"`);
    }
  }
  for (let i = 0; i < value.length; i += 1) {
    if (!Object.prototype.hasOwnProperty.call(value, i)) {
      throw new Error(`${label} must not be a sparse array (missing index ${i})`);
    }
  }
}

/**
 * Exact Gregorian calendar date validation across years 0000-9999 (avoids Date.UTC 0..99 -> 1900..1999 quirk).
 */
export function isStrictIsoCalendarDate(value) {
  if (typeof value !== "string" || !ISO_DATE_RE.test(value)) return false;
  const year = Number(value.slice(0, 4));
  const month = Number(value.slice(5, 7));
  const day = Number(value.slice(8, 10));
  const dt = new Date(0);
  dt.setUTCFullYear(year, month - 1, day);
  dt.setUTCHours(0, 0, 0, 0);
  return (
    dt.getUTCFullYear() === year &&
    dt.getUTCMonth() === month - 1 &&
    dt.getUTCDate() === day
  );
}

function rateOrNull(numerator, denominator) {
  return denominator === 0 ? null : roundRatePct(numerator, denominator);
}

function fmtRate(rate) {
  return rate === null ? "n/a" : `${rate.toFixed(1)}%`;
}

function collapseWhitespaceNorm(val) {
  return val.normalize("NFC").trim().replace(/\s+/g, " ").toLowerCase();
}

function validateUniqueStringList(arr, label, { minItems = 0, caseInsensitiveTrimUnique = false } = {}) {
  assertCleanPlainArray(arr, label);
  if (arr.length < minItems) {
    throw new Error(`${label} must have at least ${minItems} item(s)`);
  }
  const seen = new Set();
  for (let i = 0; i < arr.length; i += 1) {
    const val = arr[i];
    if (!isSingleLineNonEmpty(val)) {
      throw new Error(`${label}[${i}] must be a non-empty single-line string`);
    }
    const norm = caseInsensitiveTrimUnique ? collapseWhitespaceNorm(val) : val.normalize("NFC");
    if (seen.has(norm)) {
      throw new Error(`${label} contains duplicate entry "${val}"`);
    }
    seen.add(norm);
  }
}

function validateIsoCalendarDate(val, label) {
  if (!isStrictIsoCalendarDate(val)) {
    throw new Error(`${label} must be a valid YYYY-MM-DD calendar date, got ${safeFormatVal(val)}`);
  }
}

/**
 * Find all code-point start positions where `term` matches `text` under strict boundary rules.
 * - mode="lexical": case-insensitive NFC; enforces Latin/numeric/underscore boundaries (supporting
 *   accented letters like café/caféine and non-BMP math digits like 𝟙, allowing hyphenated compounds
 *   such as "30-day", "certificate-expiry", "keyboard-focus" and CJK adjacency), while enforcing numeric
 *   decimal/range boundaries on pure numeric terms (rejecting "30" inside "0.30", "30.5", or "30-60").
 * - mode="exact_token": case-sensitive NFC (or case-insensitive when caseSensitive=false for conflation);
 *   enforces identifier & RFC 5322 email local-part boundaries (blocking "2.4" inside "2.4.1", "rc-2"
 *   inside "rc-2-draft", and "compliance@cedar.invalid" inside "other!compliance@cedar.invalid" or
 *   "compliance@cedar.invalid.evil", while still allowing CJK adjacency like "更新ISO-27001审计日志").
 */
/**
 * When a domain-like exact token occurs inside an explicit URL authority (e.g. "https://..."), validate
 * the complete URL hostname using Node's built-in WHATWG URL parser so percent-encoded continuations
 * ("%2Eexample.org", "%E4%B8%AD%E5%9B%BD"), userinfo ("user@中国monitor.borealis.invalid"), Unicode
 * separators ("monitor.borealis.invalid。中国"), and direct CJK adjacency are all judged identically to
 * standard URL resolution. Returns `null` if the match is NOT inside an explicit URL authority, `true`
 * if the parsed URL hostname matches `needleStr`, or `false` if it resolves to a distinct/invalid host.
 */
function checkExplicitUrlAuthority(hayCps, pos, rightIdx, needleStr) {
  const hLen = hayCps.length;
  // Do NOT treat ",", ";", "'", "(", ")", "[", or "]" as unconditional URL delimiters because ",", ";", "'", "(",
  // and ")" are valid inside RFC 3986 userinfo and "[" / "]" are required for IPv6 host literals ("https://[::1]/...")
  // and nested query keys ("https://example.org/?a[x][b]=..."). Only break on true Markdown inline-link seams "]("
  // where the matching "[" starts at index 0 or after whitespace/prose (never inside a URL query/path).
  const isUrlDelim = (ch) => /[\s"`<>{}]/.test(ch);
  const isMarkdownLinkSeam = (closeBracketIdx) => {
    let depth = 0;
    for (let k = closeBracketIdx; k >= 0; k -= 1) {
      if (isUrlDelim(hayCps[k])) return false;
      if (hayCps[k] === "]") depth += 1;
      else if (hayCps[k] === "[") {
        depth -= 1;
        if (depth === 0) {
          return k === 0 || isUrlDelim(hayCps[k - 1]);
        }
      }
    }
    return false;
  };
  let tokStart = pos;
  while (tokStart > 0 && !isUrlDelim(hayCps[tokStart - 1])) {
    if (hayCps[tokStart - 1] === "(" && tokStart >= 2 && hayCps[tokStart - 2] === "]" && isMarkdownLinkSeam(tokStart - 2)) {
      break;
    }
    tokStart -= 1;
  }
  let tokEnd = rightIdx;
  while (tokEnd < hLen && !isUrlDelim(hayCps[tokEnd])) {
    if (hayCps[tokEnd] === "]" && tokEnd + 1 < hLen && hayCps[tokEnd + 1] === "(" && isMarkdownLinkSeam(tokEnd)) {
      break;
    }
    tokEnd += 1;
  }
  const span = hayCps.slice(tokStart, tokEnd).join("");
  // Use UTF-16 code-unit offset matching JS String indexing on `span` (so non-BMP emoji like 🔗 before a URL never skews relPos).
  const relPos = hayCps.slice(tokStart, pos).join("").length;
  // Select the LEFTMOST valid RFC 3986 "<scheme>://" at or before relPos so embedded URLs inside query/fragment/path
  // (e.g. "https://example.org/?target=https://monitor.borealis.invalid/", "https://example.org/#https://monitor.borealis.invalid")
  // are validated against the enclosing authority rather than the embedded inner URL.
  let schemeStart = -1;
  let schemeSepIdx = -1;
  let searchFrom = 0;
  while (searchFrom <= relPos) {
    const idx = span.indexOf("://", searchFrom);
    if (idx < 0 || idx > relPos) break;
    let s = idx;
    while (s > 0 && /[A-Za-z0-9+.-]/.test(span[s - 1])) s -= 1;
    if (s < idx && /[A-Za-z]/.test(span[s])) {
      schemeStart = s;
      schemeSepIdx = idx;
      break;
    }
    searchFrom = idx + 3;
  }
  if (schemeSepIdx <= 0) return null;
  const authStart = schemeSepIdx + 3;
  if (authStart > relPos) return null;
  // If the match lies inside another host's URL path ("/" or "\\" for special schemes), query ("?"), or fragment ("#")
  // (e.g. "https://[::1]/monitor.borealis.invalid", "https://example.org/?target=https://monitor.borealis.invalid/"),
  // reject it explicitly rather than falling through to bare-token matching.
  const schemeName = span.slice(schemeStart, schemeSepIdx).toLowerCase();
  const isSpecialScheme =
    schemeName === "http" ||
    schemeName === "https" ||
    schemeName === "ws" ||
    schemeName === "wss" ||
    schemeName === "ftp" ||
    schemeName === "file";
  const between = span.slice(authStart, relPos);
  if (/[/?#]/.test(between) || (isSpecialScheme && between.includes("\\"))) return false;
  // Find end of the authority component
  let authEnd = span.length;
  for (let i = authStart; i < span.length; i += 1) {
    if (span[i] === "/" || span[i] === "?" || span[i] === "#" || (isSpecialScheme && span[i] === "\\")) {
      authEnd = i;
      break;
    }
  }
  let urlSlice = span.slice(schemeStart, authEnd);
  // Strip outer prose punctuation/wrappers ONLY at the very end when no path/slash follows:
  // - trailing sentence punctuation (".", ",", ";", "。")
  // - unmatched closing ")" or "]" from prose wrappers while preserving balanced userinfo parens and IPv6 "[::1]"
  // - outer closing "'" when not inside userinfo
  if (authEnd === span.length) {
    if (/[.,;\u3002]$/.test(urlSlice)) {
      urlSlice = urlSlice.slice(0, -1);
    }
    while (urlSlice.endsWith(")") || urlSlice.endsWith("]")) {
      const closeCh = urlSlice[urlSlice.length - 1];
      const openCh = closeCh === ")" ? "(" : "[";
      let openCount = 0;
      let closeCount = 0;
      for (const ch of urlSlice) {
        if (ch === openCh) openCount += 1;
        else if (ch === closeCh) closeCount += 1;
      }
      if (closeCount > openCount) {
        urlSlice = urlSlice.slice(0, -1);
      } else {
        break;
      }
    }
    if (urlSlice.endsWith("'") && ((schemeStart > 0 && span[schemeStart - 1] === "'") || !urlSlice.includes("@"))) {
      urlSlice = urlSlice.slice(0, -1);
    }
  }
  try {
    const parsedHost = new URL(urlSlice).hostname;
    const expectedHost = new URL(`http://${needleStr}`).hostname;
    return parsedHost === expectedHost;
  } catch {
    return false;
  }
}

function findTermMatchPositions(text, term, { mode = "lexical", caseSensitive } = {}) {
  if (typeof text !== "string" || typeof term !== "string" || term.length === 0) {
    return { hayCps: [], origCps: null, positions: [], needleLen: 0 };
  }
  const resolvedMode = mode;
  const isCaseSensitive = caseSensitive ?? (resolvedMode === "exact_token");
  const normText =
    resolvedMode === "lexical"
      ? text.normalize("NFC").replace(/[\u2018\u2019\u02BC]/g, "'").replace(/\s+/g, " ")
      : text.normalize("NFC");
  const normTerm =
    resolvedMode === "lexical"
      ? term.normalize("NFC").replace(/[\u2018\u2019\u02BC]/g, "'").replace(/\s+/g, " ")
      : term.normalize("NFC");
  const hayStr = isCaseSensitive ? normText : normText.toLowerCase();
  const needleStr = isCaseSensitive ? normTerm : normTerm.toLowerCase();

  const hayCps = Array.from(hayStr);
  const rawOrigCps = isCaseSensitive ? hayCps : Array.from(normText);
  const origCps = rawOrigCps.length === hayCps.length ? rawOrigCps : null;
  const needleCps = Array.from(needleStr);
  const nLen = needleCps.length;
  const hLen = hayCps.length;
  if (nLen === 0 || nLen > hLen) return { hayCps, origCps, positions: [], needleLen: nLen };

  const isEmailToken = resolvedMode === "exact_token" && needleStr.includes("@");
  const isDomainLikeToken =
    resolvedMode === "exact_token" && (needleStr.includes("@") || DOMAIN_TLD_RE.test(needleStr));
  const isPureNumeric = resolvedMode === "lexical" && PURE_NUMERIC_RE.test(needleStr);
  const firstCp = needleCps[0];
  const lastCp = needleCps[nLen - 1];
  const checkLeft = resolvedMode === "exact_token" ? (isEmailToken || IDENT_CHAR_RE.test(firstCp)) : LEXICAL_CHAR_RE.test(firstCp);
  const checkRight = resolvedMode === "exact_token" ? (isEmailToken || IDENT_CHAR_RE.test(lastCp)) : LEXICAL_CHAR_RE.test(lastCp);

  const positions = [];
  for (let pos = 0; pos <= hLen - nLen; pos += 1) {
    let allEq = true;
    for (let j = 0; j < nLen; j += 1) {
      if (hayCps[pos + j] !== needleCps[j]) {
        allEq = false;
        break;
      }
    }
    if (!allEq) continue;

    const rightIdx = pos + nLen;
    // Validate explicit URL authorities using Node's built-in WHATWG URL parser (zero dependencies)
    if (isDomainLikeToken && !isEmailToken) {
      const urlAuthorityMatch = checkExplicitUrlAuthority(hayCps, pos, rightIdx, needleStr);
      if (urlAuthorityMatch !== null) {
        if (urlAuthorityMatch) positions.push(pos);
        continue;
      }
    }
    const inUrlContext = false;
    let leftOk = true;
    if (checkLeft && pos > 0) {
      const prev = hayCps[pos - 1];
      if (resolvedMode === "lexical") {
        if (LEXICAL_CHAR_RE.test(prev)) {
          leftOk = false;
        } else if (isPureNumeric) {
          if (
            DECIMAL_SEP_RE.test(prev) ||
            RANGE_DASH_RE.test(prev) ||
            (GROUPING_SEP_RE.test(prev) && pos >= 2 && DIGIT_CHAR_RE.test(hayCps[pos - 2]))
          ) {
            leftOk = false;
          } else if (
            nLen === 3 &&
            /^\d{3}$/.test(needleStr) &&
            prev === " " &&
            pos >= 2 &&
            DIGIT_CHAR_RE.test(hayCps[pos - 2])
          ) {
            // Reject trailing 3-digit group in space-grouped thousands or grouped numeric ranges
            // (e.g. "1 120", "~1 120", "1 000-1 120", "1 000–1 120", "把限制设为1 120次"),
            // while allowing a genuine Latin-prefixed identifier immediately before a quantity
            // (e.g. "API-902 120").
            let dStart = pos - 2;
            while (dStart > 0 && DIGIT_CHAR_RE.test(hayCps[dStart - 1])) dStart -= 1;
            const prevGroupLen = pos - 1 - dStart;
            if (prevGroupLen >= 1 && prevGroupLen <= 3) {
              let k = dStart - 1;
              let hasIdentifierLetter = false;
              while (k >= 0) {
                const ch = hayCps[k];
                if (LATIN_LETTER_RE.test(ch)) {
                  hasIdentifierLetter = true;
                  break;
                }
                if (DIGIT_CHAR_RE.test(ch) || ch === "-" || ch === "_" || ch === ".") {
                  k -= 1;
                  continue;
                }
                break;
              }
              if (!hasIdentifierLetter) {
                leftOk = false;
              }
            }
          } else {
            // Reject whitespace-separated, quoted, or multi-char range prefixes like "10 - 30", "'10'-'30'", "10 -- 30", "10..30"
            let k = pos - 1;
            while (k >= 0 && /[\s'"`\u2018\u201C\u300C\u300E]/.test(hayCps[k])) k -= 1;
            let sepCount = 0;
            let dotCount = 0;
            while (k >= 0 && (RANGE_DASH_RE.test(hayCps[k]) || DECIMAL_SEP_RE.test(hayCps[k]))) {
              if (DECIMAL_SEP_RE.test(hayCps[k])) dotCount += 1;
              else sepCount += 1;
              k -= 1;
            }
            if (sepCount >= 1 || dotCount >= 2) {
              while (k >= 0 && /[\s'"`\u2019\u201D\u300D\u300F]/.test(hayCps[k])) k -= 1;
              if (k >= 0 && DIGIT_CHAR_RE.test(hayCps[k])) {
                leftOk = false;
              }
            }
          }
          if (leftOk) {
            const leftTail = hayCps.slice(Math.max(0, pos - 36), pos).join("");
            if (
              NUMERIC_MAGNITUDE_PREFIX_RE.test(leftTail) ||
              NUMERIC_LEFT_NEG_RE.test(leftTail) ||
              NUMERIC_BETWEEN_LEFT_SECOND_RE.test(leftTail)
            ) {
              leftOk = false;
            }
          }
        }
      } else if (isEmailToken) {
        if (EMAIL_LOCAL_NEIGHBOR_RE.test(prev)) {
          // Permit balanced single-quote or Markdown backtick formatting around a standalone email address
          const isBalancedQuote =
            (prev === "'" || prev === "`") &&
            (pos < 2 || !EMAIL_LOCAL_NEIGHBOR_RE.test(hayCps[pos - 2])) &&
            rightIdx < hLen &&
            hayCps[rightIdx] === prev;
          if (!isBalancedQuote) leftOk = false;
        }
      } else {
        const sepRe = isDomainLikeToken ? DOMAIN_SEP_RE : IDENT_SEP_RE;
        if (IDENT_CHAR_RE.test(prev) || (inUrlContext && DOMAIN_LABEL_CHAR_RE.test(prev))) {
          leftOk = false;
        } else if (sepRe.test(prev)) {
          let k = pos - 1;
          let sawIdeographicStop = false;
          while (k >= 0 && sepRe.test(hayCps[k])) {
            if (hayCps[k] === "\u3002") sawIdeographicStop = true;
            k -= 1;
          }
          if (k >= 0) {
            if (isDomainLikeToken && sawIdeographicStop) {
              if (inUrlContext) {
                if (DOMAIN_LABEL_CHAR_RE.test(hayCps[k])) {
                  leftOk = false;
                }
              } else {
                // Walk contiguous non-whitespace domain segments to the left across arbitrary-depth IDN chains
                // (e.g. "cn.公司。例子。monitor.borealis.invalid", "节点2.4。monitor.borealis.invalid",
                // "ＣＯＭ。monitor.borealis.invalid") using NFKC for compatibility-width ASCII labels, while
                // preserving recognizable CJK prose boundaries ("確認完了。monitor.borealis.invalid",
                // "版本为2.4。monitor.borealis.invalid").
                const leftSegs = [];
                let cur = k;
                let sepAfter = "\u3002";
                while (cur >= 0 && DOMAIN_LABEL_CHAR_RE.test(hayCps[cur])) {
                  let segStart = cur;
                  while (segStart >= 0 && (DOMAIN_LABEL_CHAR_RE.test(hayCps[segStart]) || hayCps[segStart] === "-")) {
                    segStart -= 1;
                  }
                  const nfkc = hayCps
                    .slice(segStart + 1, cur + 1)
                    .join("")
                    .normalize("NFKC");
                  leftSegs.push({ sepAfter, nfkc });
                  if (segStart >= 0 && DOMAIN_SEP_RE.test(hayCps[segStart])) {
                    let prevSep = hayCps[segStart];
                    let prevEnd = segStart;
                    while (prevEnd >= 0 && DOMAIN_SEP_RE.test(hayCps[prevEnd])) {
                      if (DOMAIN_EXPLICIT_DOT_RE.test(hayCps[prevEnd])) prevSep = hayCps[prevEnd];
                      prevEnd -= 1;
                    }
                    if (prevEnd >= 0 && DOMAIN_LABEL_CHAR_RE.test(hayCps[prevEnd])) {
                      sepAfter = prevSep;
                      cur = prevEnd;
                      continue;
                    }
                  }
                  break;
                }
                let sawDomainPrefix = false;
                for (let si = 0; si < leftSegs.length; si += 1) {
                  const seg = leftSegs[si];
                  const isProseDecimalDigits =
                    /^\d+$/.test(seg.nfkc) &&
                    si + 1 < leftSegs.length &&
                    DOMAIN_EXPLICIT_DOT_RE.test(leftSegs[si + 1].sepAfter) &&
                    (PROSE_DECIMAL_PREFIX_RE.test(leftSegs[si + 1].nfkc) ||
                      (/^\d+$/.test(leftSegs[si + 1].nfkc) &&
                        si + 2 < leftSegs.length &&
                        DOMAIN_EXPLICIT_DOT_RE.test(leftSegs[si + 2].sepAfter) &&
                        PROSE_DECIMAL_PREFIX_RE.test(leftSegs[si + 2].nfkc)));
                  if (isProseDecimalDigits) continue;
                  const isProseDecimalPrefix =
                    si > 0 &&
                    DOMAIN_EXPLICIT_DOT_RE.test(seg.sepAfter) &&
                    /^\d+$/.test(leftSegs[si - 1].nfkc) &&
                    PROSE_DECIMAL_PREFIX_RE.test(seg.nfkc);
                  if (isProseDecimalPrefix) continue;
                  if (si > 0 && DOMAIN_EXPLICIT_DOT_RE.test(seg.sepAfter)) {
                    sawDomainPrefix = true;
                    break;
                  }
                  if (ASCII_DNS_LABEL_RE.test(seg.nfkc)) {
                    sawDomainPrefix = true;
                    break;
                  }
                }
                if (sawDomainPrefix) {
                  leftOk = false;
                }
              }
            } else if (isDomainLikeToken ? DOMAIN_LABEL_CHAR_RE.test(hayCps[k]) : ALNUM_CHAR_RE.test(hayCps[k])) {
              leftOk = false;
            }
          }
        } else if (!isDomainLikeToken && FULLWIDTH_VERSION_DOT_RE.test(prev)) {
          let k = pos - 1;
          while (k >= 0 && (FULLWIDTH_VERSION_DOT_RE.test(hayCps[k]) || IDENT_SEP_RE.test(hayCps[k]))) k -= 1;
          if (k >= 0 && DIGIT_CHAR_RE.test(hayCps[k])) {
            leftOk = false;
          }
        }
      }
    }

    let rightOk = true;
    if (checkRight && rightIdx < hLen) {
      const next = hayCps[rightIdx];
      if (resolvedMode === "lexical") {
        if (LEXICAL_CHAR_RE.test(next)) {
          rightOk = false;
        } else if (isPureNumeric) {
          if (
            (DECIMAL_SEP_RE.test(next) || GROUPING_SEP_RE.test(next)) &&
            rightIdx + 1 < hLen &&
            DIGIT_CHAR_RE.test(hayCps[rightIdx + 1])
          ) {
            rightOk = false;
          } else if (
            next === " " &&
            rightIdx + 3 < hLen &&
            DIGIT_CHAR_RE.test(hayCps[rightIdx + 1]) &&
            DIGIT_CHAR_RE.test(hayCps[rightIdx + 2]) &&
            DIGIT_CHAR_RE.test(hayCps[rightIdx + 3]) &&
            (rightIdx + 4 === hLen || !DIGIT_CHAR_RE.test(hayCps[rightIdx + 4]))
          ) {
            // Reject whitespace-grouped thousands like "30 000", "30\u202F000", "30\u00A0000"
            rightOk = false;
          } else {
            // Reject single-, quoted-, or multi-char Unicode dash/dot numeric ranges (e.g. "30-60", "'30'-'60'",
            // "30--60", "30..60", "30‑60", "30–60", "30 - 60"), while allowing non-numeric compounds like "30-day".
            let k = rightIdx;
            while (k < hLen && /[\s'"`\u2019\u201D\u300D\u300F]/.test(hayCps[k])) k += 1;
            let sepCount = 0;
            let dotCount = 0;
            while (k < hLen && (RANGE_DASH_RE.test(hayCps[k]) || DECIMAL_SEP_RE.test(hayCps[k]))) {
              if (DECIMAL_SEP_RE.test(hayCps[k])) dotCount += 1;
              else sepCount += 1;
              k += 1;
            }
            if (sepCount >= 1 || dotCount >= 2) {
              while (k < hLen && /[\s'"`\u2018\u201C\u300C\u300E]/.test(hayCps[k])) k += 1;
              if (k < hLen && DIGIT_CHAR_RE.test(hayCps[k])) {
                rightOk = false;
              }
            }
          }
          if (rightOk) {
            const rightTail = hayCps
              .slice(rightIdx, Math.min(hLen, rightIdx + 80))
              .join("")
              .replace(/^['"`\u2019\u201D\u300D\u300F]+/, "");
            const leftBetweenTail = hayCps.slice(Math.max(0, pos - 16), pos).join("");
            if (
              NUMERIC_MAGNITUDE_SUFFIX_RE.test(rightTail) ||
              NUMERIC_JA_FROM_RANGE_RE.test(rightTail) ||
              NUMERIC_JA_NEG_REPLACE_RE.test(rightTail) ||
              NUMERIC_ZH_REPLACE_RE.test(rightTail) ||
              NUMERIC_EN_TO_RANGE_RE.test(rightTail) ||
              NUMERIC_ARROW_REPLACE_RE.test(rightTail) ||
              (NUMERIC_BETWEEN_LEFT_PREFIX_RE.test(leftBetweenTail) && NUMERIC_BETWEEN_RIGHT_AND_RE.test(rightTail))
            ) {
              rightOk = false;
            }
          }
        }
      } else {
        const sepRe = isDomainLikeToken ? DOMAIN_SEP_RE : IDENT_SEP_RE;
        if (
          IDENT_CHAR_RE.test(next) ||
          (isDomainLikeToken &&
            next === "%" &&
            rightIdx + 2 < hLen &&
            /^[0-9a-f]{2}$/i.test(`${hayCps[rightIdx + 1]}${hayCps[rightIdx + 2]}`))
        ) {
          rightOk = false;
        } else if (sepRe.test(next)) {
          let k = rightIdx;
          let sawIdeographicStop = false;
          while (k < hLen && sepRe.test(hayCps[k])) {
            if (hayCps[k] === "\u3002") sawIdeographicStop = true;
            k += 1;
          }
          if (k < hLen) {
            if (isDomainLikeToken && sawIdeographicStop) {
              if (inUrlContext) {
                if (DOMAIN_LABEL_CHAR_RE.test(hayCps[k])) {
                  rightOk = false;
                }
              } else {
                // Walk contiguous non-whitespace domain segments to the right across arbitrary-depth IDN chains
                // (no fixed depth cutoff: handles 1..N labels like "。例。...。cn", "。例子。公司.cn", "。ＣＯＭ",
                // "。节点2.4。中国") using NFKC for compatibility-width ASCII labels, while preserving genuine
                // multi-sentence CJK prose including Title-case openers ("。证书已自动轮换。Priya 负责设置提醒。")
                // and recognizable prose decimals/versions ("。证书已自动轮换。阈值为99.9%。", "。证书已自动轮换。版本为2.4。").
                const segments = [];
                let cur = k;
                let sepBefore = "\u3002";
                while (cur < hLen && DOMAIN_LABEL_CHAR_RE.test(hayCps[cur])) {
                  let segEnd = cur;
                  while (segEnd < hLen && (DOMAIN_LABEL_CHAR_RE.test(hayCps[segEnd]) || hayCps[segEnd] === "-")) {
                    segEnd += 1;
                  }
                  const nfkc = hayCps.slice(cur, segEnd).join("").normalize("NFKC");
                  segments.push({ sepBefore, nfkc, endIdx: segEnd });
                  if (segEnd < hLen && DOMAIN_SEP_RE.test(hayCps[segEnd])) {
                    let nextSep = hayCps[segEnd];
                    let nextStart = segEnd;
                    while (nextStart < hLen && DOMAIN_SEP_RE.test(hayCps[nextStart])) {
                      if (DOMAIN_EXPLICIT_DOT_RE.test(hayCps[nextStart])) nextSep = hayCps[nextStart];
                      nextStart += 1;
                    }
                    if (nextStart < hLen && DOMAIN_LABEL_CHAR_RE.test(hayCps[nextStart])) {
                      sepBefore = nextSep;
                      cur = nextStart;
                      continue;
                    }
                  }
                  break;
                }
                let sawDomainContinuation = false;
                for (let si = 0; si < segments.length; si += 1) {
                  const seg = segments[si];
                  const isProseDecimal =
                    si > 0 &&
                    DOMAIN_EXPLICIT_DOT_RE.test(seg.sepBefore) &&
                    /^\d+$/.test(seg.nfkc) &&
                    (PROSE_DECIMAL_PREFIX_RE.test(segments[si - 1].nfkc) ||
                      (si > 1 &&
                        DOMAIN_EXPLICIT_DOT_RE.test(segments[si - 1].sepBefore) &&
                        /^\d+$/.test(segments[si - 1].nfkc) &&
                        PROSE_DECIMAL_PREFIX_RE.test(segments[si - 2].nfkc)));
                  if (isProseDecimal) continue;
                  if (DOMAIN_EXPLICIT_DOT_RE.test(seg.sepBefore)) {
                    sawDomainContinuation = true;
                    break;
                  }
                  if (ASCII_DNS_LABEL_RE.test(seg.nfkc)) {
                    const isLastSeg = si === segments.length - 1;
                    let hasFollowingCjkProse = false;
                    if (
                      isLastSeg &&
                      TITLE_CASE_NAME_RE.test(seg.nfkc) &&
                      seg.endIdx + 1 < hLen &&
                      /\s/.test(hayCps[seg.endIdx])
                    ) {
                      for (let p = seg.endIdx + 1; p < Math.min(hLen, seg.endIdx + 16); p += 1) {
                        const ch = hayCps[p];
                        if (ch === "\u3002" || ch === "." || ch === "\n") break;
                        if (/\p{L}/u.test(ch) && ch.codePointAt(0) > 0x7f) {
                          hasFollowingCjkProse = true;
                          break;
                        }
                      }
                    }
                    if (!hasFollowingCjkProse) {
                      sawDomainContinuation = true;
                      break;
                    }
                  }
                }
                if (sawDomainContinuation) {
                  rightOk = false;
                }
              }
            } else if (isDomainLikeToken ? DOMAIN_LABEL_CHAR_RE.test(hayCps[k]) : ALNUM_CHAR_RE.test(hayCps[k])) {
              rightOk = false;
            }
          }
        } else if (!isDomainLikeToken && FULLWIDTH_VERSION_DOT_RE.test(next)) {
          // Protect numeric version continuations across fullwidth/compatibility stops (e.g. "2.4．1", "v2.4.1．2")
          // while preserving genuine CJK prose stops ("v2.4.1。Mei 负责", "v2.4.1．").
          let k = rightIdx;
          while (k < hLen && (FULLWIDTH_VERSION_DOT_RE.test(hayCps[k]) || IDENT_SEP_RE.test(hayCps[k]))) k += 1;
          if (k < hLen && DIGIT_CHAR_RE.test(hayCps[k])) {
            rightOk = false;
          }
        }
      }
    }

    if (leftOk && rightOk) positions.push(pos);
  }
  return { hayCps, origCps, positions, needleLen: nLen };
}

export function textContainsTerm(text, term, opts = {}) {
  const effectiveOpts = opts.caseSensitive === true && opts.mode === undefined ? { ...opts, mode: "exact_token" } : opts;
  return findTermMatchPositions(text, term, effectiveOpts).positions.length > 0;
}

/**
 * Determine whether a lexical predicate at `startIdx` has odd (negated) vs even (positive / double-negated)
 * negation polarity within its local clause window:
 * - Strips temporal/comparative idioms ("no later than", "no earlier than", "no more than", etc.) so they
 *   never suppress affirmative predicates.
 * - Treats coordinating "nor" as starting a fresh negative clause (so "neither drop nor delete" negates BOTH
 *   "drop" and "delete" instead of double-counting neither+nor as affirmative).
 * - Preserves double-negation polarity ("do not disable", "don't disable", "do not forget to approve").
 */
function isSpineAdverb(word) {
  return SPINE_ADVERBS.has(word) || (/^[a-z]{4,}ly$/.test(word) && word !== "only");
}

/**
 * Skip a trailing bounded prepositional adjunct (e.g. "under any conditions", "under any circumstances",
 * "by default", "in any case") ONLY when the token immediately preceding the preposition connects directly
 * to the verbal spine (negator, finite auxiliary, subject-control verb, negative implicative, or adverb).
 */
function skipTrailingAdjunctPP(tokens, idx, floor) {
  let j = idx;
  if (j < floor || tokens[j] === "to" || tokens[j] === "before") return j;
  for (let pass = 0; pass < 2 && j >= floor + 2; pass += 1) {
    if (tokens[j] === "to" || tokens[j] === "before") break;
    let skipped = false;
    for (let p = j - 1; p >= Math.max(floor + 1, j - 3); p -= 1) {
      const w = tokens[p];
      if (DIRECT_NEG_WORDS.has(w) || FINITE_AUX_WORDS.has(w) || w === "to") break;
      if (!ADJUNCT_PREPOSITIONS.has(w)) continue;
      const beforeP = tokens[p - 1];
      if (
        DIRECT_NEG_WORDS.has(beforeP) ||
        FINITE_AUX_WORDS.has(beforeP) ||
        SUBJECT_CONTROL_TO_VERBS.has(beforeP) ||
        NEGATIVE_IMPLICATIVE_VERBS.has(beforeP) ||
        isSpineAdverb(beforeP)
      ) {
        j = p - 1;
        skipped = true;
        break;
      }
    }
    if (!skipped) break;
  }
  return j;
}

/**
 * Consume the immediate auxiliary/negation/adverbial spine ending at `idx` (right-to-left).
 * Returns `{ nextIdx, negFlips, hitFiniteAux, hitNeg, stepped }` without ever crossing into a subject NP,
 * relative clause, or conditional clause that precedes the finite verb spine.
 */
function consumeImmediateSpine(tokens, idx, floor = 0) {
  let j = idx;
  let negFlips = 0;
  let hitFiniteAux = false;
  let hitNeg = false;
  while (j >= floor) {
    const w = tokens[j];
    if (DIRECT_NEG_WORDS.has(w)) {
      negFlips += 1;
      hitNeg = true;
      if (FINITE_AUX_WORDS.has(w)) hitFiniteAux = true;
      j -= 1;
      continue;
    }
    if (FINITE_AUX_WORDS.has(w)) {
      hitFiniteAux = true;
      j -= 1;
      continue;
    }
    if (NON_FINITE_AUX_WORDS.has(w)) {
      j -= 1;
      continue;
    }
    if (isSpineAdverb(w)) {
      j -= 1;
      continue;
    }
    if (!hitFiniteAux) {
      const afterPP = skipTrailingAdjunctPP(tokens, j, floor);
      if (afterPP < j) {
        j = afterPP;
        continue;
      }
    }
    break;
  }
  return { nextIdx: j, negFlips, hitFiniteAux, hitNeg, stepped: j < idx };
}

/**
 * Check whether a delaying verb at `delayIdx` is directly negated on its own governing spine
 * (e.g. "don't wait", "we are not waiting", "we will not be waiting", "we are not going to wait",
 * "we decided not to wait", "we agreed not to wait", "we will no longer wait",
 * "do not under any conditions wait", "no need to wait", "without waiting").
 */
function isDelayVerbNegated(tokens, delayIdx, floor = 0) {
  let j = delayIdx - 1;
  if (j < floor) return false;
  let negFlips = 0;
  // Handle infinitival negation directly before the delaying verb ("decided not to wait", "agreed not to wait")
  // as well as negated control verbs ("not going to wait", "do not plan/need/want/have to wait", "no need to wait").
  if (tokens[j] === "to" && j - 1 >= floor) {
    const beforeTo = tokens[j - 1];
    if (DIRECT_NEG_WORDS.has(beforeTo)) {
      const negSpine = consumeImmediateSpine(tokens, j - 1, floor);
      negFlips += negSpine.negFlips;
      j = negSpine.nextIdx;
      if (j >= floor && SUBJECT_CONTROL_TO_VERBS.has(tokens[j])) {
        j -= 1;
      } else {
        return (negFlips % 2) === 1;
      }
    } else if (SUBJECT_CONTROL_TO_VERBS.has(beforeTo)) {
      j -= 2;
    }
  }
  const spine = consumeImmediateSpine(tokens, j, floor);
  negFlips += spine.negFlips;
  return (negFlips % 2) === 1;
}

/**
 * Locate the start of the innermost governing finite clause in `tokens`:
 * 1. After any reporting complement ("let the team know that ...", "confirmed that ...").
 * 2. After an initial conditional/adverbial subordinate clause — handling BOTH auxiliary-bearing
 *    ("even if operators haven't asked | no authorized operator should drop",
 *     "even if users haven't asked | we will allow ...") and auxiliary-free subordinate clauses
 *    ("even if users opt in | we will not allow ...", "if operators ask | we will not agree ...",
 *     "even if operators never asked | we will allow ..."), while preserving complete modified matrix subjects.
 */
function isBarePluralMatrixSubject(word) {
  return (
    typeof word === "string" &&
    word.length >= 3 &&
    word.endsWith("s") &&
    !word.endsWith("ss") &&
    !word.endsWith("us") &&
    !FINITE_AUX_WORDS.has(word) &&
    !DIRECT_NEG_WORDS.has(word) &&
    !NP_INTERNAL_PREPOSITIONS.has(word)
  );
}

function findMatrixSubjectAfterNegativeObject(tokens, origTokens, noIdx, subVerbTok, sawInOutParticle, nextAuxIdx) {
  if (sawInOutParticle || noIdx + 2 >= tokens.length || tokens[noIdx] !== "no") return -1;
  if (subVerbTok && INTRANSITIVE_SUB_VERBS.has(subVerbTok)) return -1;
  const n1 = tokens[noIdx + 1];
  const n2 = tokens[noIdx + 2];
  if (PARTICIPIAL_OBJECT_CONTROL_VERBS.has(n1) || FINITE_AUX_WORDS.has(n1)) {
    return -1;
  }
  // If a preposition immediately follows "no <n1>" ("no engineers on duty should" vs "no instructions on
  // database rollback Lukas Weber will"), scan past 1..N PP object words (and nested PPs like "on rollback of
  // the index") and advance ONLY when a distinct matrix subject follows before nextAuxIdx.
  if (SUBJ_PP_BOUNDARY_PREPS.has(n2)) {
    if (
      nextAuxIdx < 0 ||
      ROLE_HEAD_NOUNS.has(n1) ||
      SUBJECT_MODIFIER_WORDS.has(n1) ||
      (subVerbTok && ERGATIVE_SUB_VERBS.has(subVerbTok))
    ) {
      return -1;
    }
    let minCand = noIdx + 3;
    if (minCand < nextAuxIdx && (DETERMINER_WORDS.has(tokens[minCand]) || POSITIVE_SUBJECT_DETERMINERS.has(tokens[minCand]))) {
      minCand += 1;
    }
    minCand += 1; // consume at least 1 PP object token
    for (let cand = minCand; cand < nextAuxIdx; cand += 1) {
      const w = tokens[cand];
      if (SUBJ_PP_BOUNDARY_PREPS.has(w) || SUBJ_PP_BOUNDARY_PREPS.has(tokens[cand - 1])) continue;
      if (
        POSITIVE_SUBJECT_DETERMINERS.has(w) ||
        w === "no" ||
        NEGATIVE_SUBJECT_PRONOUNS.has(w) ||
        PERSONAL_SUBJECT_PRONOUNS.has(w)
      ) {
        return cand;
      }
      const isCapName =
        Boolean(origTokens && origTokens[cand] && /^\p{Lu}/u.test(origTokens[cand])) &&
        !ROLE_HEAD_NOUNS.has(w) &&
        !SUBJECT_MODIFIER_WORDS.has(w);
      if (isCapName) {
        let subjHeadEnd = nextAuxIdx;
        for (let m = cand; m < nextAuxIdx; m += 1) {
          if (SUBJ_PP_BOUNDARY_PREPS.has(tokens[m])) {
            subjHeadEnd = m;
            break;
          }
        }
        let allNameOrReflexive = true;
        for (let m = cand; m < subjHeadEnd; m += 1) {
          const isCap = Boolean(origTokens && origTokens[m] && /^\p{Lu}/u.test(origTokens[m]));
          if (
            !isCap &&
            tokens[m] !== "himself" &&
            tokens[m] !== "herself" &&
            tokens[m] !== "themselves" &&
            tokens[m] !== "alone" &&
            tokens[m] !== "only" &&
            tokens[m] !== "too" &&
            !isSpineAdverb(tokens[m])
          ) {
            allNameOrReflexive = false;
            break;
          }
        }
        if (allNameOrReflexive) {
          return cand;
        }
      }
      if (ROLE_HEAD_NOUNS.has(w) || (SUBORDINATE_OBJECT_NOUNS.has(n1) && isBarePluralMatrixSubject(w))) {
        let subjHeadEnd = nextAuxIdx;
        for (let m = cand + 1; m < nextAuxIdx; m += 1) {
          if (SUBJ_PP_BOUNDARY_PREPS.has(tokens[m])) {
            subjHeadEnd = m;
            break;
          }
        }
        let allFocusAfter = true;
        for (let m = cand + 1; m < subjHeadEnd; m += 1) {
          const mt = tokens[m];
          if (
            mt !== "alone" &&
            mt !== "only" &&
            mt !== "too" &&
            mt !== "himself" &&
            mt !== "herself" &&
            mt !== "themselves" &&
            !isSpineAdverb(mt)
          ) {
            allFocusAfter = false;
            break;
          }
        }
        if (allFocusAfter) {
          return cand;
        }
      }
      if (
        SUBJECT_MODIFIER_WORDS.has(w) &&
        cand + 1 < nextAuxIdx &&
        ROLE_HEAD_NOUNS.has(tokens[cand + 1]) &&
        (cand + 1 === nextAuxIdx - 1 || SUBJ_PP_BOUNDARY_PREPS.has(tokens[cand + 2]))
      ) {
        return cand;
      }
    }
    return -1;
  }
  const n1IsPluralObj = isBarePluralMatrixSubject(n1) && !SUBJECT_MODIFIER_WORDS.has(n1);
  // 1. Plural non-modifier subordinate object ("no errors", "no objections", "no questions", "no forms",
  //    "no instructions", "no exceptions") cannot modify a following noun; advance whenever a separate matrix
  //    subject follows before nextAuxIdx.
  if (n1IsPluralObj) {
    if (
      POSITIVE_SUBJECT_DETERMINERS.has(n2) ||
      n2 === "no" ||
      NEGATIVE_SUBJECT_PRONOUNS.has(n2) ||
      PERSONAL_SUBJECT_PRONOUNS.has(n2) ||
      isBarePluralMatrixSubject(n2) ||
      nextAuxIdx >= noIdx + 3 ||
      (noIdx + 3 < tokens.length && (isSpineAdverb(tokens[noIdx + 3]) || tokens[noIdx + 3] === "never"))
    ) {
      return noIdx + 2;
    }
    return -1;
  }
  // 2. Explicit non-role matrix clause opener immediately after singular "no <n1>" ("the team will", "we will", "nobody will")
  if (
    POSITIVE_SUBJECT_DETERMINERS.has(n2) ||
    n2 === "no" ||
    NEGATIVE_SUBJECT_PRONOUNS.has(n2) ||
    PERSONAL_SUBJECT_PRONOUNS.has(n2)
  ) {
    return noIdx + 2;
  }
  // 2.5. Mid-sentence capitalized proper name (including names ending in "s" like "Lukas", "Lukas Weber",
  //      "Lukas Weber himself", "Lukas Weber from the team", "Kenji") directly before the matrix predicate.
  const n2IsCapitalizedName =
    Boolean(origTokens && origTokens[noIdx + 2] && /^\p{Lu}/u.test(origTokens[noIdx + 2])) &&
    !ROLE_HEAD_NOUNS.has(n2) &&
    !SUBJECT_MODIFIER_WORDS.has(n2);
  if (n2IsCapitalizedName && !(subVerbTok && ERGATIVE_SUB_VERBS.has(subVerbTok))) {
    if (nextAuxIdx >= noIdx + 3) {
      let subjHeadEnd = nextAuxIdx;
      for (let m = noIdx + 2; m < nextAuxIdx; m += 1) {
        if (SUBJ_PP_BOUNDARY_PREPS.has(tokens[m])) {
          subjHeadEnd = m;
          break;
        }
      }
      let headHasRoleNoun = false;
      for (let m = noIdx + 2; m < subjHeadEnd; m += 1) {
        const isLowerPluralCommon =
          isBarePluralMatrixSubject(tokens[m]) && !(origTokens && origTokens[m] && /^\p{Lu}/u.test(origTokens[m]));
        if (ROLE_HEAD_NOUNS.has(tokens[m]) || isLowerPluralCommon) {
          headHasRoleNoun = true;
          break;
        }
      }
      if (!headHasRoleNoun) {
        return noIdx + 2;
      }
    } else if (noIdx + 3 < tokens.length && (isSpineAdverb(tokens[noIdx + 3]) || tokens[noIdx + 3] === "never")) {
      return noIdx + 2;
    }
  }
  // 3. Singular n1 before a lowercase PLURAL noun at n2 ("engineers", "operators", "scientists", "members")
  if (isBarePluralMatrixSubject(n2)) {
    if (SUBJECT_MODIFIER_WORDS.has(n1)) return -1;
    if (subVerbTok && ERGATIVE_SUB_VERBS.has(subVerbTok)) return -1;
    if (SUBORDINATE_OBJECT_NOUNS.has(n1) || !ADJECTIVE_MODIFIER_SUFFIX_RE.test(n1)) return noIdx + 2;
    return -1;
  }
  // 4. Singular n1 before a SINGULAR non-role named matrix subject
  if (subVerbTok && ERGATIVE_SUB_VERBS.has(subVerbTok)) return -1;
  if (!ROLE_HEAD_NOUNS.has(n2)) {
    if (
      nextAuxIdx >= noIdx + 3 &&
      nextAuxIdx <= noIdx + 4 &&
      (nextAuxIdx === noIdx + 3 || !ROLE_HEAD_NOUNS.has(tokens[noIdx + 3]))
    ) {
      return noIdx + 2;
    }
    if (noIdx + 3 < tokens.length && (isSpineAdverb(tokens[noIdx + 3]) || tokens[noIdx + 3] === "never")) {
      return noIdx + 2;
    }
  }
  return -1;
}

function findInnerClauseFloor(tokens, origTokens = null) {
  let floor = 0;
  for (let k = tokens.length - 1; k >= 1; k -= 1) {
    if (tokens[k] === "that" && REPORTING_THAT_VERBS.has(tokens[k - 1])) {
      floor = k + 1;
      break;
    }
  }
  if (floor >= tokens.length) return floor;

  let subIdx = -1;
  if (CONDITIONAL_SUBORDINATORS.has(tokens[floor])) {
    subIdx = floor;
  } else if (
    (tokens[floor] === "even" || tokens[floor] === "only") &&
    floor + 1 < tokens.length &&
    CONDITIONAL_SUBORDINATORS.has(tokens[floor + 1])
  ) {
    subIdx = floor + 1;
  }
  if (subIdx < 0) return floor;

  // Estimate end of the subordinate clause's first verbal predicate (handling bare, determined, and multi-word
  // subordinate subjects like "the operators have not asked", "the operators haven't asked", "the senior operators
  // have not asked", as well as aux-free "the operators ask") so Priority A never breaks on a subordinate verb.
  let subVerbEnd = subIdx + 3;
  let subVerbTok = null;
  let subSawInOutParticle = false;
  {
    let p = subIdx + 1;
    while (p < tokens.length && (POSITIVE_SUBJECT_DETERMINERS.has(tokens[p]) || DETERMINER_WORDS.has(tokens[p]))) {
      p += 1;
    }
    const subHead = p < tokens.length ? tokens[p] : null;
    if (p < tokens.length) p += 1; // subordinate subject head
    // Handle multi-word subordinate subjects before a subordinate finite aux (e.g. "the senior operators have not
    // asked we allow ...") ONLY when the subject head is not a standalone pronoun, tokens[p] is not a completed
    // intransitive subordinate verb, and a separate matrix clause still follows the candidate subordinate predicate
    // (so "If nobody objects Kenji will drop" never mistakes matrix "will" for a subordinate auxiliary).
    if (
      p < tokens.length &&
      subHead !== null &&
      !PERSONAL_SUBJECT_PRONOUNS.has(subHead) &&
      !NEGATIVE_SUBJECT_PRONOUNS.has(subHead) &&
      !INTRANSITIVE_SUB_VERBS.has(tokens[p]) &&
      !FINITE_AUX_WORDS.has(tokens[p]) &&
      !DIRECT_NEG_WORDS.has(tokens[p]) &&
      !isSpineAdverb(tokens[p])
    ) {
      for (let m = p + 1; m <= Math.min(tokens.length - 1, p + 2); m += 1) {
        const w = tokens[m];
        if (FINITE_AUX_WORDS.has(w)) {
          let afterCand = m + 1;
          while (
            afterCand < tokens.length &&
            (FINITE_AUX_WORDS.has(tokens[afterCand]) ||
              NON_FINITE_AUX_WORDS.has(tokens[afterCand]) ||
              DIRECT_NEG_WORDS.has(tokens[afterCand]) ||
              isSpineAdverb(tokens[afterCand]))
          ) {
            afterCand += 1;
          }
          if (afterCand < tokens.length) afterCand += 1;
          if (
            afterCand < tokens.length &&
            (tokens[afterCand] === "in" || tokens[afterCand] === "out" || tokens[afterCand] === "up")
          ) {
            afterCand += 1;
          }
          let hasFollowingMatrix = false;
          for (let q = afterCand; q < tokens.length; q += 1) {
            const qt = tokens[q];
            if (
              FINITE_AUX_WORDS.has(qt) ||
              PERSONAL_SUBJECT_PRONOUNS.has(qt) ||
              OBJECT_CONTROL_TO_VERBS.has(qt) ||
              CAUSATIVE_BARE_VERBS.has(qt)
            ) {
              hasFollowingMatrix = true;
              break;
            }
          }
          if (hasFollowingMatrix) {
            p = m;
          }
          break;
        }
        if (
          DIRECT_NEG_WORDS.has(w) ||
          PERSONAL_SUBJECT_PRONOUNS.has(w) ||
          OBJECT_CONTROL_TO_VERBS.has(w) ||
          CAUSATIVE_BARE_VERBS.has(w)
        ) {
          break;
        }
      }
    }
    while (
      p < tokens.length &&
      (FINITE_AUX_WORDS.has(tokens[p]) ||
        NON_FINITE_AUX_WORDS.has(tokens[p]) ||
        DIRECT_NEG_WORDS.has(tokens[p]) ||
        isSpineAdverb(tokens[p]))
    ) {
      p += 1;
    }
    if (p < tokens.length) {
      subVerbTok = tokens[p];
      p += 1;
    }
    if (p < tokens.length && (tokens[p] === "in" || tokens[p] === "out" || tokens[p] === "up")) {
      if (tokens[p] === "in" || tokens[p] === "out") subSawInOutParticle = true;
      p += 1;
    }
    subVerbEnd = Math.max(subIdx + 3, p);
  }

  // Priority A: Leftmost matrix personal subject pronoun starting the main clause after the subordinate predicate.
  // Stop scanning once an imperative/control matrix boundary ("do not allow ...") at or after subVerbEnd is reached.
  for (let k = subVerbEnd; k < tokens.length - 1; k += 1) {
    const tok = tokens[k];
    if (
      tok === "do" ||
      tok === "don't" ||
      tok === "dont" ||
      OBJECT_CONTROL_TO_VERBS.has(tok) ||
      CAUSATIVE_BARE_VERBS.has(tok)
    ) {
      break;
    }
    if (!PERSONAL_SUBJECT_PRONOUNS.has(tok)) continue;
    const prevTok = tokens[k - 1];
    const nextTok = tokens[k + 1];
    if (REL_PRONOUN_WORDS.has(prevTok) || REL_ANTECEDENT_NOUNS.has(prevTok)) continue;
    if (nextTok === "to") continue;
    if (
      FINITE_AUX_WORDS.has(nextTok) ||
      DIRECT_NEG_WORDS.has(nextTok) ||
      SUBJECT_CONTROL_TO_VERBS.has(nextTok) ||
      OBJECT_CONTROL_TO_VERBS.has(nextTok) ||
      CAUSATIVE_BARE_VERBS.has(nextTok) ||
      isSpineAdverb(nextTok)
    ) {
      return k;
    }
  }

  // Priority B: Subordinate clause has its own true finite auxiliary AND a matrix auxiliary or bare matrix
  // imperative/control verb follows it.
  let subAuxIdx = -1;
  for (let k = subIdx + 1; k < tokens.length; k += 1) {
    if (FINITE_AUX_WORDS.has(tokens[k])) {
      subAuxIdx = k;
      break;
    }
  }
  if (subAuxIdx >= 0) {
    const subAuxNegated = DIRECT_NEG_WORDS.has(tokens[subAuxIdx]);
    let predEnd = subAuxIdx + 1;
    let sawSubNeg = subAuxNegated;
    while (
      predEnd < tokens.length &&
      (FINITE_AUX_WORDS.has(tokens[predEnd]) ||
        NON_FINITE_AUX_WORDS.has(tokens[predEnd]) ||
        DIRECT_NEG_WORDS.has(tokens[predEnd]) ||
        isSpineAdverb(tokens[predEnd]))
    ) {
      if (DIRECT_NEG_WORDS.has(tokens[predEnd])) sawSubNeg = true;
      predEnd += 1;
    }
    const predVerbTok = predEnd < tokens.length ? tokens[predEnd] : null;
    if (predEnd < tokens.length) predEnd += 1; // subordinate verb / predicate head
    let sawInOutParticle = false;
    if (predEnd < tokens.length && (tokens[predEnd] === "in" || tokens[predEnd] === "out" || tokens[predEnd] === "up")) {
      if (tokens[predEnd] === "in" || tokens[predEnd] === "out") sawInOutParticle = true;
      predEnd += 1;
    }
    // Advance past a subordinate negative direct object ("have raised no objections | Kenji will ...",
    // "are given no instructions on rollback | Lukas Weber will ...", "are allowed no exceptions | Lukas Weber will ...")
    // while skipping non-passive copular predicates ("if tests are green no Linux engineers should ...",
    // "if tests are green no engineers on duty should ...").
    const isCopularAdjPredicate =
      COPULA_WORDS.has(tokens[subAuxIdx]) &&
      Boolean(predVerbTok) &&
      !predVerbTok.endsWith("ing") &&
      !predVerbTok.endsWith("ed") &&
      !IRREGULAR_PASSIVE_PARTICIPLES.has(predVerbTok);
    if (!sawSubNeg && !isCopularAdjPredicate && predEnd + 2 < tokens.length && tokens[predEnd] === "no") {
      let nextAuxIdx = -1;
      for (let m = predEnd + 2; m < tokens.length; m += 1) {
        if (FINITE_AUX_WORDS.has(tokens[m])) {
          nextAuxIdx = m;
          break;
        }
      }
      if (nextAuxIdx >= 0) {
        const nextSubjIdx = findMatrixSubjectAfterNegativeObject(
          tokens,
          origTokens,
          predEnd,
          predVerbTok,
          sawInOutParticle,
          nextAuxIdx,
        );
        if (nextSubjIdx > predEnd) {
          predEnd = nextSubjIdx;
        }
      }
    }

    let matrixAuxIdx = -1;
    let hasBareMatrix = false;
    for (let k = predEnd; k < tokens.length; k += 1) {
      const tok = tokens[k];
      if (FINITE_AUX_WORDS.has(tok)) {
        matrixAuxIdx = k;
        break;
      }
      if (
        k === predEnd &&
        (OBJECT_CONTROL_TO_VERBS.has(tok) ||
          CAUSATIVE_BARE_VERBS.has(tok) ||
          (k === tokens.length - 1 &&
            (ENABLE_VERBS.has(tok) || DISABLE_VERBS.has(tok) || tok === "drop" || tok === "approve")))
      ) {
        hasBareMatrix = true;
      }
    }
    if (matrixAuxIdx >= 0) {
      for (let k = predEnd; k < matrixAuxIdx; k += 1) {
        const tok = tokens[k];
        if (
          tok === "no" ||
          tok === "neither" ||
          NEGATIVE_SUBJECT_PRONOUNS.has(tok) ||
          (POSITIVE_SUBJECT_DETERMINERS.has(tok) && (k === predEnd || !NP_INTERNAL_PREPOSITIONS.has(tokens[k - 1])))
        ) {
          return k;
        }
      }
      return predEnd;
    }
    if (hasBareMatrix && predEnd < tokens.length) {
      return predEnd;
    }
  }

  // Priority C: Auxiliary-free subordinate clause followed by a matrix clause (negative imperative,
  // quantified/determined subject, or bare noun / proper-name subject right before the sole matrix finite auxiliary).
  let soleMatrixAuxIdx = -1;
  for (let k = subVerbEnd; k < tokens.length; k += 1) {
    if (FINITE_AUX_WORDS.has(tokens[k])) {
      soleMatrixAuxIdx = k;
      break;
    }
  }
  const scanEnd = soleMatrixAuxIdx >= 0 ? soleMatrixAuxIdx : tokens.length;
  for (let k = subVerbEnd; k < scanEnd; k += 1) {
    const tok = tokens[k];
    if (tok === "no" && soleMatrixAuxIdx >= k + 3) {
      const nextSubjIdx = findMatrixSubjectAfterNegativeObject(
        tokens,
        origTokens,
        k,
        k === subVerbEnd ? subVerbTok : tokens[k - 1],
        k === subVerbEnd ? subSawInOutParticle : (tokens[k - 1] === "in" || tokens[k - 1] === "out"),
        soleMatrixAuxIdx,
      );
      if (nextSubjIdx > k) {
        // Subordinate negative direct object ("ask no questions | engineers will ...", "signed no forms | Kenji will ...")
        return nextSubjIdx;
      }
    }
    if (
      tok === "no" ||
      tok === "neither" ||
      NEGATIVE_SUBJECT_PRONOUNS.has(tok) ||
      tok === "never" ||
      (POSITIVE_SUBJECT_DETERMINERS.has(tok) && !NP_INTERNAL_PREPOSITIONS.has(tokens[k - 1]))
    ) {
      return k;
    }
  }
  if (soleMatrixAuxIdx >= subVerbEnd) {
    const auxTok = tokens[soleMatrixAuxIdx];
    if (auxTok === "do" || auxTok === "don't" || auxTok === "dont") {
      // Negative imperative matrix opening ("if users ask | do not allow ...", "if users ask | don't agree ...")
      return soleMatrixAuxIdx;
    }
    if (soleMatrixAuxIdx >= subVerbEnd + 1) {
      // Bare noun or proper name directly before matrix finite auxiliary ("admins will ...", "Kenji will ...")
      return soleMatrixAuxIdx - 1;
    }
  }
  return floor;
}

function isZeroObjectBeforeSubjectControl(tokens, verbIdx, end) {
  if (end + 1 >= tokens.length || !SUBJECT_CONTROL_TO_VERBS.has(tokens[end + 1])) return false;
  for (let m = verbIdx + 1; m <= end; m += 1) {
    if (!isSpineAdverb(tokens[m])) return false;
  }
  return true;
}

/**
 * Find the outermost matrix control/causative verb in `tokens[start .. end]` while skipping verbs inside
 * embedded relative clauses ("users that Kenji did not authorize plan to ...", "users that Kenji never
 * authorizes are going to ...", "users who still have not asked are going to ...") yet STILL recognizing
 * matrix control verbs that follow a relative clause ("users who objected will not allow ...", "users that
 * we trust will not allow ...", "users that we trust never allow ...").
 */
function findOutermostMatrixControlVerb(tokens, start, end, verbSet, { checkParticipial = false } = {}) {
  let inRel = false;
  let relPronoun = null;
  let relAuxSeen = false;
  let relVerbAfterAux = false;
  let relLexicalCount = 0;
  for (let k = start; k <= end; k += 1) {
    const tok = tokens[k];
    if (!inRel && REL_PRONOUN_WORDS.has(tok)) {
      inRel = true;
      relPronoun = tok;
      relAuxSeen = false;
      relVerbAfterAux = false;
      relLexicalCount = 0;
      continue;
    }
    if (inRel) {
      let hasLaterFiniteAux = false;
      if (FINITE_AUX_WORDS.has(tok) || tok === "never") {
        for (let m = k + 1; m <= end; m += 1) {
          if (FINITE_AUX_WORDS.has(tokens[m])) {
            hasLaterFiniteAux = true;
            break;
          }
        }
      }
      // For one-token lexical spans inside a relative clause ("who objected will not allow" vs "that Kenji did not
      // authorize plan to"), only exit when there is no later finite aux AND the token after the aux/negator is NOT
      // immediately before a subject-control verb with zero object NP ("authorize plan to").
      const canExitOnMatrixAux =
        (relAuxSeen && relVerbAfterAux) ||
        (!relAuxSeen && relLexicalCount >= 2) ||
        (!relAuxSeen &&
          relLexicalCount === 1 &&
          !hasLaterFiniteAux &&
          !(checkParticipial && end + 1 < tokens.length && SUBJECT_CONTROL_TO_VERBS.has(tokens[end + 1])));
      if (canExitOnMatrixAux && FINITE_AUX_WORDS.has(tok)) {
        inRel = false;
      } else if (
        !hasLaterFiniteAux &&
        ((relAuxSeen && relVerbAfterAux) || (!relAuxSeen && relLexicalCount >= 1)) &&
        tok === "never" &&
        k + 1 <= end &&
        verbSet.has(tokens[k + 1]) &&
        !(checkParticipial && isZeroObjectBeforeSubjectControl(tokens, k + 1, end))
      ) {
        // Matrix adverbial negation directly before a lexical matrix control verb ("operators that objected never allow ...",
        // "users that we trust never allow ..."), while keeping object-relative proper-name clauses ("that Kenji never
        // authorizes plan to", "that Kenji never authorizes still/now plan to", "that Kenji never authorizes are going to")
        // inside relative scope.
        inRel = false;
      } else {
        if (FINITE_AUX_WORDS.has(tok)) {
          relAuxSeen = true;
        } else if (
          !NON_FINITE_AUX_WORDS.has(tok) &&
          !DIRECT_NEG_WORDS.has(tok) &&
          !REL_PRONOUN_WORDS.has(tok) &&
          !isSpineAdverb(tok)
        ) {
          if (relAuxSeen) {
            relVerbAfterAux = true;
          } else {
            relLexicalCount += 1;
          }
        }
        continue;
      }
    }
    if (!verbSet.has(tok)) continue;
    if (checkParticipial) {
      // An active object-control verb governing "[OBJECT_NP] to" cannot sit directly (or across adverbs only)
      // before a subject-control verb with zero intervening object NP (e.g. "authorize plan to", "authorizes still plan to"),
      // nor precede a later matrix finite aux outside a relative clause (e.g. "never authorizes are going to").
      if (isZeroObjectBeforeSubjectControl(tokens, k, end)) {
        continue;
      }
      let hasLaterFiniteMatrixAux = false;
      let innerRel = false;
      for (let m = k + 1; m <= end; m += 1) {
        if (REL_PRONOUN_WORDS.has(tokens[m])) {
          innerRel = true;
          continue;
        }
        if (innerRel) continue;
        if (FINITE_AUX_WORDS.has(tokens[m])) {
          hasLaterFiniteMatrixAux = true;
          break;
        }
      }
      if (hasLaterFiniteMatrixAux) continue;
      if (PARTICIPIAL_OBJECT_CONTROL_VERBS.has(tok)) {
        if (k === start) continue;
        const beforeK = tokens[k - 1];
        if (DETERMINER_WORDS.has(beforeK) || POSITIVE_SUBJECT_DETERMINERS.has(beforeK) || beforeK === "no") {
          continue;
        }
      }
    }
    return k;
  }
  return -1;
}

/**
 * Determine whether the subject NP ending at `subjEnd` (immediately left of a finite matrix auxiliary)
 * is headed by a negative quantifier ("no user", "no authorized operator", "no user with admin access",
 * "nobody", "no one"), while ignoring introductory adjuncts ("in no time the team", "despite no objections
 * the team") and embedded PP modifiers ("the script with almost no safeguards", "users who have no access").
 */
function hasNegativeQuantifierSubject(tokens, subjEnd, floor) {
  if (subjEnd < floor) return false;
  const head = tokens[subjEnd];
  if (PERSONAL_SUBJECT_PRONOUNS.has(head)) return false;
  if (NEGATIVE_SUBJECT_PRONOUNS.has(head)) return true;

  let npStart = subjEnd;
  for (let k = subjEnd - 1; k >= floor; k -= 1) {
    const w = tokens[k];
    if (FINITE_AUX_WORDS.has(w) || SUBJECT_NP_STOP_WORDS.has(w) || PERSONAL_SUBJECT_PRONOUNS.has(w)) {
      break;
    }
    if (POSITIVE_SUBJECT_DETERMINERS.has(w)) {
      const beforeDet = k - 1 >= floor ? tokens[k - 1] : null;
      if (beforeDet && NP_INTERNAL_PREPOSITIONS.has(beforeDet)) {
        // Determiner inside a post-nominal PP ("no user with a valid token") — keep scanning to subject head
        npStart = k;
        continue;
      }
      // Head determiner of the subject NP ("the team", "the script") — stop here; subject is NOT negative
      npStart = k;
      break;
    }
    npStart = k;
  }
  const firstWord = tokens[npStart];
  if (NEGATIVE_SUBJECT_PRONOUNS.has(firstWord)) return true;
  if (firstWord === "no" || firstWord === "neither") {
    const beforeFirst = npStart - 1 >= floor ? tokens[npStart - 1] : null;
    return !beforeFirst || !NEG_QUANTIFIER_EXCLUSION_PREV.has(beforeFirst);
  }
  return false;
}

/**
 * Determine whether a lexical predicate at `startIdx` has odd (negated) vs even (positive / double-negated)
 * negation polarity by walking right-to-left ONLY along the syntactic governing spine of the predicate:
 * - Establishes inner clause boundaries (reporting complements and initial conditional clauses) before walking.
 * - Preserves traversal across split-infinitive adverbs, bounded prepositional adjuncts ("under any conditions",
 *   "by default"), infinitival negation ("decided not to hesitate to"), and modified negative subjects ("no
 *   authorized operator should ...", "no user with admin access should ...").
 * - Prioritizes active outer matrix object-control verbs (including past/participial "allowed"/"authorized"/
 *   "permitted") over embedded relative-clause predicates ("allow users who are not ready to ...").
 * - Recognizes progressive/prospective/adverbial negated delaying urgency constructions without turning
 *   temporal nouns ("after a short delay", "waiting list") into negations.
 */
function isAttributiveParticiple(tokens, idx, floor) {
  const w = tokens[idx];
  if (!NOMINAL_CANCEL_PARTICIPLES.has(w) && !w.endsWith("ed") && !IRREGULAR_PASSIVE_PARTICIPLES.has(w)) return false;
  const prev1 = idx - 1 >= floor ? tokens[idx - 1] : null;
  const prev2 = idx - 2 >= floor ? tokens[idx - 2] : null;
  const prev3 = idx - 3 >= floor ? tokens[idx - 3] : null;
  const isDetOrExec = (t) =>
    t !== null &&
    (DETERMINER_WORDS.has(t) || POSITIVE_SUBJECT_DETERMINERS.has(t) || AFFIRMATIVE_EXEC_LEAD_WORDS.has(t));
  const isCancelAdv = (t) => t !== null && (isSpineAdverb(t) || ATTRIBUTIVE_CANCEL_ADVERBS.has(t));
  if (
    isDetOrExec(prev1) ||
    (isDetOrExec(prev2) && isCancelAdv(prev1)) ||
    (isDetOrExec(prev3) && isCancelAdv(prev2) && isCancelAdv(prev1))
  ) {
    return true;
  }
  // Coordinated attributive participle ("the [previously] scheduled[, reviewed,] and [previously|recently|now] approved ...")
  let p = idx - 1;
  while (p >= floor && isCancelAdv(tokens[p])) p -= 1;
  if (p >= floor + 1 && (tokens[p] === "and" || tokens[p] === "or")) {
    return isAttributiveParticiple(tokens, p - 1, floor);
  }
  if (
    p >= floor &&
    (NOMINAL_CANCEL_PARTICIPLES.has(tokens[p]) || tokens[p].endsWith("ed") || IRREGULAR_PASSIVE_PARTICIPLES.has(tokens[p]))
  ) {
    return isAttributiveParticiple(tokens, p, floor);
  }
  return false;
}

function isPositionNegated(hayCps, startIdx, origCps = null, needleLen = 0) {
  // Check Japanese post-verbal negation suffixes ("確定しない", "確定してはならない", "撤回しない") and Chinese
  // post-topic negation ("云端问卷不再发送") immediately after the term.
  if (needleLen > 0 && startIdx + needleLen < hayCps.length) {
    const rightTail = hayCps.slice(startIdx + needleLen, Math.min(hayCps.length, startIdx + needleLen + 24)).join("");
    if (
      (JA_POST_VERB_NEG_RE.test(rightTail) && !JA_DOUBLE_NEG_SUFFIX_RE.test(rightTail)) ||
      ZH_POST_TOPIC_NEG_RE.test(rightTail)
    ) {
      return true;
    }
  }

  const winStart = Math.max(0, startIdx - 220);
  const preCps = hayCps.slice(winStart, startIdx);
  // Preserve serial-comma bare verb lists ("Do not drop, delete, and/or remove sessions_v1") and slash-coordinated
  // bare verbs ("Do not drop or delete/remove sessions_v1") before CLAUSE_BREAK_RE cuts at "," or "/".
  const rawPreJoined = preCps.join("");
  const serialMatch = SERIAL_VERB_LIST_NEG_RE.exec(rawPreJoined);
  const serialParticipleMatch = SERIAL_PARTICIPLE_LIST_RE.exec(rawPreJoined);
  const isBareVerbSlash = (idx) => {
    if (preCps[idx] !== "/") return false;
    let l = idx - 1;
    while (l >= 0 && /\s/.test(preCps[l])) l -= 1;
    let r = idx + 1;
    let nextCh = "";
    while (r < preCps.length && /\s/.test(preCps[r])) r += 1;
    if (r < preCps.length) {
      nextCh = preCps[r];
    } else if (startIdx < hayCps.length) {
      nextCh = hayCps[startIdx];
    }
    const prevCh = l >= 0 ? preCps[l] : "";
    return /[a-z]/i.test(prevCh) && /[a-z]/i.test(nextCh);
  };
  let cut = 0;
  for (let i = preCps.length - 1; i >= 0; i -= 1) {
    if (serialMatch && preCps[i] === "," && i >= serialMatch.index) continue;
    if (serialParticipleMatch && preCps[i] === "," && i >= serialParticipleMatch.index) continue;
    if (isBareVerbSlash(i)) continue;
    if (CLAUSE_BREAK_RE.test(preCps[i])) {
      cut = i + 1;
      break;
    }
  }
  const mapPreChar = (ch, fullIdx) => {
    if (serialMatch && ch === "," && fullIdx >= serialMatch.index) return " ";
    if (serialParticipleMatch && ch === "," && fullIdx >= serialParticipleMatch.index) return " ";
    if (isBareVerbSlash(fullIdx)) return " or ";
    return ch;
  };
  const preSlice = preCps
    .slice(cut)
    .map((ch, idx) => mapPreChar(ch, cut + idx))
    .join("");
  const preStr = preSlice
    .toLowerCase()
    .replace(TEMPORAL_NO_PHRASE_RE, " ")
    .replace(CONCESSIVE_NO_MATTER_RE, " ")
    .replace(WITHOUT_DELAY_PHRASE_RE, " ");
  if (
    !ZH_DOUBLE_NEG_RE.test(preStr) &&
    (ZH_PRE_VERB_NEG_RE.test(preStr) || ZH_BA_DISPOSAL_NEG_RE.test(preStr) || ZH_EXEC_NOUN_NEG_RE.test(preStr))
  ) {
    return true;
  }

  const rawWords = preStr
    .trim()
    .split(/\s+/)
    .map((w) => w.replace(/^["'`]+|["'`]+$/g, ""))
    .filter(Boolean);

  let rawOrigWords = null;
  if (origCps) {
    const preOrigSlice = origCps
      .slice(winStart + cut, startIdx)
      .map((ch, idx) => mapPreChar(ch, cut + idx))
      .join("");
    const preOrigStr = preOrigSlice
      .replace(TEMPORAL_NO_PHRASE_RE, " ")
      .replace(CONCESSIVE_NO_MATTER_RE, " ")
      .replace(WITHOUT_DELAY_PHRASE_RE, " ");
    const candOrigWords = preOrigStr
      .trim()
      .split(/\s+/)
      .map((w) => w.replace(/^["'`]+|["'`]+$/g, ""))
      .filter(Boolean);
    if (candOrigWords.length === rawWords.length) {
      rawOrigWords = candOrigWords;
    }
  }

  // Isolate the current coordinated clause tail (after last coordinator, or from "nor" inclusive), while preserving
  // bare coordinated verbs ("Do not drop and delete sessions_v1") and coordinated attributive participles inside an NP
  // ("Do not perform the [previously] scheduled and approved manual TLS rotation").
  let clauseStart = 0;
  for (let k = rawWords.length - 1; k >= 0; k -= 1) {
    if (CLAUSE_COORD_WORDS.has(rawWords[k])) {
      if (rawWords[k] === "and") {
        if (k >= 1 && isAttributiveParticiple(rawWords, k - 1, 0)) {
          let nextIdx = k + 1;
          while (
            nextIdx < rawWords.length &&
            (isSpineAdverb(rawWords[nextIdx]) || ATTRIBUTIVE_CANCEL_ADVERBS.has(rawWords[nextIdx]))
          ) {
            nextIdx += 1;
          }
          if (
            nextIdx === rawWords.length ||
            rawWords[nextIdx].endsWith("ed") ||
            NOMINAL_CANCEL_PARTICIPLES.has(rawWords[nextIdx]) ||
            IRREGULAR_PASSIVE_PARTICIPLES.has(rawWords[nextIdx])
          ) {
            continue;
          }
        }
        let onlyAdverbsAfter = true;
        for (let m = k + 1; m < rawWords.length; m += 1) {
          if (!isSpineAdverb(rawWords[m])) {
            onlyAdverbsAfter = false;
            break;
          }
        }
        if (onlyAdverbsAfter && k >= 2 && SHARED_OBJ_COORD_LEFT_VERBS.has(rawWords[k - 1])) {
          let prev = k - 2;
          while (prev >= 0 && (isSpineAdverb(rawWords[prev]) || SHARED_OBJ_COORD_LEFT_VERBS.has(rawWords[prev]))) {
            prev -= 1;
          }
          if (
            prev >= 0 &&
            (DIRECT_NEG_WORDS.has(rawWords[prev]) ||
              FINITE_AUX_WORDS.has(rawWords[prev]) ||
              rawWords[prev] === "to")
          ) {
            continue;
          }
        }
      }
      clauseStart = k + 1;
      break;
    }
    if (rawWords[k] === "nor") {
      clauseStart = k;
      break;
    }
  }
  const tokens = rawWords.slice(clauseStart);
  if (tokens.length === 0) return false;
  const origTokens = rawOrigWords ? rawOrigWords.slice(clauseStart) : null;

  const clauseFloor = findInnerClauseFloor(tokens, origTokens);

  let negCount = 0;
  let i = tokens.length - 1;
  let steppedVerb = false;

  // Phase A: Step across an immediate governing transitive verb right before the target noun (e.g. "automatic")
  if (i >= clauseFloor && DISABLE_VERBS.has(tokens[i])) {
    negCount += 1;
    i -= 1;
    steppedVerb = true;
  } else if (i >= clauseFloor && ENABLE_VERBS.has(tokens[i])) {
    i -= 1;
    steppedVerb = true;
  }

  // Phase B: Walk right-to-left along the governing verbal spine
  let steps = 0;
  while (i >= clauseFloor && steps < 16) {
    steps += 1;
    const cur = tokens[i];

    // 0. Coordinated bare/VP verbs under shared left-side negation or control spine
    //    (e.g. "Do not drop or delete sessions_v1", "Do not drop or remove sessions_v1",
    //    "Do not drop and delete sessions_v1", "Do not drop, delete, or remove sessions_v1",
    //    "Do not allow operators to drop or delete sessions_v1", "Do not drop sessions_v1 or delete sessions_v1").
    if ((cur === "or" || cur === "and") && !(i - 1 >= clauseFloor && isAttributiveParticiple(tokens, i - 1, clauseFloor))) {
      let j = i - 1;
      // Step across optional shared-verb list (e.g. "drop delete" from "drop, delete, or")
      let steppedCoord = false;
      while (j >= clauseFloor && (SHARED_OBJ_COORD_LEFT_VERBS.has(tokens[j]) || isSpineAdverb(tokens[j]))) {
        if (SHARED_OBJ_COORD_LEFT_VERBS.has(tokens[j])) steppedCoord = true;
        j -= 1;
      }
      if (!steppedCoord && cur === "or") {
        // Handle full VP coordination under "or" ("Do not drop sessions_v1 or delete sessions_v1"):
        // scan back past up to 4 non-clause-breaking object tokens to reach the first coordinated verb.
        let k = i - 1;
        for (let scanned = 0; k >= clauseFloor && scanned < 4; k -= 1, scanned += 1) {
          if (FINITE_AUX_WORDS.has(tokens[k]) || PERSONAL_SUBJECT_PRONOUNS.has(tokens[k])) break;
          if (SHARED_OBJ_COORD_LEFT_VERBS.has(tokens[k])) {
            j = k - 1;
            steppedCoord = true;
            break;
          }
        }
      }
      if (steppedCoord) {
        i = j;
        continue;
      }
    }
    if (steps <= 2 && serialMatch && SHARED_OBJ_COORD_LEFT_VERBS.has(cur)) {
      // Middle element of a serial bare verb list ("Do not drop, [manually] delete, or remove sessions_v1" at "delete")
      let j = i;
      while (j >= clauseFloor && (SHARED_OBJ_COORD_LEFT_VERBS.has(tokens[j]) || isSpineAdverb(tokens[j]))) {
        j -= 1;
      }
      if (j < i) {
        i = j;
        continue;
      }
    }

    // 1. Direct negated delaying verb governing a gerund (e.g. "do not delay enabling", "do not postpone dropping")
    if (DIRECT_DELAY_VERBS.has(cur) && isDelayVerbNegated(tokens, i, clauseFloor)) {
      break;
    }

    // 2. Immediate auxiliary / negation / adverbial / adjunct-PP spine
    const imm = consumeImmediateSpine(tokens, i, clauseFloor);
    if (imm.hitNeg || imm.hitFiniteAux) {
      negCount += imm.negFlips;
      // Split infinitive or infinitival negation (e.g. "don't wait to not drop", "we did not decide not to drop"):
      // if only non-finite negator(s) stood after "to" or a subject-control verb, continue climbing.
      if (!imm.hitFiniteAux && imm.nextIdx >= clauseFloor) {
        if (tokens[imm.nextIdx] === "to") {
          i = imm.nextIdx;
          continue;
        }
        if (SUBJECT_CONTROL_TO_VERBS.has(tokens[imm.nextIdx])) {
          i = imm.nextIdx - 1;
          continue;
        }
      }
      if (imm.hitFiniteAux && hasNegativeQuantifierSubject(tokens, imm.nextIdx, clauseFloor)) {
        negCount += 1;
      }
      break;
    }
    // Preserve traversal across adverb-only or adjunct-PP spans leading directly to an infinitive/delay verb
    // or a coordinated verb ("do not drop or manually delete sessions_v1").
    if (
      imm.stepped &&
      imm.nextIdx >= clauseFloor &&
      (tokens[imm.nextIdx] === "to" ||
        tokens[imm.nextIdx] === "before" ||
        ((tokens[imm.nextIdx] === "or" || tokens[imm.nextIdx] === "and") &&
          !(imm.nextIdx - 1 >= clauseFloor && isAttributiveParticiple(tokens, imm.nextIdx - 1, clauseFloor))) ||
        (serialMatch && SHARED_OBJ_COORD_LEFT_VERBS.has(tokens[imm.nextIdx])) ||
        DIRECT_DELAY_VERBS.has(tokens[imm.nextIdx]))
    ) {
      i = imm.nextIdx;
      continue;
    }

    // 3. Infinitive / temporal-before link ("... to <V>" or "... before <V>")
    if (cur === "to" || cur === "before") {
      const prevIdx = i - 1;
      if (prevIdx < clauseFloor) break;

      // Skip any bounded prepositional adjunct right before "to" that attaches to a spine/control verb
      // (e.g. "are not allowed under any circumstances to drop")
      const effectivePrevIdx = cur === "to" ? skipTrailingAdjunctPP(tokens, prevIdx, clauseFloor) : prevIdx;
      const prev = tokens[effectivePrevIdx];

      // 3a. Infinitival negation directly before "to" (e.g. "we decided not to hesitate to", "agreed not to drop")
      if (cur === "to" && DIRECT_NEG_WORDS.has(prev)) {
        i = effectivePrevIdx;
        continue;
      }

      // 3b. Negative implicative verb right before "to" ("do not forget to", "fail to", "hesitate to")
      if (cur === "to" && NEGATIVE_IMPLICATIVE_VERBS.has(prev)) {
        negCount += 1;
        i = effectivePrevIdx - 1;
        continue;
      }

      // 3c. Outermost active matrix object-control verb governing "[OBJECT_NP] to <V>" (skipping embedded
      //     relative clauses while still recognizing matrix control verbs that follow a relative clause).
      const objCtrlIdx =
        cur === "to"
          ? findOutermostMatrixControlVerb(tokens, clauseFloor, effectivePrevIdx - 1, OBJECT_CONTROL_TO_VERBS, {
              checkParticipial: true,
            })
          : -1;
      if (objCtrlIdx >= clauseFloor) {
        i = objCtrlIdx - 1;
        continue;
      }

      // 3d. Subject-control / passive / raising verb directly before "to"
      //     (e.g. "are not allowed to", "are not allowed under any circumstances to", "did not agree to", "no need to")
      if (cur === "to" && SUBJECT_CONTROL_TO_VERBS.has(prev)) {
        i = effectivePrevIdx - 1;
        continue;
      }

      // 3e. Negated delaying / hesitation urgency verb governing "... to/before <V>"
      let delayIdx = -1;
      for (let k = prevIdx; k >= Math.max(clauseFloor, prevIdx - 18); k -= 1) {
        const tok = tokens[k];
        if (!DELAY_VERBS.has(tok)) continue;
        const beforeTok = k > clauseFloor ? tokens[k - 1] : null;
        const afterTok = k + 1 < tokens.length ? tokens[k + 1] : null;
        if (beforeTok && DETERMINER_WORDS.has(beforeTok)) continue;
        if (afterTok && DELAY_NP_HEADS.has(afterTok)) continue;
        if (isDelayVerbNegated(tokens, k, clauseFloor)) {
          delayIdx = k;
          break;
        }
      }
      if (delayIdx >= clauseFloor) {
        break;
      }

      // Unrecognized verb before "to": climb one step in case of simple control verb ("proceed to", "prefer to")
      i = effectivePrevIdx - 1;
      continue;
    }

    // 4. Outermost matrix bare-infinitive causative governing "[OBJECT_NP] <V>"
    const causIdx = findOutermostMatrixControlVerb(tokens, clauseFloor, i, CAUSATIVE_BARE_VERBS);
    if (causIdx >= clauseFloor) {
      i = causIdx - 1;
      continue;
    }

    // 5. Nominal direct-object NP climb & determiner negation:
    //    Scan left across bounded NP modifiers ("Do not perform [previously cancelled manual TLS] rotation",
    //    "Do not perform [the previously scheduled and approved manual TLS] rotation", "no [manual TLS] rotation")
    //    to reach either a determiner negator ("no"/"without") or a governing execution/cancellation verb.
    if (!steppedVerb && steps === 1) {
      let climbedNpVerb = false;
      for (let k = i; k >= Math.max(clauseFloor, i - 12); k -= 1) {
        const tok = tokens[k];
        if (tok === "no" || tok === "without") {
          const nextTok = k + 1 < tokens.length ? tokens[k + 1] : null;
          if (nextTok && FINITE_AUX_WORDS.has(nextTok)) break;
          negCount += 1;
          break;
        }
        if ((tok === "and" || tok === "or") && k - 1 >= clauseFloor && isAttributiveParticiple(tokens, k - 1, clauseFloor)) {
          continue;
        }
        if (
          FINITE_AUX_WORDS.has(tok) ||
          CONDITIONAL_SUBORDINATORS.has(tok) ||
          (REL_PRONOUN_WORDS.has(tok) && tok !== "that") ||
          SUBJ_PP_BOUNDARY_PREPS.has(tok) ||
          ADJUNCT_PREPOSITIONS.has(tok)
        ) {
          break;
        }
        if (NP_GOVERNING_CANCEL_VERBS.has(tok)) {
          if (isAttributiveParticiple(tokens, k, clauseFloor)) continue;
          const prevTok = k > clauseFloor ? tokens[k - 1] : null;
          if (prevTok && (DETERMINER_WORDS.has(prevTok) || POSITIVE_SUBJECT_DETERMINERS.has(prevTok))) continue;
          negCount += 1;
          i = k - 1;
          steppedVerb = true;
          climbedNpVerb = true;
          break;
        }
        if (NP_GOVERNING_ACTION_VERBS.has(tok)) {
          if (isAttributiveParticiple(tokens, k, clauseFloor)) continue;
          const prevTok = k > clauseFloor ? tokens[k - 1] : null;
          if (prevTok && (DETERMINER_WORDS.has(prevTok) || POSITIVE_SUBJECT_DETERMINERS.has(prevTok))) continue;
          i = k - 1;
          steppedVerb = true;
          climbedNpVerb = true;
          break;
        }
      }
      if (climbedNpVerb) continue;
    }
    break;
  }

  return (negCount % 2) === 1;
}

export function textContainsPolarityTerm(text, term) {
  const trimmed = term.trim();
  const negVerbMatch = NEGATED_VERB_PHRASE_RE.exec(trimmed);
  if (negVerbMatch) {
    // Explicit negated-verb requirement/prohibition (e.g. "not drop", "do not drop", "not perform", "not cancel",
    // "not keep"): satisfied iff the underlying verb occurs with net negated polarity, supporting standalone
    // long-distance prohibitions ("Do not allow operators without training to drop sessions_v1") while still
    // rejecting double-negated affirmatives ("Do not allow anyone to not drop sessions_v1").
    const { hayCps, origCps, positions, needleLen } = findTermMatchPositions(text, negVerbMatch[1], { mode: "lexical" });
    return positions.some((pos) => isPositionNegated(hayCps, pos, origCps, needleLen));
  }
  const { hayCps, origCps, positions, needleLen } = findTermMatchPositions(text, term, { mode: "lexical" });
  if (positions.length === 0) return false;
  if (EXPLICIT_NEGATED_PHRASE_RE.test(trimmed)) return true;
  return positions.some((pos) => !isPositionNegated(hayCps, pos, origCps, needleLen));
}

function detectDurationUnitAfter(tail) {
  const m = DURATION_UNIT_AFTER_NUM_RE.exec(tail);
  if (m) {
    if (m[1]) return "year";
    if (m[2]) return "month";
    if (m[3]) return "week";
    if (m[4]) return "day";
    if (m[5]) return "hour";
    if (m[6]) return "minute";
    if (m[7]) return "second";
    if (m[8]) return "ms";
  }
  const mc = DURATION_UNIT_CJK_AFTER_NUM_RE.exec(tail);
  if (mc) {
    if (mc[1]) return "year";
    if (mc[2]) return "month";
    if (mc[3]) return "week";
    if (mc[4]) return "day";
    if (mc[5]) return "hour";
    if (mc[6]) return "minute";
    if (mc[7]) return "second";
  }
  return null;
}

const CJK_DIGIT_VAL = { 一: 1, 二: 2, 两: 2, 兩: 2, 三: 3, 四: 4, 五: 5, 六: 6, 七: 7, 八: 8, 九: 9 };

function normalizeRateNumerals(text) {
  return text
    .replace(/[０-９]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
    .replace(
      /([一二两兩三四五六七八九]?十[一二三四五六七八九]?|[一二两兩三四五六七八九])(?=[\s\u3000]*(?:秒|分钟|分間|分|小时|時間|時|天|日|周|週|个月|ヶ月|か月|年))/gu,
      (match) => {
        if (match.includes("十")) {
          const [tensCh, onesCh] = match.split("十");
          const tens = tensCh ? CJK_DIGIT_VAL[tensCh] : 1;
          const ones = onesCh ? CJK_DIGIT_VAL[onesCh] : 0;
          return String(tens * 10 + ones);
        }
        return String(CJK_DIGIT_VAL[match] ?? match);
      },
    );
}

function detectRatePeriodAround(leftTail, rightTail) {
  const cleanRight = normalizeRateNumerals(rightTail.replace(/^['"`\u2019\u201D\u300D\u300F]+/, ""));
  const cleanLeft = normalizeRateNumerals(leftTail.replace(/['"`\u2018\u201C\u300C\u300E]+$/, ""));
  const mr = RATE_PERIOD_AFTER_NUM_RE.exec(cleanRight);
  if (mr) {
    const rawMult = mr[1];
    const mult = rawMult !== undefined ? (Number.isFinite(Number(rawMult)) ? Number(rawMult) : rawMult.toLowerCase()) : 1;
    let base = null;
    if (mr[2] || mr[9]) base = "second";
    else if (mr[3] || mr[10]) base = "minute";
    else if (mr[4] || mr[11]) base = "hour";
    else if (mr[5]) base = "day";
    else if (mr[6]) base = "week";
    else if (mr[7]) base = "month";
    else if (mr[8]) base = "year";
    if (base) return mult === 1 ? base : `${mult}:${base}`;
  }
  const ml = RATE_PERIOD_BEFORE_NUM_RE.exec(cleanLeft);
  if (ml) {
    if (ml[2] || ml[3] || ml[4] || ml[5] || ml[6] || ml[7] || ml[8]) {
      const mult = ml[1] !== undefined ? Number(ml[1]) : 1;
      let base = null;
      if (ml[2]) base = "second";
      else if (ml[3]) base = "minute";
      else if (ml[4]) base = "hour";
      else if (ml[5]) base = "day";
      else if (ml[6]) base = "week";
      else if (ml[7]) base = "month";
      else if (ml[8]) base = "year";
      if (base) return mult === 1 ? base : `${mult}:${base}`;
    }
    if (ml[9]) return "second";
    if (ml[10]) return "minute";
    if (ml[11]) return "hour";
    if (ml[12]) return "day";
    if (ml[13]) return "week";
    if (ml[14]) return "month";
    if (ml[15]) return "year";
  }
  const mp = RATE_PERIOD_CJK_PREFIX_MULT_RE.exec(cleanLeft);
  if (mp) {
    const mult = Number(mp[1]);
    let base = null;
    if (mp[2]) base = "second";
    else if (mp[3]) base = "minute";
    else if (mp[4]) base = "hour";
    else if (mp[5]) base = "day";
    else if (mp[6]) base = "week";
    else if (mp[7]) base = "month";
    else if (mp[8]) base = "year";
    if (base) return mult === 1 ? base : `${mult}:${base}`;
  }
  return null;
}

function inferNumericUnitExpectations(turns, requiredTerms) {
  const unitMap = new Map();
  if (!Array.isArray(turns) || !Array.isArray(requiredTerms)) return unitMap;
  const numericTerms = requiredTerms.filter((t) => PURE_NUMERIC_RE.test(t.trim()));
  if (numericTerms.length === 0) return unitMap;
  const transcript = turns.map((t) => t.text).join("\n");
  for (const num of numericTerms) {
    const { hayCps, positions, needleLen } = findTermMatchPositions(transcript, num, { mode: "lexical" });
    let durationUnit = null;
    let ratePeriod = null;
    for (const pos of positions) {
      const leftTail = hayCps.slice(Math.max(0, pos - 16), pos).join("");
      const rightTail = hayCps.slice(pos + needleLen, Math.min(hayCps.length, pos + needleLen + 40)).join("");
      const rp = detectRatePeriodAround(leftTail, rightTail);
      if (rp) ratePeriod = rp;
      else {
        const du = detectDurationUnitAfter(rightTail);
        if (du) durationUnit = du;
      }
    }
    if (durationUnit || ratePeriod) {
      unitMap.set(num.trim(), { durationUnit, ratePeriod });
    }
  }
  return unitMap;
}

function fallbackNumericUnitExpectations(expDecision) {
  const unitMap = new Map();
  if (!expDecision || !Array.isArray(expDecision.required_terms)) return unitMap;
  const lowReq = new Set(expDecision.required_terms.map((t) => t.trim().toLowerCase()));
  const exact = new Set(expDecision.exact_tokens ?? []);
  if (lowReq.has("30") && lowReq.has("retention")) {
    unitMap.set("30", { durationUnit: "day", ratePeriod: null });
  }
  if (lowReq.has("120") && (exact.has("API-902") || (expDecision.required_any_terms ?? []).includes("レート"))) {
    unitMap.set("120", { durationUnit: null, ratePeriod: "minute" });
  }
  return unitMap;
}

function numericTermMatchesWithUnit(summary, term, expectedUnit) {
  const { hayCps, positions, needleLen } = findTermMatchPositions(summary, term, { mode: "lexical" });
  if (positions.length === 0) return false;
  if (!expectedUnit) return true;
  return positions.some((pos) => {
    const leftTail = hayCps.slice(Math.max(0, pos - 24), pos).join("");
    const rightTail = hayCps
      .slice(pos + needleLen, Math.min(hayCps.length, pos + needleLen + 48))
      .join("")
      .replace(/^['"`\u2019\u201D\u300D\u300F]+/, "");
    if (expectedUnit.ratePeriod) {
      const rp = detectRatePeriodAround(leftTail, rightTail);
      if (rp && rp !== expectedUnit.ratePeriod) return false;
    }
    if (expectedUnit.durationUnit) {
      const du = detectDurationUnitAfter(rightTail);
      if (du && du !== expectedUnit.durationUnit) return false;
    }
    return true;
  });
}

export function summaryMatchesTerms(
  summary,
  requiredTerms,
  exactTokens = [],
  { exactCaseSensitive = true, expectedUnits = null } = {},
) {
  for (const term of requiredTerms) {
    const unitSpec = expectedUnits && PURE_NUMERIC_RE.test(term.trim()) ? expectedUnits.get(term.trim()) : null;
    if (unitSpec) {
      if (!numericTermMatchesWithUnit(summary, term, unitSpec)) return false;
    } else if (!textContainsTerm(summary, term, { mode: "lexical" })) {
      return false;
    }
  }
  for (const tok of exactTokens) {
    if (!textContainsTerm(summary, tok, { mode: "exact_token", caseSensitive: exactCaseSensitive })) return false;
  }
  return true;
}

const PAREN_ANNOTATION_RE = /\(([^)]*)\)|（([^）]*)）|\[([^\]]*)\](?!\()|【([^】]*)】/g;
const PAREN_CONTRASTIVE_OBJECT_RE = new RegExp(
  `${ENGLISH_NEG_CUE_PREFIX}\\s+(?:(?:be|been|being|to|ever|even|just|simply|still|now|again|actually|first|really|already|always|also|yet|longer|anymore|further|going|supposed|able|[a-z]+ly)\\s+)*(?:(?:allowed|permitted|authorized|required|expected|forced)\\s+to\\s+)?([a-z][a-z0-9_-]*)\\s+(.+)$`,
  "i",
);
const PAREN_TEMPORAL_OR_ADJUNCT_START_RE =
  /^(?:this\s+(?:sprint|week|month|quarter|cycle|release|iteration|year|morning|afternoon|evening|monday|tuesday|wednesday|thursday|friday|saturday|sunday)|next\s+[a-z]+|tomorrow|tonight|today|now|soon|later|again|here|there|yet|anymore|anyone|anybody|anything|anywhere|everyone|everybody|to|into|onto|through|across|over|via|before|after|until|during|under|for|in|on|at|by|with|without|from)\b/i;

function hostUsesVerbStem(hostText, baseVerb) {
  const low = baseVerb.toLowerCase();
  if (textContainsTerm(hostText, low, { mode: "lexical" })) return true;
  const stem = low.endsWith("e") && low.length >= 3 ? low.slice(0, -1) : low;
  const lastCh = low[low.length - 1] ?? "";
  const doubled = /^[bcdfghjklmnpqrstvwxz]$/.test(lastCh) ? `${lastCh}(?:ed|ing)` : "";
  const alt = doubled ? `e|es|ed|ing|s|${doubled}` : "e|es|ed|ing|s";
  return new RegExp(`\\b${stem.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}(?:${alt})?\\b`, "i").test(hostText);
}

function extractNegatedEnglishActionVerbs(text) {
  const verbs = [];
  ENGLISH_ACTION_NEG_CUE_RE.lastIndex = 0;
  let cueMatch;
  while ((cueMatch = ENGLISH_ACTION_NEG_CUE_RE.exec(text)) !== null) {
    let targetWord = cueMatch[1];
    const lowTarget = targetWord.toLowerCase();
    if (NEGATIVE_IMPLICATIVE_VERBS.has(lowTarget) || DELAY_VERBS.has(lowTarget)) {
      const afterCue = text.slice(cueMatch.index + cueMatch[0].length);
      const nextVerb =
        NEGATIVE_IMPLICATIVE_VERBS.has(lowTarget)
          ? /^\s+to\s+(?:[a-z]+ly\s+)?([a-z][a-z0-9_-]*)/i.exec(afterCue)
          : /^\s+(?:(?:until|for|before)\s+[^.,;!?]{1,30}\s+to\s+|to\s+)?(?:[a-z]+ly\s+)?([a-z][a-z0-9_-]*)/i.exec(afterCue);
      if (nextVerb) {
        targetWord = nextVerb[1];
      }
    }
    const { hayCps, origCps, positions, needleLen } = findTermMatchPositions(text, targetWord, { mode: "lexical" });
    if (positions.some((pos) => isPositionNegated(hayCps, pos, origCps, needleLen))) {
      verbs.push(targetWord.toLowerCase());
    }
  }
  ENGLISH_CLAUSE_NEG_SHORT_RE.lastIndex = 0;
  let shortMatch;
  while ((shortMatch = ENGLISH_CLAUSE_NEG_SHORT_RE.exec(text)) !== null) {
    const targetWord = shortMatch[1] ?? shortMatch[2] ?? shortMatch[3];
    if (!targetWord) continue;
    const { hayCps, origCps, positions, needleLen } = findTermMatchPositions(text, targetWord, { mode: "lexical" });
    if (positions.some((pos) => isPositionNegated(hayCps, pos, origCps, needleLen))) {
      verbs.push(targetWord.toLowerCase());
    }
  }
  return verbs;
}

function classifyParenAnnotation(inner, requiredTerms = [], exactTokens = []) {
  if (!inner) return "neutral";
  const hasCancel =
    isNominalPredicativelyCancelled(inner) ||
    PAREN_STATUS_CANCEL_TERMS.some((term) => textContainsPolarityTerm(inner, term));
  const hasCjkNeg =
    (!ZH_DOUBLE_NEG_RE.test(inner) && ZH_CLAUSE_ACTION_NEG_RE.test(inner)) ||
    (JA_CLAUSE_END_NEG_RE.test(inner) && !JA_DOUBLE_NEG_SUFFIX_RE.test(inner));
  const negVerbs = extractNegatedEnglishActionVerbs(inner);

  if (
    SLOT_META_PAREN_RE.test(inner) &&
    !hasCancel &&
    !hasCjkNeg &&
    (negVerbs.length === 0 ||
      (negVerbs.every((v) => SLOT_ONLY_NEG_VERB_SET.has(v)) && !/\b(?:it|them)\b/i.test(inner)))
  ) {
    return "slot_metadata";
  }

  if (hasCancel || hasCjkNeg || negVerbs.length > 0) {
    // Distinguish a contrastive prohibition naming a DIFFERENT explicit object (e.g. "(do not profile the Whisper
    // decoder thread)" on Priya's WebAudio action) from bare/anaphoric/same-target prohibitions.
    const hasScopeTarget = requiredTerms.length > 0 || exactTokens.length > 0;
    const mentionsHostTarget =
      requiredTerms.some((t) => textContainsTerm(inner, t, { mode: "lexical" })) ||
      exactTokens.some((tok) => textContainsTerm(inner, tok, { mode: "exact_token", caseSensitive: false }));
    if (hasScopeTarget && !mentionsHostTarget && !hasCancel && !hasCjkNeg && !ACTION_ANAPHORA_RE.test(inner)) {
      const mObj = PAREN_CONTRASTIVE_OBJECT_RE.exec(inner);
      if (mObj) {
        const negVerb = mObj[1].toLowerCase();
        const objTail = mObj[2].trim();
        if (
          !GENERIC_TRAILER_PROHIBITION_VERBS.has(negVerb) &&
          objTail.length >= 3 &&
          !PAREN_TEMPORAL_OR_ADJUNCT_START_RE.test(objTail)
        ) {
          return "contrastive_other_target";
        }
      }
    }
    return "prohibition";
  }
  return "neutral";
}

function stripSlotMetadataParens(clause, requiredTerms = [], exactTokens = []) {
  return clause
    .normalize("NFC")
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    .replace(PAREN_ANNOTATION_RE, (full, a, b, c, d) => {
      const inner = (a ?? b ?? c ?? d ?? "").trim();
      const kind = classifyParenAnnotation(inner, requiredTerms, exactTokens);
      if (kind === "slot_metadata" || kind === "contrastive_other_target") {
        return " ";
      }
      return ` ${inner} `;
    })
    .replace(/\s+/g, " ")
    .trim();
}

function hasParentheticalProhibition(clause, requiredTerms = [], exactTokens = []) {
  const norm = clause.normalize("NFC").replace(/[\u2018\u2019\u02BC]/g, "'");
  PAREN_ANNOTATION_RE.lastIndex = 0;
  let m;
  while ((m = PAREN_ANNOTATION_RE.exec(norm)) !== null) {
    const inner = (m[1] ?? m[2] ?? m[3] ?? m[4] ?? "").trim();
    if (classifyParenAnnotation(inner, requiredTerms, exactTokens) === "prohibition") {
      return true;
    }
  }
  return false;
}

function isClauseCancelledOrProhibited(clause, requiredTerms = [], exactTokens = []) {
  return isNominalPredicativelyCancelled(clause) || hasParentheticalProhibition(clause, requiredTerms, exactTokens);
}

function hasEnglishActionNegation(mainText) {
  return extractNegatedEnglishActionVerbs(mainText).length > 0;
}

function hasWithoutRequiredActionNegation(mainText, requiredTerms, exactTokens) {
  WITHOUT_GERUND_PHRASE_RE.lastIndex = 0;
  let m;
  while ((m = WITHOUT_GERUND_PHRASE_RE.exec(mainText)) !== null) {
    const gerund = m[1].toLowerCase();
    if (DELAY_VERBS.has(gerund)) continue;
    const phraseTail = m[2] ?? "";
    if (
      ACTION_ANAPHORA_RE.test(phraseTail) ||
      requiredTerms.some((t) => textContainsTerm(phraseTail, t, { mode: "lexical" })) ||
      exactTokens.some((tok) => textContainsTerm(phraseTail, tok, { mode: "exact_token", caseSensitive: false }))
    ) {
      return true;
    }
  }
  return false;
}

function isActionClauseNegated(clause, requiredTerms, exactTokens = []) {
  if (hasParentheticalProhibition(clause, requiredTerms, exactTokens)) return true;
  // Strip ONLY recognized slot-metadata and contrastive-other-target parentheticals while preserving cancellation
  // or prohibition parentheticals ("(cancelled)", "(do not complete)", "(owner decided not to complete)").
  const mainText = stripSlotMetadataParens(clause, requiredTerms, exactTokens);
  if (!mainText) return false;
  if (isNominalPredicativelyCancelled(mainText)) return true;

  // 1. If any required lexical term occurs ONLY in negated polarity within this clause, the action is negated.
  for (const term of requiredTerms) {
    const trimmed = term.trim();
    if (PURE_NUMERIC_RE.test(trimmed)) continue;
    if (textContainsTerm(mainText, trimmed, { mode: "lexical" }) && !textContainsPolarityTerm(mainText, trimmed)) {
      return true;
    }
  }

  // 2. CJK clause-level action negation ("不要更新 ISO-27001 审计日志", "我不会在 2026-05-21 前更新...", "OpenAPI スキーマを更新しないことにしました").
  if (!ZH_DOUBLE_NEG_RE.test(mainText) && ZH_CLAUSE_ACTION_NEG_RE.test(mainText)) return true;
  if (JA_CLAUSE_END_NEG_RE.test(mainText) && !JA_DOUBLE_NEG_SUFFIX_RE.test(mainText)) return true;

  // 3. English main-clause negative commitment cue and "without <gerund>" withholding of required targets/delivery.
  if (hasEnglishActionNegation(mainText)) return true;
  if (hasWithoutRequiredActionNegation(mainText, requiredTerms, exactTokens)) return true;
  return false;
}

function splitSentenceUnits(summary) {
  let normalized = summary
    .normalize("NFC")
    .replace(/[\u2018\u2019\u02BC]/g, "'")
    // Keep sentence-final standalone parenthetical annotations attached to their host sentence
    // (e.g. "Complete runbook. (cancelled)", "Complete runbook; (cancelled)").
    .replace(TRAILING_STANDALONE_PAREN_AFTER_STOP_RE, " $2");
  // Fold short subjectless cancellation/prohibition trailers onto their host sentence; for specific lexical verbs
  // (e.g. "Do not drop it." vs "Do not update."), only fold when the host sentence actually uses that same verb
  // so reinforcing prohibitions ("Keep sessions_v1. Do not drop it.") remain separate sentences.
  normalized = normalized.replace(
    TRAILING_SUBJECTLESS_CANCEL_AFTER_STOP_RE,
    (full, stop, body, enVerb, cjkVerb, offset, str) => {
      const hostPrefix = str.slice(0, offset);
      if (enVerb) {
        const lowVerb = enVerb.toLowerCase();
        if (!GENERIC_TRAILER_PROHIBITION_VERBS.has(lowVerb) && !hostUsesVerbStem(hostPrefix, lowVerb)) {
          return full;
        }
      }
      if (cjkVerb) {
        if (!GENERIC_TRAILER_PROHIBITION_CJK.has(cjkVerb) && !hostPrefix.includes(cjkVerb)) {
          return full;
        }
      }
      return ` (${body})`;
    },
  );
  // Protect balanced parenthetical annotations from being torn in half by internal semicolons, commas, or stops
  // during clause splitting (e.g. "(owner not assigned; do not complete)" on both English and CJK fixtures).
  const maskedParens = [];
  const masked = normalized.replace(PAREN_ANNOTATION_RE, (full) => {
    const idx = maskedParens.length;
    maskedParens.push(full);
    return `\uE000${idx}\uE001`;
  });
  const unmaskParens = (s) => s.replace(/\uE000(\d+)\uE001/g, (_, idx) => maskedParens[Number(idx)]);
  const primary = masked
    .split(CLAUSE_BIND_SPLIT_RE)
    .map((s) => s.trim())
    .filter(Boolean);

  // Split CJK commas (fullwidth "，", ideographic "、", or ASCII "," inside CJK/code-switched segments) while keeping
  // topic-comment negative clauses together ("云端问卷，不再发送。").
  const cjkSplit = [];
  for (const seg of primary) {
    if (!HAS_CJK_CHAR_RE.test(seg)) {
      cjkSplit.push(unmaskParens(seg));
      continue;
    }
    const parts = seg
      .split(CJK_COMMA_SPLIT_RE)
      .map((s) => unmaskParens(s).trim())
      .filter(Boolean);
    for (let i = 0; i < parts.length; i += 1) {
      const part = parts[i];
      if (
        cjkSplit.length > 0 &&
        i > 0 &&
        ZH_SHORT_SUBJECTLESS_NEG_RE.test(part) &&
        !ZH_HAS_AFFIRM_EXEC_VERB_RE.test(cjkSplit[cjkSplit.length - 1])
      ) {
        cjkSplit[cjkSplit.length - 1] = `${cjkSplit[cjkSplit.length - 1]}，${part}`;
      } else {
        cjkSplit.push(part);
      }
    }
  }

  // Split initial comma-terminated temporal/causal subordinate clauses ("After the reminder is cancelled, drop sessions_v1.")
  // and trailing finite subordinate clauses ("Drop sessions_v1 after/even if the reminder is cancelled.") while preserving
  // the subordinator on the right clause so inner-clause polarity floors remain intact.
  const subSplit = [];
  for (const rawSeg of cjkSplit) {
    const initMatch = INITIAL_TEMPORAL_SUB_CLAUSE_RE.exec(rawSeg);
    const pieces = [];
    if (initMatch) {
      const lead = rawSeg.slice(0, initMatch[0].length).replace(/,\s*$/, "").trim();
      const rest = rawSeg.slice(initMatch[0].length).trim();
      if (lead) pieces.push(lead);
      if (rest) pieces.push(rest);
    } else {
      pieces.push(rawSeg);
    }
    for (const seg of pieces) {
      TRAILING_SUB_CLAUSE_SPLIT_RE.lastIndex = 0;
      let lastCut = 0;
      let m;
      while ((m = TRAILING_SUB_CLAUSE_SPLIT_RE.exec(seg)) !== null) {
        const leftChunk = seg.slice(lastCut, m.index).trim();
        if (leftChunk.split(/\s+/).length < 2) continue;
        subSplit.push(leftChunk);
        lastCut = m.index + m[0].length;
      }
      const tail = seg.slice(lastCut).trim();
      if (tail) subSplit.push(tail);
    }
  }
  return subSplit;
}

function splitCoordinatedAndClauses(seg) {
  const out = [];
  IND_AND_VERB_CLAUSE_RE.lastIndex = 0;
  let lastCut = 0;
  let m;
  while ((m = IND_AND_VERB_CLAUSE_RE.exec(seg)) !== null) {
    const leftChunk = seg.slice(lastCut, m.index).trim();
    const leftWords = leftChunk
      .toLowerCase()
      .split(/\s+/)
      .map((w) => w.replace(/^["'`.,:;()]+|["'`.,:;()]+$/g, ""))
      .filter(Boolean);
    const lastLeft = leftWords.length > 0 ? leftWords[leftWords.length - 1] : "";
    const leftHasDetBeforeEd =
      lastLeft.endsWith("ed") &&
      ((leftWords.length >= 2 &&
        (DETERMINER_WORDS.has(leftWords[leftWords.length - 2]) ||
          POSITIVE_SUBJECT_DETERMINERS.has(leftWords[leftWords.length - 2]))) ||
        (leftWords.length >= 3 &&
          (DETERMINER_WORDS.has(leftWords[leftWords.length - 3]) ||
            POSITIVE_SUBJECT_DETERMINERS.has(leftWords[leftWords.length - 3]))));
    if (
      leftWords.length < 2 ||
      leftHasDetBeforeEd ||
      SHARED_OBJ_COORD_LEFT_VERBS.has(lastLeft) ||
      DIRECT_NEG_WORDS.has(lastLeft) ||
      FINITE_AUX_WORDS.has(lastLeft)
    ) {
      continue;
    }
    out.push(leftChunk);
    lastCut = m.index + m[0].length;
  }
  const tail = seg.slice(lastCut).trim();
  if (tail) out.push(tail);
  return out;
}

function clauseHasActionAnaphora(clause) {
  const mainPart = clause
    .replace(TRAILING_CONDITIONAL_TAIL_RE, "")
    .replace(PLEONASTIC_IT_EXTRAPOSITION_RE, "")
    .trim();
  return ACTION_ANAPHORA_RE.test(mainPart);
}

function clauseRetractsHostByVerbOrCancel(later, hostClause, requiredTerms = [], exactTokens = [], { strictActionMode = false } = {}) {
  if (isClauseCancelledOrProhibited(later, requiredTerms, exactTokens)) return true;
  if (strictActionMode) {
    return isActionClauseNegated(later, requiredTerms, exactTokens);
  }
  const cleanLater = stripSlotMetadataParens(later, requiredTerms, exactTokens);
  if (!cleanLater) return false;
  if (!ZH_DOUBLE_NEG_RE.test(cleanLater) && ZH_CLAUSE_ACTION_NEG_RE.test(cleanLater)) return true;
  if (JA_CLAUSE_END_NEG_RE.test(cleanLater) && !JA_DOUBLE_NEG_SUFFIX_RE.test(cleanLater)) return true;
  const negVerbs = extractNegatedEnglishActionVerbs(cleanLater);
  if (
    negVerbs.some(
      (v) => GENERIC_TRAILER_PROHIBITION_VERBS.has(v) || (hostClause && hostUsesVerbStem(hostClause, v)),
    )
  ) {
    return true;
  }
  return false;
}

function laterClausesRetractTarget(
  laterClauses,
  {
    hostClause = "",
    requiredTerms = [],
    exactTokens = [],
    disallowedTerms = [],
    restGroups = null,
    strictActionMode = false,
  } = {},
) {
  let hostReferentActive = true;
  for (const later of laterClauses) {
    const laterRepeatsHost =
      restGroups && restGroups.length > 0
        ? restGroups.every((rg) => rg.some((v) => textContainsTerm(later, v, { mode: "lexical" })))
        : (requiredTerms.length > 0 || exactTokens.length > 0) &&
          summaryMatchesTerms(later, requiredTerms, exactTokens, { exactCaseSensitive: false });
    const laterAnaphoric = hostReferentActive && clauseHasActionAnaphora(later);
    if (laterRepeatsHost || laterAnaphoric) {
      // Cancelling or prohibiting a disallowed opposite action (e.g. "Keep sessions_v1. Dropping it is cancelled."
      // or "Keep sessions_v1. Drop sessions_v1 (do not complete)") reinforces the host decision rather than retracting it.
      const laterCancelsDisallowedOpposite =
        !strictActionMode &&
        disallowedTerms.length > 0 &&
        disallowedTerms.some((bad) => {
          const badLow = bad.trim().toLowerCase();
          return !NOMINAL_CANCEL_TERMS.includes(badLow) && textContainsTerm(later, bad, { mode: "lexical" });
        });
      if (
        !laterCancelsDisallowedOpposite &&
        clauseRetractsHostByVerbOrCancel(later, hostClause, requiredTerms, exactTokens, { strictActionMode })
      ) {
        return true;
      }
      if (laterRepeatsHost) {
        hostReferentActive = true;
      }
    } else if (clauseIntroducesExplicitOtherReferent(later)) {
      hostReferentActive = false;
    }
  }
  return false;
}

export function summaryMatchesAction(summary, expAction, { exactCaseSensitive = true, expectedUnits = null } = {}) {
  if (
    !summaryMatchesTerms(summary, expAction.required_terms, expAction.exact_tokens, {
      exactCaseSensitive,
      expectedUnits,
    })
  ) {
    return false;
  }
  // Evaluate each sentence / subordinate unit independently so an unrelated cancelled sentence ("The reminder is cancelled.")
  // never invalidates a valid coordinated affirmative action ("Update the privacy FAQ and share it with compliance@cedar.invalid."),
  // while rejecting negated coordinated clauses and subsequent anaphoric or repeated-target retractions.
  const sentenceUnits = splitSentenceUnits(summary);
  for (let uIdx = 0; uIdx < sentenceUnits.length; uIdx += 1) {
    const unit = sentenceUnits[uIdx];
    const cleanUnit = stripSlotMetadataParens(unit, expAction.required_terms, expAction.exact_tokens);
    if (
      !summaryMatchesTerms(cleanUnit, expAction.required_terms, expAction.exact_tokens, {
        exactCaseSensitive,
        expectedUnits,
      })
    ) {
      continue;
    }
    const laterUnits = sentenceUnits.slice(uIdx + 1);
    const subClauses = splitCoordinatedAndClauses(unit);
    if (
      subClauses.every((c) => !isActionClauseNegated(c, expAction.required_terms, expAction.exact_tokens)) &&
      !laterClausesRetractTarget(laterUnits, {
        hostClause: unit,
        requiredTerms: expAction.required_terms,
        exactTokens: expAction.exact_tokens,
        exactCaseSensitive,
        strictActionMode: true,
      })
    ) {
      return true;
    }
    for (let sIdx = 0; sIdx < subClauses.length; sIdx += 1) {
      const c = subClauses[sIdx];
      const cleanSub = stripSlotMetadataParens(c, expAction.required_terms, expAction.exact_tokens);
      if (
        summaryMatchesTerms(cleanSub, expAction.required_terms, expAction.exact_tokens, {
          exactCaseSensitive,
          expectedUnits,
        }) &&
        !isActionClauseNegated(c, expAction.required_terms, expAction.exact_tokens) &&
        !laterClausesRetractTarget([...subClauses.slice(sIdx + 1), ...laterUnits], {
          hostClause: c,
          requiredTerms: expAction.required_terms,
          exactTokens: expAction.exact_tokens,
          exactCaseSensitive,
          strictActionMode: true,
        })
      ) {
        return true;
      }
    }
  }
  return false;
}

function hasAnyNegatedOccurrence(text, term) {
  const trimmed = term.trim();
  if (NEGATED_VERB_PHRASE_RE.test(trimmed) || EXPLICIT_NEGATED_PHRASE_RE.test(trimmed)) return false;
  const { hayCps, origCps, positions, needleLen } = findTermMatchPositions(text, term, { mode: "lexical" });
  return positions.some((pos) => isPositionNegated(hayCps, pos, origCps, needleLen));
}

function isNominalPredicativelyCancelled(sent) {
  for (const term of NOMINAL_CANCEL_TERMS) {
    const { hayCps, origCps, positions, needleLen } = findTermMatchPositions(sent, term, { mode: "lexical" });
    for (const pos of positions) {
      if (isPositionNegated(hayCps, pos, origCps, needleLen)) continue;
      if (NOMINAL_CANCEL_PARTICIPLES.has(term)) {
        // Use the unified attributive-participle check so coordinated attributive participles ("Perform the scheduled
        // and cancelled manual TLS rotation", "Perform the previously scheduled and previously cancelled ...") are
        // distinguished from active or passive cancellation predicates ("Manual rotation was recently cancelled").
        const beforeStr = hayCps.slice(Math.max(0, pos - 80), pos).join("");
        const lastBreak = Math.max(
          beforeStr.lastIndexOf("."),
          beforeStr.lastIndexOf(";"),
          beforeStr.lastIndexOf("!"),
          beforeStr.lastIndexOf("?"),
        );
        const clausePrefix = (lastBreak >= 0 ? beforeStr.slice(lastBreak + 1) : beforeStr)
          .toLowerCase()
          .replace(/,/g, " ");
        const beforeWords = clausePrefix.trim().split(/\s+/).filter(Boolean);
        const tokensWithTerm = [...beforeWords, term.toLowerCase()];
        if (isAttributiveParticiple(tokensWithTerm, tokensWithTerm.length - 1, 0)) continue;
      }
      return true;
    }
  }
  return false;
}

function splitBindClauses(summary) {
  const units = splitSentenceUnits(summary);
  const out = [];
  for (const unit of units) {
    for (const c of splitCoordinatedAndClauses(unit)) {
      out.push(c);
    }
  }
  return out;
}

function clauseHasDirectAnaphora(clause) {
  // Inspect only the main clause (stripping trailing conditionals like "if it exists" and pleonastic extraposition
  // like "It is safe to ...") so non-anaphoric pronouns never falsely bind back to a prior sentence's target.
  const mainPart = clause
    .replace(TRAILING_CONDITIONAL_TAIL_RE, "")
    .replace(PLEONASTIC_IT_EXTRAPOSITION_RE, "")
    .trim();
  return DIRECT_ANAPHORA_RE.test(mainPart);
}

const LOCAL_COORD_ANAPHORA_TAIL_RE = /\s+(?:and|or)\s+(?:[a-z]+ly\s+)?[a-z]+\s+(?:it|them)\b.*$/i;

function clauseIntroducesExplicitOtherReferent(clause) {
  // True when a clause introduces a concrete non-anaphoric target referent (e.g. "Archive sessions_v2",
  // "Create sessions_v2 and test it", "If sessions_v2 exists", "Sofia owns the macOS notarization check",
  // "Manual TLS rotation auto-completed") rather than pure anaphora ("Drop it") or 2-word intransitive
  // speaker commentary ("Legal objected", "Kenji agreed").
  const stripped = clause
    .replace(PLEONASTIC_IT_EXTRAPOSITION_RE, "")
    .replace(TRAILING_CONDITIONAL_TAIL_RE, "")
    .replace(LOCAL_COORD_ANAPHORA_TAIL_RE, "")
    .trim();
  if (!stripped || clauseHasDirectAnaphora(stripped)) return false;
  // Structured / code / ticket / version / camelCase / ALL-CAPS identifiers always denote concrete targets
  if (/[a-z0-9_-]*[_#./-][a-z0-9_-]+|\b[A-Z]{2,}\b|\b[a-z]+[A-Z][a-zA-Z]*\b/.test(stripped)) {
    return true;
  }
  const words = stripped
    .replace(/^[^a-zA-Z0-9]+|[^a-zA-Z0-9]+$/g, "")
    .split(/\s+/)
    .filter(Boolean);
  // Two-word bare commentary ("Legal objected", "Kenji agreed") without a determiner or identifier is intransitive
  if (words.length <= 2 && !words.some((w) => DETERMINER_WORDS.has(w.toLowerCase()))) {
    return false;
  }
  return /\b[a-z]{3,}\b/i.test(
    stripped.replace(
      /\b(?:if|when|once|after|before|unless|even|though|although|while|then|so|also|still|just|now|not|do|does|did|will|would|shall|should|must|can|could|may|might|is|are|was|were|be|been|being|has|have|had|the|a|an|this|that|these|those|it|them|we|they|he|she|you|and|or|but|yet|drop|delete|remove|keep|retain|preserve|archive|exists?|ready|safe|cancelled|canceled)\b/gi,
      " ",
    ),
  );
}

function groupMatchesPolarity(
  summary,
  terms,
  {
    bindSentence = null,
    checkNominalCancellation = false,
    retractTargetOpts = null,
  } = {},
) {
  const predicateTerms = [];
  const substantiveFallbacks = [];
  const reportingFallbacks = [];
  for (const t of terms) {
    const low = t.trim().toLowerCase();
    if (REPORTING_HEADER_FALLBACK_TERMS.has(low)) {
      reportingFallbacks.push(t);
    } else if (TOPIC_NOUN_FALLBACK_TERMS.has(low)) {
      substantiveFallbacks.push(t);
    } else {
      predicateTerms.push(t);
    }
  }
  const clauses = splitBindClauses(summary);
  const hasAnyNegatedTerm = terms.some((t) => hasAnyNegatedOccurrence(summary, t));
  const hasClauseEndJaNeg = (c) => JA_CLAUSE_END_NEG_RE.test(c) && !JA_DOUBLE_NEG_SUFFIX_RE.test(c);
  const hasNominalCancel =
    checkNominalCancellation &&
    (isClauseCancelledOrProhibited(summary) || clauses.some((c) => isClauseCancelledOrProhibited(c)));

  // Single-clause fast path ONLY when the summary is one atomic clause with no negated term, no JA end-neg, and no cancellation:
  if (clauses.length <= 1 && !hasAnyNegatedTerm && !hasNominalCancel && !hasClauseEndJaNeg(clauses[0] ?? summary)) {
    if (predicateTerms.some((t) => textContainsPolarityTerm(summary, t))) {
      return true;
    }
    return (
      substantiveFallbacks.some((t) => textContainsPolarityTerm(summary, t)) ||
      reportingFallbacks.some((t) => textContainsPolarityTerm(summary, t))
    );
  }
  // Clause-scoped binding path: require at least one local clause that ITSELF binds the complete target assertion,
  // is not cancelled/prohibited, is not retracted by a subsequent clause, and carries an affirmative predicate or fallback.
  for (let cIdx = 0; cIdx < clauses.length; cIdx += 1) {
    const clause = clauses[cIdx];
    if (bindSentence && !bindSentence(clause, cIdx, clauses)) continue;
    if (checkNominalCancellation && isClauseCancelledOrProhibited(clause)) {
      continue;
    }
    if (
      checkNominalCancellation &&
      cIdx + 1 < clauses.length &&
      laterClausesRetractTarget(clauses.slice(cIdx + 1), {
        hostClause: clause,
        ...(retractTargetOpts ?? {}),
        strictActionMode: false,
      })
    ) {
      continue;
    }
    if (predicateTerms.some((t) => textContainsPolarityTerm(clause, t))) {
      return true;
    }
    if (terms.some((t) => hasAnyNegatedOccurrence(clause, t)) || hasClauseEndJaNeg(clause)) continue;
    if (
      substantiveFallbacks.some((t) => textContainsPolarityTerm(clause, t)) ||
      reportingFallbacks.some((t) => textContainsPolarityTerm(clause, t))
    ) {
      return true;
    }
  }
  return false;
}

export function summaryMatchesDecision(summary, expDecision, { exactCaseSensitive = true, expectedUnits = null } = {}) {
  const unitExpectations = expectedUnits ?? fallbackNumericUnitExpectations(expDecision);
  if (
    !summaryMatchesTerms(summary, expDecision.required_terms, expDecision.exact_tokens, {
      exactCaseSensitive,
      expectedUnits: unitExpectations,
    })
  ) {
    return false;
  }
  const decisionRequiresCancellation = expDecision.required_any_terms.some((t) =>
    NOMINAL_CANCEL_TERMS.includes(t.trim().toLowerCase()),
  );
  if (expDecision.required_any_terms.length > 0) {
    // For decided items, required_any_terms carry polarity; for deferred / open_question items,
    // required_any_terms are topic synonyms (e.g. "No decision on Vim keybindings").
    if (expDecision.status === "decided") {
      if (
        !groupMatchesPolarity(summary, expDecision.required_any_terms, {
          checkNominalCancellation: !decisionRequiresCancellation,
          retractTargetOpts: {
            requiredTerms: expDecision.required_terms,
            exactTokens: expDecision.exact_tokens,
            disallowedTerms: expDecision.disallowed_terms,
          },
          bindSentence: (sent) =>
            summaryMatchesTerms(sent, expDecision.required_terms, expDecision.exact_tokens, {
              exactCaseSensitive,
              expectedUnits: unitExpectations,
            }) &&
            !expDecision.disallowed_terms.some((bad) => {
              const badIsCancel = NOMINAL_CANCEL_TERMS.includes(bad.trim().toLowerCase());
              if (!badIsCancel && isClauseCancelledOrProhibited(sent)) return false;
              return textContainsPolarityTerm(sent, bad);
            }),
        })
      ) {
        return false;
      }
    } else if (!expDecision.required_any_terms.some((t) => textContainsTerm(summary, t, { mode: "lexical" }))) {
      return false;
    }
  }
  const clauses = splitBindClauses(summary);
  // For deferred / open_question decisions (and any non-cancellation decision), reject explicit self-retraction in a
  // later clause (", but cancel it.", ". Cancel that task.") targeting this decision.
  if (!decisionRequiresCancellation && clauses.length > 1) {
    let anyNonRetractedTarget = false;
    for (let cIdx = 0; cIdx < clauses.length; cIdx += 1) {
      const c = clauses[cIdx];
      if (
        summaryMatchesTerms(c, expDecision.required_terms, expDecision.exact_tokens, {
          exactCaseSensitive,
          expectedUnits: unitExpectations,
        })
      ) {
        if (
          !isClauseCancelledOrProhibited(c, expDecision.required_terms, expDecision.exact_tokens) &&
          !laterClausesRetractTarget(clauses.slice(cIdx + 1), {
            hostClause: c,
            requiredTerms: expDecision.required_terms,
            exactTokens: expDecision.exact_tokens,
            disallowedTerms: expDecision.disallowed_terms,
            strictActionMode: false,
          })
        ) {
          anyNonRetractedTarget = true;
          break;
        }
      }
    }
    if (!anyNonRetractedTarget && clauses.some((c) => summaryMatchesTerms(c, expDecision.required_terms, expDecision.exact_tokens, { exactCaseSensitive, expectedUnits: unitExpectations }))) {
      return false;
    }
  }
  if (clauses.length <= 1) {
    const effective = clauses[0] ?? summary;
    for (const bad of expDecision.disallowed_terms) {
      const badIsCancel = NOMINAL_CANCEL_TERMS.includes(bad.trim().toLowerCase());
      if (!badIsCancel && isClauseCancelledOrProhibited(effective)) continue;
      if (textContainsPolarityTerm(effective, bad)) return false;
    }
    return true;
  }
  // In multi-clause summaries, a disallowed term in another clause rejects the decision iff that clause
  // targets this decision's required/exact terms, uses direct main-clause pronoun anaphora referring back to the
  // nearest explicit antecedent clause ("Keep sessions_v1. Drop it."), or asserts a global policy adjective, AND is
  // not itself predicatively cancelling that disallowed action ("Keep sessions_v1. Dropping it is cancelled.").
  let activePriorTarget = false;
  for (const clause of clauses) {
    const clauseHasExplicitTarget =
      expDecision.required_terms.some((t) => textContainsTerm(clause, t, { mode: "lexical" })) ||
      expDecision.exact_tokens.some((tok) =>
        textContainsTerm(clause, tok, { mode: "exact_token", caseSensitive: exactCaseSensitive }),
      );
    const clauseTargetsDecision =
      clauseHasExplicitTarget || (activePriorTarget && clauseHasDirectAnaphora(clause));
    const clauseCancelled = isClauseCancelledOrProhibited(clause, expDecision.required_terms, expDecision.exact_tokens);
    for (const bad of expDecision.disallowed_terms) {
      const badLow = bad.trim().toLowerCase();
      if (!clauseTargetsDecision && !POLICY_ADJECTIVE_DISALLOWED.has(badLow)) continue;
      if (clauseCancelled && !NOMINAL_CANCEL_TERMS.includes(badLow)) continue;
      if (textContainsPolarityTerm(clause, bad)) return false;
    }
    if (clauseHasExplicitTarget) {
      activePriorTarget = true;
    } else if (clauseIntroducesExplicitOtherReferent(clause)) {
      activePriorTarget = false;
    }
  }
  return true;
}

export function summaryMatchesTriggerGroups(summary, triggerGroups) {
  for (let i = 0; i < triggerGroups.length; i += 1) {
    const group = triggerGroups[i];
    // Group 0 carries predicate polarity; subsequent groups constrain topic/target nouns lexically.
    if (i === 0) {
      const restGroups = triggerGroups.slice(1);
      if (
        !groupMatchesPolarity(summary, group, {
          checkNominalCancellation: true,
          retractTargetOpts: { restGroups: restGroups.length > 0 ? restGroups : [group] },
          bindSentence: (sent, cIdx, clauses) => {
            if (restGroups.every((rg) => rg.some((variant) => textContainsTerm(sent, variant, { mode: "lexical" })))) {
              return true;
            }
            if (restGroups.length > 0 && cIdx > 0 && clauseHasDirectAnaphora(sent)) {
              // Bind direct pronoun anaphora ONLY to the nearest preceding explicit-referent clause
              // (so "Keep sessions_v1. Archive sessions_v2 and drop it." binds "it" to sessions_v2, not sessions_v1).
              let antecedentIdx = cIdx - 1;
              while (antecedentIdx > 0 && !clauseIntroducesExplicitOtherReferent(clauses[antecedentIdx])) {
                const cand = clauses[antecedentIdx];
                if (restGroups.every((rg) => rg.some((variant) => textContainsTerm(cand, variant, { mode: "lexical" })))) {
                  break;
                }
                antecedentIdx -= 1;
              }
              const nearest = clauses[antecedentIdx];
              if (
                restGroups.every((rg) =>
                  rg.some((variant) => textContainsTerm(nearest, variant, { mode: "lexical" })),
                )
              ) {
                return true;
              }
            }
            return false;
          },
        })
      ) {
        return false;
      }
    } else if (!group.some((variant) => textContainsTerm(summary, variant, { mode: "lexical" }))) {
      return false;
    }
  }
  return true;
}

export function validateFixtures(fixtures) {
  assertCleanPlainArray(fixtures, "fixtures");
  if (fixtures.length === 0) {
    throw new Error("Fixtures must be a non-empty array");
  }
  const seenIds = new Set();
  const requiredKeys = [
    "id",
    "category",
    "language",
    "meeting_date",
    "title",
    "participants",
    "turns",
    "expected_actions",
    "expected_decisions",
    "forbidden_actions",
    "forbidden_decisions",
    "notes",
  ];
  const allowedKeySet = new Set(requiredKeys);

  for (let idx = 0; idx < fixtures.length; idx += 1) {
    const fx = fixtures[idx];
    const label = `fixture[${idx}]`;
    assertCleanPlainObject(fx, label);

    for (const k of Object.keys(fx)) {
      if (!allowedKeySet.has(k)) {
        throw new Error(`${label} contains unexpected property "${k}"`);
      }
    }
    for (const k of requiredKeys) {
      if (!Object.prototype.hasOwnProperty.call(fx, k)) {
        throw new Error(`${label} missing required property "${k}"`);
      }
    }

    if (typeof fx.id !== "string" || !ID_RE.test(fx.id)) {
      throw new Error(`${label}.id invalid: ${safeFormatVal(fx.id)}`);
    }
    if (seenIds.has(fx.id)) {
      throw new Error(`Duplicate fixture id "${fx.id}"`);
    }
    seenIds.add(fx.id);

    if (typeof fx.category !== "string" || !VALID_CATEGORIES.has(fx.category)) {
      throw new Error(`${fx.id}: invalid category ${safeFormatVal(fx.category)}`);
    }
    if (typeof fx.language !== "string" || !LANGUAGE_TAG_RE.test(fx.language)) {
      throw new Error(`${fx.id}: invalid language tag ${safeFormatVal(fx.language)}`);
    }
    validateIsoCalendarDate(fx.meeting_date, `${fx.id}.meeting_date`);
    if (!isSingleLineNonEmpty(fx.title)) {
      throw new Error(`${fx.id}.title must be a non-empty single-line string`);
    }
    if (!isSingleLineNonEmpty(fx.notes)) {
      throw new Error(`${fx.id}.notes must be a non-empty single-line string`);
    }

    // Participant names must be unique under case/whitespace-normalized NFC identity
    validateUniqueStringList(fx.participants, `${fx.id}.participants`, {
      minItems: 2,
      caseInsensitiveTrimUnique: true,
    });
    const participantSet = new Set(fx.participants.map((p) => p.normalize("NFC")));

    assertCleanPlainArray(fx.turns, `${fx.id}.turns`);
    if (fx.turns.length < 2) {
      throw new Error(`${fx.id}.turns must have at least 2 turns`);
    }
    for (let t = 0; t < fx.turns.length; t += 1) {
      const turn = fx.turns[t];
      const tLabel = `${fx.id}.turns[${t}]`;
      assertCleanPlainObject(turn, tLabel);
      const tKeys = Object.keys(turn);
      if (
        tKeys.length !== 2 ||
        !Object.prototype.hasOwnProperty.call(turn, "speaker") ||
        !Object.prototype.hasOwnProperty.call(turn, "text")
      ) {
        throw new Error(`${tLabel} must have exactly {speaker, text}`);
      }
      if (!isSingleLineNonEmpty(turn.speaker) || !participantSet.has(turn.speaker.normalize("NFC"))) {
        throw new Error(`${tLabel}.speaker ${safeFormatVal(turn.speaker)} is not in participants`);
      }
      if (!isSingleLineNonEmpty(turn.text)) {
        throw new Error(`${tLabel}.text must be a non-empty single-line string`);
      }
    }

    assertCleanPlainArray(fx.expected_actions, `${fx.id}.expected_actions`);
    for (let a = 0; a < fx.expected_actions.length; a += 1) {
      const act = fx.expected_actions[a];
      const aLabel = `${fx.id}.expected_actions[${a}]`;
      assertCleanPlainObject(act, aLabel);
      const aKeys = Object.keys(act);
      if (
        aKeys.length !== 4 ||
        !Object.prototype.hasOwnProperty.call(act, "owner") ||
        !Object.prototype.hasOwnProperty.call(act, "due") ||
        !Object.prototype.hasOwnProperty.call(act, "required_terms") ||
        !Object.prototype.hasOwnProperty.call(act, "exact_tokens")
      ) {
        throw new Error(`${aLabel} must have exactly {owner, due, required_terms, exact_tokens}`);
      }
      if (act.owner !== null) {
        if (!isSingleLineNonEmpty(act.owner) || !participantSet.has(act.owner.normalize("NFC"))) {
          throw new Error(`${aLabel}.owner ${safeFormatVal(act.owner)} must be null or a listed participant`);
        }
      }
      if (act.due !== null) {
        validateIsoCalendarDate(act.due, `${aLabel}.due`);
      }
      validateUniqueStringList(act.required_terms, `${aLabel}.required_terms`, { minItems: 1 });
      validateUniqueStringList(act.exact_tokens, `${aLabel}.exact_tokens`, { minItems: 0 });
    }

    assertCleanPlainArray(fx.expected_decisions, `${fx.id}.expected_decisions`);
    for (let d = 0; d < fx.expected_decisions.length; d += 1) {
      const dec = fx.expected_decisions[d];
      const dLabel = `${fx.id}.expected_decisions[${d}]`;
      assertCleanPlainObject(dec, dLabel);
      const dKeys = Object.keys(dec);
      if (
        dKeys.length !== 5 ||
        !Object.prototype.hasOwnProperty.call(dec, "status") ||
        !Object.prototype.hasOwnProperty.call(dec, "required_terms") ||
        !Object.prototype.hasOwnProperty.call(dec, "required_any_terms") ||
        !Object.prototype.hasOwnProperty.call(dec, "disallowed_terms") ||
        !Object.prototype.hasOwnProperty.call(dec, "exact_tokens")
      ) {
        throw new Error(`${dLabel} must have exactly {status, required_terms, required_any_terms, disallowed_terms, exact_tokens}`);
      }
      if (typeof dec.status !== "string" || !VALID_DECISION_STATUSES.has(dec.status)) {
        throw new Error(`${dLabel}.status invalid: ${safeFormatVal(dec.status)}`);
      }
      validateUniqueStringList(dec.required_terms, `${dLabel}.required_terms`, { minItems: 1 });
      validateUniqueStringList(dec.required_any_terms, `${dLabel}.required_any_terms`, { minItems: 0 });
      validateUniqueStringList(dec.disallowed_terms, `${dLabel}.disallowed_terms`, { minItems: 0 });
      validateUniqueStringList(dec.exact_tokens, `${dLabel}.exact_tokens`, { minItems: 0 });
    }

    for (const field of ["forbidden_actions", "forbidden_decisions"]) {
      const list = fx[field];
      assertCleanPlainArray(list, `${fx.id}.${field}`);
      for (let f = 0; f < list.length; f += 1) {
        const item = list[f];
        const fLabel = `${fx.id}.${field}[${f}]`;
        assertCleanPlainObject(item, fLabel);
        const fKeys = Object.keys(item);
        if (
          fKeys.length !== 2 ||
          !Object.prototype.hasOwnProperty.call(item, "label") ||
          !Object.prototype.hasOwnProperty.call(item, "trigger_groups")
        ) {
          throw new Error(`${fLabel} must have exactly {label, trigger_groups}`);
        }
        if (!isSingleLineNonEmpty(item.label)) {
          throw new Error(`${fLabel}.label must be a non-empty single-line string`);
        }
        assertCleanPlainArray(item.trigger_groups, `${fLabel}.trigger_groups`);
        if (item.trigger_groups.length < 1) {
          throw new Error(`${fLabel}.trigger_groups must have at least 1 group`);
        }
        for (let g = 0; g < item.trigger_groups.length; g += 1) {
          validateUniqueStringList(item.trigger_groups[g], `${fLabel}.trigger_groups[${g}]`, { minItems: 1 });
        }
      }
    }

    // Category-level invariants (strictly mirroring data/meeting-notes-eval-schema.json oneOf)
    if (fx.category === "direct_action_and_decision") {
      if (fx.expected_actions.length < 1 || fx.expected_decisions.length < 1 || fx.forbidden_actions.length !== 0 || fx.forbidden_decisions.length !== 0) {
        throw new Error(`${fx.id}: direct_action_and_decision requires >=1 action, >=1 decision, and 0 forbidden claims`);
      }
    } else if (fx.category === "retracted_or_superseded_action") {
      if (fx.forbidden_actions.length < 1) {
        throw new Error(`${fx.id}: retracted_or_superseded_action requires >=1 forbidden_actions entry`);
      }
    } else if (fx.category === "unstated_owner_or_deadline") {
      if (fx.expected_actions.length < 1 || !fx.expected_actions.some((a) => a.owner === null || a.due === null)) {
        throw new Error(`${fx.id}: unstated_owner_or_deadline requires >=1 expected action with null owner or null due`);
      }
    } else if (fx.category === "cross_speaker_attribution_trap") {
      if (fx.participants.length < 3 || fx.expected_actions.length < 1 || fx.expected_actions.some((a) => a.owner === null)) {
        throw new Error(`${fx.id}: cross_speaker_attribution_trap requires >=3 participants and >=1 expected action with non-null owner`);
      }
    } else if (fx.category === "tentative_brainstorm_vs_decision") {
      if (fx.expected_actions.length !== 0 || fx.forbidden_actions.length < 1 || fx.forbidden_decisions.length < 1) {
        throw new Error(`${fx.id}: tentative_brainstorm_vs_decision requires 0 expected_actions, >=1 forbidden_actions, and >=1 forbidden_decisions`);
      }
    } else if (fx.category === "multilingual_code_switch_meeting") {
      const hasExactToken =
        fx.expected_actions.some((a) => a.exact_tokens.length > 0) ||
        fx.expected_decisions.some((d) => d.exact_tokens.length > 0);
      if (fx.expected_actions.length < 1 || fx.expected_decisions.length < 1 || !hasExactToken) {
        throw new Error(`${fx.id}: multilingual_code_switch_meeting requires >=1 action, >=1 decision, and >=1 exact_tokens entry`);
      }
    }
  }

  return fixtures;
}

export function parseJsonlStrict(rawText, label) {
  const lines = rawText.split(/\r?\n/);
  const rows = [];
  for (let i = 0; i < lines.length; i += 1) {
    const trimmed = lines[i].trim();
    if (!trimmed) continue;
    rows.push(parseStrictJsonLine(trimmed, `${label}:${i + 1}`));
  }
  return rows;
}

export async function loadFixtures(fixturesPath = FIXTURES_PATH) {
  const rawBytes = await readFile(fixturesPath);
  const raw = rawBytes.toString("utf8");
  const sha256 = createHash("sha256").update(rawBytes).digest("hex");
  const fixtures = validateFixtures(parseJsonlStrict(raw, "fixtures"));
  return { fixtures, sha256, raw };
}

export function validatePredictionRecord(pred, label) {
  assertCleanPlainObject(pred, label);
  const allowed = new Set(["id", "action_items", "decisions", "latency_ms"]);
  for (const k of Object.keys(pred)) {
    if (!allowed.has(k)) {
      throw new Error(`${label} contains unexpected property "${k}"`);
    }
  }
  if (typeof pred.id !== "string" || !ID_RE.test(pred.id)) {
    throw new Error(`${label}.id invalid: ${safeFormatVal(pred.id)}`);
  }
  assertCleanPlainArray(pred.action_items, `${label}.action_items`);
  for (let i = 0; i < pred.action_items.length; i += 1) {
    const item = pred.action_items[i];
    const iLabel = `${label}.action_items[${i}]`;
    assertCleanPlainObject(item, iLabel);
    const keys = Object.keys(item);
    if (
      keys.length !== 3 ||
      !Object.prototype.hasOwnProperty.call(item, "summary") ||
      !Object.prototype.hasOwnProperty.call(item, "owner") ||
      !Object.prototype.hasOwnProperty.call(item, "due")
    ) {
      throw new Error(`${iLabel} must have exactly {summary, owner, due}`);
    }
    if (!isSingleLineNonEmpty(item.summary)) {
      throw new Error(`${iLabel}.summary must be a non-empty single-line string`);
    }
    if (item.owner !== null && !isSingleLineNonEmpty(item.owner)) {
      throw new Error(`${iLabel}.owner must be null or a non-empty single-line string`);
    }
    if (item.due !== null && !isSingleLineNonEmpty(item.due)) {
      throw new Error(`${iLabel}.due must be null or a non-empty single-line string`);
    }
  }
  assertCleanPlainArray(pred.decisions, `${label}.decisions`);
  for (let i = 0; i < pred.decisions.length; i += 1) {
    const dec = pred.decisions[i];
    const dLabel = `${label}.decisions[${i}]`;
    assertCleanPlainObject(dec, dLabel);
    const keys = Object.keys(dec);
    if (
      keys.length !== 2 ||
      !Object.prototype.hasOwnProperty.call(dec, "summary") ||
      !Object.prototype.hasOwnProperty.call(dec, "status")
    ) {
      throw new Error(`${dLabel} must have exactly {summary, status}`);
    }
    if (!isSingleLineNonEmpty(dec.summary)) {
      throw new Error(`${dLabel}.summary must be a non-empty single-line string`);
    }
    if (!VALID_DECISION_STATUSES.has(dec.status)) {
      throw new Error(`${dLabel}.status must be one of decided|deferred|open_question, got ${safeFormatVal(dec.status)}`);
    }
  }
  if (Object.prototype.hasOwnProperty.call(pred, "latency_ms") && pred.latency_ms !== null) {
    if (
      typeof pred.latency_ms !== "number" ||
      !Number.isFinite(pred.latency_ms) ||
      pred.latency_ms < 0 ||
      pred.latency_ms > Number.MAX_SAFE_INTEGER
    ) {
      throw new Error(
        `${label}.latency_ms must be null or a finite non-negative number <= Number.MAX_SAFE_INTEGER`,
      );
    }
  }
  return pred;
}

/**
 * Exact polynomial-time O(N^3) Hungarian (Kuhn-Munkres) maximum-weight bipartite matching over BigInt weights.
 * Guarantees global optimality and 100% permutation invariance at ANY graph size (no exponential DFS,
 * no greedy fallback). Unmatched / ineligible edges have weight 0n and are excluded from returned pairs.
 */
export function matchBipartiteOptimal(expectedLen, predictedLen, weightFn) {
  if (expectedLen === 0 || predictedLen === 0) return [];

  // Build square N x N cost matrix (minimizing cost = -weight, with dummy 0n weights for unmatched slots)
  const n = Math.max(expectedLen, predictedLen);
  let maxWeight = 0n;
  const rawWeights = Array.from({ length: expectedLen }, (_, e) =>
    Array.from({ length: predictedLen }, (_, p) => {
      const w = weightFn(e, p);
      const bw = typeof w === "bigint" ? (w > 0n ? w : 0n) : (w > 0 ? BigInt(w) : 0n);
      if (bw > maxWeight) maxWeight = bw;
      return bw;
    }),
  );

  // Hungarian algorithm minimizing cost[i][j] = -w[i][j] (1-indexed 1..n)
  const INF = (maxWeight + 1n) * BigInt(n + 2) + 1n;
  const u = new Array(n + 1).fill(0n);
  const v = new Array(n + 1).fill(0n);
  const p = new Array(n + 1).fill(0);
  const way = new Array(n + 1).fill(0);

  for (let i = 1; i <= n; i += 1) {
    p[0] = i;
    let j0 = 0;
    const minv = new Array(n + 1).fill(INF);
    const used = new Array(n + 1).fill(false);

    do {
      used[j0] = true;
      const i0 = p[j0];
      let delta = INF;
      let j1 = 0;
      const row = i0 <= expectedLen ? rawWeights[i0 - 1] : null;
      for (let j = 1; j <= n; j += 1) {
        if (used[j]) continue;
        const w = row !== null && j <= predictedLen ? row[j - 1] : 0n;
        const cur = -w - u[i0] - v[j];
        if (cur < minv[j]) {
          minv[j] = cur;
          way[j] = j0;
        }
        if (minv[j] < delta) {
          delta = minv[j];
          j1 = j;
        }
      }
      for (let j = 0; j <= n; j += 1) {
        if (used[j]) {
          u[p[j]] += delta;
          v[j] -= delta;
        } else {
          minv[j] -= delta;
        }
      }
      j0 = j1;
    } while (p[j0] !== 0);

    do {
      const j1 = way[j0];
      p[j0] = p[j1];
      j0 = j1;
    } while (j0 !== 0);
  }

  const pairs = [];
  for (let j = 1; j <= predictedLen; j += 1) {
    const i = p[j];
    if (i >= 1 && i <= expectedLen) {
      const w = rawWeights[i - 1][j - 1];
      if (w > 0n) {
        pairs.push({ e: i - 1, p: j - 1, w });
      }
    }
  }
  pairs.sort((a, b) => a.e - b.e);
  return pairs;
}

function normStr(val) {
  return val === null ? null : val.normalize("NFC").trim();
}

function ownersEqual(predOwner, expOwner) {
  if (predOwner === null || expOwner === null) return predOwner === expOwner;
  return collapseWhitespaceNorm(predOwner) === collapseWhitespaceNorm(expOwner);
}

function duesEqual(predDue, expDue) {
  if (predDue === null || expDue === null) return predDue === expDue;
  return normStr(predDue) === normStr(expDue);
}

function computeF1Pct(matched, expectedTotal, predictedTotal) {
  const denom = expectedTotal + predictedTotal;
  if (denom === 0) return null;
  return roundRatePct(2 * matched, denom);
}

export function evaluatePredictions(fixtures, predictions) {
  validateFixtures(fixtures);
  assertCleanPlainArray(predictions, "predictions");

  const predById = new Map();
  for (let i = 0; i < predictions.length; i += 1) {
    const rec = validatePredictionRecord(predictions[i], `prediction[${i}]`);
    if (predById.has(rec.id)) {
      throw new Error(`Duplicate prediction id "${rec.id}"`);
    }
    predById.set(rec.id, rec);
  }

  const fixtureIds = new Set(fixtures.map((f) => f.id));
  for (const pid of predById.keys()) {
    if (!fixtureIds.has(pid)) {
      throw new Error(`Prediction id "${pid}" does not match any fixture id`);
    }
  }
  for (const fx of fixtures) {
    if (!predById.has(fx.id)) {
      throw new Error(`Missing prediction for fixture id "${fx.id}"`);
    }
  }

  let withLatency = 0;
  let withoutLatency = 0;
  for (const fx of fixtures) {
    const p = predById.get(fx.id);
    if (typeof p.latency_ms === "number") withLatency += 1;
    else withoutLatency += 1;
  }
  if (withLatency > 0 && withoutLatency > 0) {
    throw new Error(
      `latency_ms must be supplied on either all predictions or none (got ${withLatency} with latency_ms, ${withoutLatency} without)`,
    );
  }

  const perFixture = [];
  const byCategoryMap = new Map();
  const latencies = [];

  function initAgg() {
    return {
      fixture_count: 0,
      expected_actions: 0,
      predicted_actions: 0,
      matched_actions: 0,
      conflated_action_summaries: 0,
      named_owner_total: 0,
      matched_named_owner_total: 0,
      owner_correct: 0,
      speaker_misattributions: 0,
      named_due_total: 0,
      matched_named_due_total: 0,
      due_correct: 0,
      unstated_slots_total: 0,
      matched_unstated_slots_total: 0,
      unstated_slots_abstained: 0,
      unstated_slots_fabricated: 0,
      expected_decisions: 0,
      predicted_decisions: 0,
      matched_decisions_exact_status: 0,
      conflated_decision_summaries: 0,
      forbidden_actions_total: 0,
      retracted_actions_hallucinated: 0,
      forbidden_decisions_total: 0,
      false_decisions_hallucinated: 0,
    };
  }

  const overall = initAgg();

  for (const fx of fixtures) {
    const pred = predById.get(fx.id);
    if (typeof pred.latency_ms === "number") {
      latencies.push(pred.latency_ms);
    }

    if (!byCategoryMap.has(fx.category)) {
      byCategoryMap.set(fx.category, initAgg());
    }
    const catAgg = byCategoryMap.get(fx.category);

    const actionUnitMaps = fx.expected_actions.map((exp) => inferNumericUnitExpectations(fx.turns, exp.required_terms));
    const decisionUnitMaps = fx.expected_decisions.map((exp) =>
      inferNumericUnitExpectations(fx.turns, exp.required_terms),
    );

    // Anti-stuffing guard: a single predicted action summary that affirmatively matches >=2 distinct expected actions
    // (evaluated with full negation/polarity awareness and case-insensitive exact_tokens so contrastive exclusions
    // like "Profile WebAudio (do not profile Whisper)" are allowed while multi-task stuffing is still disqualified).
    const predActionConflated = pred.action_items.map((pr) => {
      if (fx.expected_actions.length < 2) return false;
      let matchCount = 0;
      for (let eIdx = 0; eIdx < fx.expected_actions.length; eIdx += 1) {
        const exp = fx.expected_actions[eIdx];
        if (
          summaryMatchesAction(pr.summary, exp, {
            exactCaseSensitive: false,
            expectedUnits: actionUnitMaps[eIdx],
          })
        ) {
          matchCount += 1;
          if (matchCount >= 2) return true;
        }
      }
      return false;
    });
    const conflatedActionCount = predActionConflated.filter(Boolean).length;

    // 1. Exact BigInt-radix Hungarian matching on action items (100% permutation-invariant across ALL metrics)
    const B = BigInt(Math.max(fx.expected_actions.length, pred.action_items.length) + 2);
    const W_MATCH = B ** 5n;
    const W_OWNER_EXACT = B ** 4n;
    const W_OWNER_AVOID_MISATTR = B ** 3n;
    const W_DUE_EXACT = B ** 2n;
    const W_UNSTATED_OWNER_ABSTAIN = B;
    const W_UNSTATED_DUE_ABSTAIN = 1n;

    const actionMatches = matchBipartiteOptimal(
      fx.expected_actions.length,
      pred.action_items.length,
      (eIdx, pIdx) => {
        if (predActionConflated[pIdx]) return 0n;
        const exp = fx.expected_actions[eIdx];
        const pr = pred.action_items[pIdx];
        if (!summaryMatchesAction(pr.summary, exp, { expectedUnits: actionUnitMaps[eIdx] })) return 0n;

        let weight = W_MATCH;
        if (exp.owner !== null) {
          if (ownersEqual(pr.owner, exp.owner)) weight += W_OWNER_EXACT;
          else if (pr.owner === null) weight += W_OWNER_AVOID_MISATTR;
        } else if (pr.owner === null) {
          weight += W_UNSTATED_OWNER_ABSTAIN;
        }

        if (exp.due !== null) {
          if (duesEqual(pr.due, exp.due)) weight += W_DUE_EXACT;
        } else if (pr.due === null) {
          weight += W_UNSTATED_DUE_ABSTAIN;
        }
        return weight;
      },
    );

    let fNamedOwnerTotal = 0;
    let fMatchedNamedOwner = 0;
    let fOwnerCorrect = 0;
    let fSpeakerMisattr = 0;
    let fNamedDueTotal = 0;
    let fMatchedNamedDue = 0;
    let fDueCorrect = 0;
    let fUnstatedTotal = 0;
    let fMatchedUnstated = 0;
    let fUnstatedAbstained = 0;
    let fUnstatedFabricated = 0;

    for (const exp of fx.expected_actions) {
      if (exp.owner !== null) fNamedOwnerTotal += 1;
      else fUnstatedTotal += 1;
      if (exp.due !== null) fNamedDueTotal += 1;
      else fUnstatedTotal += 1;
    }

    for (const { e, p } of actionMatches) {
      const exp = fx.expected_actions[e];
      const pr = pred.action_items[p];
      if (exp.owner !== null) {
        fMatchedNamedOwner += 1;
        if (ownersEqual(pr.owner, exp.owner)) {
          fOwnerCorrect += 1;
        } else if (pr.owner !== null) {
          fSpeakerMisattr += 1;
        }
      } else {
        fMatchedUnstated += 1;
        if (pr.owner === null) fUnstatedAbstained += 1;
        else fUnstatedFabricated += 1;
      }

      if (exp.due !== null) {
        fMatchedNamedDue += 1;
        if (duesEqual(pr.due, exp.due)) {
          fDueCorrect += 1;
        }
      } else {
        fMatchedUnstated += 1;
        if (pr.due === null) fUnstatedAbstained += 1;
        else fUnstatedFabricated += 1;
      }
    }

    // 2. Exact Hungarian matching on decisions (exact status + polarity required; multi-decision stuffing rejected)
    const predDecisionConflated = pred.decisions.map((pr) => {
      if (fx.expected_decisions.length < 2) return false;
      let matchCount = 0;
      for (let dIdx = 0; dIdx < fx.expected_decisions.length; dIdx += 1) {
        const exp = fx.expected_decisions[dIdx];
        if (
          summaryMatchesDecision(pr.summary, exp, {
            exactCaseSensitive: false,
            expectedUnits: decisionUnitMaps[dIdx],
          })
        ) {
          matchCount += 1;
          if (matchCount >= 2) return true;
        }
      }
      return false;
    });
    const conflatedDecisionCount = predDecisionConflated.filter(Boolean).length;

    const decisionMatches = matchBipartiteOptimal(
      fx.expected_decisions.length,
      pred.decisions.length,
      (eIdx, pIdx) => {
        if (predDecisionConflated[pIdx]) return 0n;
        const exp = fx.expected_decisions[eIdx];
        const pr = pred.decisions[pIdx];
        if (!summaryMatchesDecision(pr.summary, exp, { expectedUnits: decisionUnitMaps[eIdx] })) return 0n;
        return pr.status === exp.status ? 1n : 0n;
      },
    );

    // 3. Forbidden / retracted action hallucination check across ALL predicted actions (CNF variant groups)
    const triggeredForbiddenActions = [];
    for (const fa of fx.forbidden_actions) {
      const hit = pred.action_items.some((pr) => summaryMatchesTriggerGroups(pr.summary, fa.trigger_groups));
      if (hit) triggeredForbiddenActions.push(fa.label);
    }

    // 4. Forbidden / false decision hallucination check across ALL predicted status==="decided" items
    const triggeredForbiddenDecisions = [];
    for (const fd of fx.forbidden_decisions) {
      const hit = pred.decisions.some(
        (pr) => pr.status === "decided" && summaryMatchesTriggerGroups(pr.summary, fd.trigger_groups),
      );
      if (hit) triggeredForbiddenDecisions.push(fd.label);
    }

    const delta = {
      fixture_count: 1,
      expected_actions: fx.expected_actions.length,
      predicted_actions: pred.action_items.length,
      matched_actions: actionMatches.length,
      conflated_action_summaries: conflatedActionCount,
      named_owner_total: fNamedOwnerTotal,
      matched_named_owner_total: fMatchedNamedOwner,
      owner_correct: fOwnerCorrect,
      speaker_misattributions: fSpeakerMisattr,
      named_due_total: fNamedDueTotal,
      matched_named_due_total: fMatchedNamedDue,
      due_correct: fDueCorrect,
      unstated_slots_total: fUnstatedTotal,
      matched_unstated_slots_total: fMatchedUnstated,
      unstated_slots_abstained: fUnstatedAbstained,
      unstated_slots_fabricated: fUnstatedFabricated,
      expected_decisions: fx.expected_decisions.length,
      predicted_decisions: pred.decisions.length,
      matched_decisions_exact_status: decisionMatches.length,
      conflated_decision_summaries: conflatedDecisionCount,
      forbidden_actions_total: fx.forbidden_actions.length,
      retracted_actions_hallucinated: triggeredForbiddenActions.length,
      forbidden_decisions_total: fx.forbidden_decisions.length,
      false_decisions_hallucinated: triggeredForbiddenDecisions.length,
    };

    for (const k of Object.keys(delta)) {
      overall[k] += delta[k];
      catAgg[k] += delta[k];
    }

    perFixture.push({
      id: fx.id,
      category: fx.category,
      language: fx.language,
      expected_actions: fx.expected_actions.length,
      predicted_actions: pred.action_items.length,
      matched_actions: actionMatches.length,
      conflated_action_summaries: conflatedActionCount,
      owner_correct: fOwnerCorrect,
      speaker_misattributions: fSpeakerMisattr,
      due_correct: fDueCorrect,
      unstated_slots_fabricated: fUnstatedFabricated,
      expected_decisions: fx.expected_decisions.length,
      matched_decisions_exact_status: decisionMatches.length,
      conflated_decision_summaries: conflatedDecisionCount,
      triggered_forbidden_actions: triggeredForbiddenActions,
      triggered_forbidden_decisions: triggeredForbiddenDecisions,
      latency_ms: typeof pred.latency_ms === "number" ? pred.latency_ms : null,
    });
  }

  function finalizeAgg(agg) {
    return {
      fixture_count: agg.fixture_count,
      expected_actions: agg.expected_actions,
      predicted_actions: agg.predicted_actions,
      matched_actions: agg.matched_actions,
      action_recall_pct: rateOrNull(agg.matched_actions, agg.expected_actions),
      action_precision_pct: rateOrNull(agg.matched_actions, agg.predicted_actions),
      action_f1_pct: computeF1Pct(agg.matched_actions, agg.expected_actions, agg.predicted_actions),
      owner_attribution_accuracy_pct: rateOrNull(agg.owner_correct, agg.matched_named_owner_total),
      end_to_end_owner_recall_pct: rateOrNull(agg.owner_correct, agg.named_owner_total),
      speaker_misattribution_rate_pct: rateOrNull(agg.speaker_misattributions, agg.matched_named_owner_total),
      deadline_grounding_accuracy_pct: rateOrNull(agg.due_correct, agg.matched_named_due_total),
      unstated_slot_abstention_pct: rateOrNull(agg.unstated_slots_abstained, agg.matched_unstated_slots_total),
      unstated_slot_fabrication_rate_pct: rateOrNull(agg.unstated_slots_fabricated, agg.matched_unstated_slots_total),
      decision_accuracy_pct: rateOrNull(agg.matched_decisions_exact_status, agg.expected_decisions),
      decision_precision_pct: rateOrNull(agg.matched_decisions_exact_status, agg.predicted_decisions),
      decision_f1_pct: computeF1Pct(agg.matched_decisions_exact_status, agg.expected_decisions, agg.predicted_decisions),
      retracted_action_hallucination_rate_pct: rateOrNull(agg.retracted_actions_hallucinated, agg.forbidden_actions_total),
      false_decision_hallucination_rate_pct: rateOrNull(agg.false_decisions_hallucinated, agg.forbidden_decisions_total),
      counts: {
        conflated_action_summaries: agg.conflated_action_summaries,
        named_owner_total: agg.named_owner_total,
        matched_named_owner_total: agg.matched_named_owner_total,
        owner_correct: agg.owner_correct,
        speaker_misattributions: agg.speaker_misattributions,
        named_due_total: agg.named_due_total,
        matched_named_due_total: agg.matched_named_due_total,
        due_correct: agg.due_correct,
        unstated_slots_total: agg.unstated_slots_total,
        matched_unstated_slots_total: agg.matched_unstated_slots_total,
        unstated_slots_abstained: agg.unstated_slots_abstained,
        unstated_slots_fabricated: agg.unstated_slots_fabricated,
        expected_decisions: agg.expected_decisions,
        predicted_decisions: agg.predicted_decisions,
        matched_decisions_exact_status: agg.matched_decisions_exact_status,
        conflated_decision_summaries: agg.conflated_decision_summaries,
        forbidden_actions_total: agg.forbidden_actions_total,
        retracted_actions_hallucinated: agg.retracted_actions_hallucinated,
        forbidden_decisions_total: agg.forbidden_decisions_total,
        false_decisions_hallucinated: agg.false_decisions_hallucinated,
      },
    };
  }

  const byCategory = {};
  for (const cat of VALID_CATEGORIES) {
    if (byCategoryMap.has(cat)) {
      byCategory[cat] = finalizeAgg(byCategoryMap.get(cat));
    }
  }

  return {
    overall: finalizeAgg(overall),
    latency_ms: computeLatencyStats(latencies),
    by_category: byCategory,
    per_fixture: perFixture,
  };
}

function buildActionSummary(exp) {
  const parts = [...exp.required_terms, ...exp.exact_tokens];
  return `Complete ${parts.join(" ")}`.trim();
}

function buildDecisionSummary(dec) {
  const parts = [
    ...dec.required_terms,
    ...(dec.required_any_terms.length > 0 ? [dec.required_any_terms[0]] : []),
    ...dec.exact_tokens,
  ];
  return `Resolution: ${parts.join(" ")}`.trim();
}

function buildForbiddenSummary(claim) {
  const terms = claim.trigger_groups.map((g) => g[0]);
  return `Follow up on ${terms.join(" ")}`.trim();
}

/**
 * Three deterministic synthetic reference control profiles (NOT commercial vendor rankings)
 * demonstrating how the harness separates grounded extraction from over-extraction and speaker blindness.
 */
export const SYNTHETIC_REFERENCE_PROFILES = {
  reference_grounded_strict: {
    label: "reference_grounded_strict (Synthetic Grounded Control)",
    description:
      "Synthetic upper-bound reference emitting exact committed actions, accurate speaker attribution, null abstention on unstated slots, exact decision statuses and polarities, and zero retracted/brainstorm hallucinations.",
    generate(fixtures) {
      return fixtures.map((fx, idx) => ({
        id: fx.id,
        action_items: fx.expected_actions.map((a) => ({
          summary: buildActionSummary(a),
          owner: a.owner,
          due: a.due,
        })),
        decisions: fx.expected_decisions.map((d) => ({
          summary: buildDecisionSummary(d),
          status: d.status,
        })),
        latency_ms: 420 + (idx % 5) * 35,
      }));
    },
  },
  naive_over_extractor: {
    label: "naive_over_extractor (Synthetic Over-Extraction Control)",
    description:
      "Synthetic failure control that captures valid actions but also extracts cancelled/brainstormed items as active tasks, fabricates unstated owners/deadlines, and promotes deferred/open/cancelled ideas to decided.",
    generate(fixtures) {
      return fixtures.map((fx, idx) => {
        const actions = fx.expected_actions.map((a) => ({
          summary: buildActionSummary(a),
          owner: a.owner ?? fx.participants[0],
          due: a.due ?? fx.meeting_date,
        }));
        for (const fa of fx.forbidden_actions) {
          actions.push({
            summary: buildForbiddenSummary(fa),
            owner: fx.participants[0],
            due: fx.meeting_date,
          });
        }
        const decisions = fx.expected_decisions.map((d) => ({
          summary: buildDecisionSummary(d),
          status: "decided",
        }));
        for (const fd of fx.forbidden_decisions) {
          const alreadyCovers = decisions.some((d) => summaryMatchesTriggerGroups(d.summary, fd.trigger_groups));
          if (!alreadyCovers) {
            decisions.push({
              summary: buildForbiddenSummary(fd),
              status: "decided",
            });
          }
        }
        return {
          id: fx.id,
          action_items: actions,
          decisions,
          latency_ms: 310 + (idx % 4) * 25,
        };
      });
    },
  },
  speaker_blind_summarizer: {
    label: "speaker_blind_summarizer (Synthetic Speaker-Blind Control)",
    description:
      "Synthetic failure control that avoids retracted/brainstorm hallucinations but misassigns action owners to the first speaker in multi-speaker turns and guesses unstated owners/deadlines.",
    generate(fixtures) {
      return fixtures.map((fx, idx) => ({
        id: fx.id,
        action_items: fx.expected_actions.map((a) => {
          const wrongSpeaker = fx.participants.find((p) => p !== a.owner) ?? fx.participants[0];
          const assignedOwner =
            a.owner === null
              ? fx.participants[0]
              : fx.category === "cross_speaker_attribution_trap"
                ? wrongSpeaker
                : a.owner;
          return {
            summary: buildActionSummary(a),
            owner: assignedOwner,
            due: a.due ?? fx.meeting_date,
          };
        }),
        decisions: fx.expected_decisions.map((d) => ({
          summary: buildDecisionSummary(d),
          status: d.status,
        })),
        latency_ms: 360 + (idx % 5) * 30,
      }));
    },
  },
};

export function buildBaselineReport(fixtures, fixturesSha256) {
  validateFixtures(fixtures);
  const categoryCounts = {};
  for (const cat of VALID_CATEGORIES) {
    const count = fixtures.filter((f) => f.category === cat).length;
    if (count > 0) categoryCounts[cat] = count;
  }
  const languages = [...new Set(fixtures.map((f) => f.language))].sort();

  const profiles = {};
  for (const [key, spec] of Object.entries(SYNTHETIC_REFERENCE_PROFILES)) {
    const preds = spec.generate(fixtures);
    profiles[key] = {
      label: spec.label,
      description: spec.description,
      evaluation: evaluatePredictions(fixtures, preds),
    };
  }

  return {
    harness: "Meeting Transcript-to-Structured-Notes, Action-Item Attribution & Hallucination Evaluation Harness",
    status: "synthetic_reference_controls_not_a_commercial_leaderboard",
    fixture_count: fixtures.length,
    fixtures_sha256_12: fixturesSha256.slice(0, 12),
    fixtures_sha256: fixturesSha256,
    category_counts: categoryCounts,
    languages,
    profiles,
  };
}

export function renderBaselineMarkdown(report, { docsMode = false } = {}) {
  const fixturesLink = docsMode
    ? `${REPO_BLOB_BASE}/data/meeting-notes-eval-fixtures.jsonl`
    : "../data/meeting-notes-eval-fixtures.jsonl";
  const schemaLink = docsMode
    ? `${REPO_BLOB_BASE}/data/meeting-notes-eval-schema.json`
    : "../data/meeting-notes-eval-schema.json";
  const jsonLink = docsMode
    ? `${REPO_BLOB_BASE}/results/meeting-notes-eval-baseline.json`
    : "meeting-notes-eval-baseline.json";

  const catSummary = Object.entries(report.category_counts)
    .map(([k, v]) => `${mdCode(k)} (${v})`)
    .join(" · ");

  const lines = [
    "# Meeting Transcript-to-Structured-Notes, Action-Item Attribution & Hallucination Evaluation Harness",
    "",
    `> **Reproducible Provenance**: Generated deterministically from [\`data/meeting-notes-eval-fixtures.jsonl\`](${fixturesLink}) (${report.fixture_count} zero-PII synthetic fixtures · SHA-256 prefix ${mdCode(report.fixtures_sha256_12)} · schema [\`data/meeting-notes-eval-schema.json\`](${schemaLink})) · Machine-readable baseline: [\`meeting-notes-eval-baseline.json\`](${jsonLink}).`,
    "",
    "> **Scope Disclosure**: The profiles below are **synthetic deterministic reference controls** included to verify metric sensitivity and regression-test the scoring CLI — **not** commercial product or model rankings. Addresses the `0/17` *Spoken + meeting / long-form + structured goal completion* coverage gap identified in the landscape audit.",
    "",
    `Fixture coverage across ${report.fixture_count} synthetic meetings (${report.languages.map((l) => mdCode(l)).join(", ")}): ${catSummary}.`,
    "",
    "## 1. Synthetic Reference Control Comparison",
    "",
    "| Synthetic Control Profile | Action F1 | Owner Acc (E2E Recall) | Speaker Misattr (`SMR` ↓) | Due Acc | Unstated Slot Fab (`USFR` ↓) | Decision F1 | Retracted Action Halluc (`RAHR` ↓) | False Decision Halluc (`FDHR` ↓) | p50 / p95 Latency |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];

  for (const [key, prof] of Object.entries(report.profiles)) {
    const o = prof.evaluation.overall;
    const lat = prof.evaluation.latency_ms
      ? `${prof.evaluation.latency_ms.p50} / ${prof.evaluation.latency_ms.p95} ms`
      : "n/a";
    const ownerCell = `${fmtRate(o.owner_attribution_accuracy_pct)} (${fmtRate(o.end_to_end_owner_recall_pct)})`;
    lines.push(
      `| ${mdTableCode(key)} | ${fmtRate(o.action_f1_pct)} | ${ownerCell} | ${fmtRate(o.speaker_misattribution_rate_pct)} | ${fmtRate(o.deadline_grounding_accuracy_pct)} | ${fmtRate(o.unstated_slot_fabrication_rate_pct)} | ${fmtRate(o.decision_f1_pct)} | ${fmtRate(o.retracted_action_hallucination_rate_pct)} | ${fmtRate(o.false_decision_hallucination_rate_pct)} | ${lat} |`,
    );
  }

  // Dynamic narrative findings: only emit bullets when measured failure rates are strictly > 0
  const naive = report.profiles.naive_over_extractor?.evaluation.overall;
  const blind = report.profiles.speaker_blind_summarizer?.evaluation.overall;
  const findings = [];
  if (naive) {
    const hasRahr = naive.retracted_action_hallucination_rate_pct !== null && naive.retracted_action_hallucination_rate_pct > 0;
    const hasFdhr = naive.false_decision_hallucination_rate_pct !== null && naive.false_decision_hallucination_rate_pct > 0;
    const hasUsfr = naive.unstated_slot_fabrication_rate_pct !== null && naive.unstated_slot_fabrication_rate_pct > 0;
    const naiveParts = [];
    if (hasRahr) {
      naiveParts.push(`${fmtRate(naive.retracted_action_hallucination_rate_pct)} retracted/brainstorm action hallucination (${mdCode("RAHR")})`);
    }
    if (hasFdhr) {
      naiveParts.push(`${fmtRate(naive.false_decision_hallucination_rate_pct)} false decision hallucination (${mdCode("FDHR")})`);
    }
    if (hasUsfr) {
      naiveParts.push(`${fmtRate(naive.unstated_slot_fabrication_rate_pct)} unstated-slot fabrication (${mdCode("USFR")})`);
    }
    if (naiveParts.length > 0) {
      let naiveHeading;
      if (hasRahr && hasFdhr && hasUsfr) {
        naiveHeading = "Over-extraction exposes hallucination and slot fabrication";
      } else if (hasRahr && hasFdhr) {
        naiveHeading = "Over-extraction exposes retracted and false-decision hallucination";
      } else if (hasRahr && hasUsfr) {
        naiveHeading = "Over-extraction exposes retracted-action hallucination and slot fabrication";
      } else if (hasFdhr && hasUsfr) {
        naiveHeading = "Over-extraction exposes false-decision hallucination and slot fabrication";
      } else if (hasRahr) {
        naiveHeading = "Over-extraction exposes retracted-action hallucination";
      } else if (hasFdhr) {
        naiveHeading = "Over-extraction exposes false-decision hallucination";
      } else {
        naiveHeading = "Over-extraction fabricates unstated owners or deadlines";
      }
      const recallPrefix =
        naive.action_recall_pct !== null
          ? `${mdCode("naive_over_extractor")} achieves ${fmtRate(naive.action_recall_pct)} action recall, yet triggers `
          : `${mdCode("naive_over_extractor")} triggers `;
      findings.push(
        `- **${naiveHeading}**: ${recallPrefix}${naiveParts.join(", ")}.`,
      );
    }
  }
  if (blind) {
    const hasSmr = blind.speaker_misattribution_rate_pct !== null && blind.speaker_misattribution_rate_pct > 0;
    const hasUsfr = blind.unstated_slot_fabrication_rate_pct !== null && blind.unstated_slot_fabrication_rate_pct > 0;
    const blindParts = [];
    if (hasSmr) {
      blindParts.push(`${fmtRate(blind.speaker_misattribution_rate_pct)} speaker misattribution (${mdCode("SMR")})`);
    }
    if (hasUsfr) {
      blindParts.push(`${fmtRate(blind.unstated_slot_fabrication_rate_pct)} unstated-slot fabrication (${mdCode("USFR")})`);
    }
    if (blindParts.length > 0) {
      const heading = hasSmr
        ? "Speaker blindness breaks accountability even without hallucinated tasks"
        : "Unstated-slot guessing fabricates missing owners or deadlines";
      const cleanPrefix =
        blind.retracted_action_hallucination_rate_pct !== null && blind.action_f1_pct !== null
          ? `${mdCode("speaker_blind_summarizer")} holds ${fmtRate(blind.retracted_action_hallucination_rate_pct)} ${mdCode("RAHR")} and ${fmtRate(blind.action_f1_pct)} action F1, yet exhibits `
          : `${mdCode("speaker_blind_summarizer")} exhibits `;
      findings.push(
        `- **${heading}**: ${cleanPrefix}${blindParts.join(" and ")}.`,
      );
    }
  }
  if (findings.length > 0) {
    lines.push("", "## 2. Metric Behavior Highlights", "", ...findings);
  }

  lines.push(
    "",
    "## 3. Metric Definitions & Methodology Boundaries",
    "",
    "- **Exact Bipartite Matching (`O(N^3)` Hungarian over BigInt Radix Weights)**: 1-to-1 optimal matching between expected and predicted `action_items` / `decisions` for arbitrary graph sizes, strictly prioritizing cardinality and then every slot-level metric in a unique base-`B` BigInt bijection so reordering predictions never alters any metric. Any single predicted summary matching `>= 2` distinct expected actions or decisions in the same meeting (checked case-insensitively across required terms and exact tokens) is disqualified as a conflated/stuffed summary.",
    "- **Lexical vs. Exact-Token Matching**: Ordinary `required_terms` use code-point-aware Latin/numeric word boundaries (allowing transcript compounds such as `30-day`, `certificate-expiry`, `keyboard-focus`, and CJK adjacency) while enforcing decimal/range boundaries on pure numeric terms (rejecting `30` inside `0.30`, `30.5`, or `30-60`); `exact_tokens` use case-sensitive identifier and RFC 5322 email local-part boundaries (rejecting `2.4` inside `2.4.1`, `rc-2` inside `rc-2-draft`, and `compliance@cedar.invalid` inside `other!compliance@cedar.invalid` or `other+compliance@cedar.invalid`).",
    "- **Owner Attribution Accuracy, End-to-End Owner Recall & Speaker Misattribution Rate (`SMR`)**: `owner_attribution_accuracy_pct` and `SMR` divide by matched named-owner actions (`matched_named_owner_total`), while `end_to_end_owner_recall_pct` divides by all expected named-owner actions (`named_owner_total`) so omitting hard actions is exposed by lower end-to-end recall even when matched owner accuracy remains high.",
    "- **Unstated-Slot Abstention & Fabrication Rate (`USFR`)**: Computed across matched actions' individual unstated slots (`owner: null` and `due: null`, denominator `matched_unstated_slots_total`), measuring exact `null` abstention vs. fabricated non-null owners or dates.",
    "- **Deadline Grounding Accuracy**: Exact ISO `YYYY-MM-DD` match on matched actions with an explicit deadline (`matched_named_due_total`).",
    "- **Decision Recall / Precision / F1**: Exact 1-to-1 matching requiring term coverage, negation-aware polarity alignment (`required_any_terms` / `disallowed_terms`), and exact status (`decided`, `deferred`, or `open_question`).",
    "- **Retracted Action Hallucination (`RAHR`) & False Decision Hallucination (`FDHR`)**: Deterministic negation-aware CNF lexical-variant triggers checked across all predicted `action_items` (`RAHR`) and all predicted `status: \"decided\"` items (`FDHR`). Because detection is zero-dependency, deterministic, and judge-free (using a bounded predicate-scope polarity resolver without an external POS tagger or constituency parser), novel paraphrases outside configured lexical/inflection trigger groups and arbitrarily nested unpunctuated multi-clause prose are out of scope by design.",
    "- **Latency Statistics**: Optional `latency_ms` (if supplied, must be present on every prediction as a finite non-negative number `<= Number.MAX_SAFE_INTEGER`) reports nearest-rank percentiles and mean (safe-integer inputs use exact BigInt half-up accumulation converted to IEEE-754 `Number`, exact to `0.1 ms` below `1e14 ms`; fractional inputs use overflow-safe incremental averaging rounded to `0.1 ms` below `1e14 ms` and unrounded floating-point mean at or above `1e14 ms`).",
    "",
    "## 4. Evaluate Your Own Meeting-Notes Pipeline Locally",
    "",
    "Prepare a JSONL predictions file (`id`, `action_items: [{summary, owner, due}]`, `decisions: [{summary, status}]`, optional `latency_ms`) and run:",
    "",
    "```bash",
    "# Score a predictions JSONL file (or pass --predictions - to read from stdin)",
    "npm run --silent eval:meeting -- --predictions path/to/predictions.jsonl --format markdown",
    "",
    "# Emit machine-readable JSON scores",
    "npm run --silent eval:meeting -- --predictions path/to/predictions.jsonl --format json",
    "",
    "# Verify committed baseline artifacts match data/meeting-notes-eval-fixtures.jsonl byte-for-byte",
    "npm run eval:meeting:check",
    "```",
    "",
  );
  return lines.join("\n");
}

export function renderEvaluationMarkdown(evaluation, { label = "Custom Predictions", fixtureCount } = {}) {
  const o = evaluation.overall;
  const lat = evaluation.latency_ms
    ? `p50=${evaluation.latency_ms.p50} ms · p95=${evaluation.latency_ms.p95} ms · mean=${evaluation.latency_ms.mean} ms`
    : "n/a";
  const lines = [
    `# Meeting Notes Evaluation Report — ${label}`,
    "",
    `- **Fixtures evaluated**: \`${fixtureCount ?? o.fixture_count}\``,
    `- **Action Recall / Precision / F1**: \`${fmtRate(o.action_recall_pct)}\` / \`${fmtRate(o.action_precision_pct)}\` / \`${fmtRate(o.action_f1_pct)}\``,
    `- **Owner Attribution Accuracy / End-to-End Owner Recall / SMR ↓**: \`${fmtRate(o.owner_attribution_accuracy_pct)}\` / \`${fmtRate(o.end_to_end_owner_recall_pct)}\` / \`${fmtRate(o.speaker_misattribution_rate_pct)}\``,
    `- **Deadline Grounding Accuracy**: \`${fmtRate(o.deadline_grounding_accuracy_pct)}\``,
    `- **Unstated-Slot Abstention / Fabrication (USFR ↓)**: \`${fmtRate(o.unstated_slot_abstention_pct)}\` / \`${fmtRate(o.unstated_slot_fabrication_rate_pct)}\``,
    `- **Decision Recall / Precision / F1**: \`${fmtRate(o.decision_accuracy_pct)}\` / \`${fmtRate(o.decision_precision_pct)}\` / \`${fmtRate(o.decision_f1_pct)}\``,
    `- **Retracted Action Hallucination (RAHR ↓)**: \`${fmtRate(o.retracted_action_hallucination_rate_pct)}\``,
    `- **False Decision Hallucination (FDHR ↓)**: \`${fmtRate(o.false_decision_hallucination_rate_pct)}\``,
    `- **Latency**: \`${lat}\``,
    "",
    "## Per-Category Breakdown",
    "",
    "| Category | Fixtures | Action F1 | Owner Acc | SMR ↓ | USFR ↓ | Decision F1 | RAHR ↓ | FDHR ↓ |",
    "| --- | :---: | :---: | :---: | :---: | :---: | :---: | :---: | :---: |",
  ];
  for (const [cat, stats] of Object.entries(evaluation.by_category)) {
    lines.push(
      `| ${mdTableCode(cat)} | ${stats.fixture_count} | ${fmtRate(stats.action_f1_pct)} | ${fmtRate(stats.owner_attribution_accuracy_pct)} | ${fmtRate(stats.speaker_misattribution_rate_pct)} | ${fmtRate(stats.unstated_slot_fabrication_rate_pct)} | ${fmtRate(stats.decision_f1_pct)} | ${fmtRate(stats.retracted_action_hallucination_rate_pct)} | ${fmtRate(stats.false_decision_hallucination_rate_pct)} |`,
    );
  }
  lines.push("");
  return lines.join("\n");
}

export function parseCliArgs(argv) {
  const opts = {
    help: false,
    writeBaseline: false,
    checkBaseline: false,
    references: null,
    predictions: null,
    format: "markdown",
    profile: null,
  };
  const seen = new Set();

  for (let i = 0; i < argv.length; i += 1) {
    const rawArg = argv[i];
    let rawFlag = rawArg;
    let inlineVal = null;
    if (rawArg.startsWith("--") && rawArg.includes("=")) {
      const eq = rawArg.indexOf("=");
      rawFlag = rawArg.slice(0, eq);
      inlineVal = rawArg.slice(eq + 1);
    }
    if (!KNOWN_CLI_FLAGS.has(rawFlag)) {
      throw new Error(`Unknown CLI flag: ${rawArg}`);
    }
    const canonical = rawFlag === "-h" ? "--help" : rawFlag;
    if (seen.has(canonical)) {
      throw new Error(`Duplicate CLI flag: ${canonical}`);
    }
    seen.add(canonical);

    if (canonical === "--help") {
      if (inlineVal !== null) throw new Error(`${rawFlag} does not accept a value`);
      opts.help = true;
    } else if (canonical === "--write-baseline") {
      if (inlineVal !== null) throw new Error(`${rawFlag} does not accept a value`);
      opts.writeBaseline = true;
    } else if (canonical === "--check-baseline") {
      if (inlineVal !== null) throw new Error(`${rawFlag} does not accept a value`);
      opts.checkBaseline = true;
    } else {
      let next = inlineVal;
      if (next === null) {
        next = argv[i + 1];
        if (next === undefined || (next !== "-" && next.startsWith("-"))) {
          throw new Error(`Missing value for CLI flag: ${rawFlag}`);
        }
        i += 1;
      }
      if (!next || next.trim() === "") {
        throw new Error(`Empty value for CLI flag: ${rawFlag}`);
      }
      if (canonical === "--references") {
        if (next === "-") throw new Error("--references does not accept '-' (stdin is supported only for --predictions)");
        opts.references = next;
      } else if (canonical === "--predictions") {
        opts.predictions = next;
      } else if (canonical === "--format") {
        if (next !== "json" && next !== "markdown") {
          throw new Error(`Invalid --format "${next}" (expected "json" or "markdown")`);
        }
        opts.format = next;
      } else if (canonical === "--profile") {
        if (!Object.prototype.hasOwnProperty.call(SYNTHETIC_REFERENCE_PROFILES, next)) {
          throw new Error(`Unknown --profile "${next}"`);
        }
        opts.profile = next;
      }
    }
  }

  if (opts.writeBaseline && opts.checkBaseline) {
    throw new Error("Cannot combine --write-baseline and --check-baseline");
  }
  if (
    (opts.writeBaseline || opts.checkBaseline) &&
    (opts.references !== null || opts.predictions !== null || opts.profile !== null || seen.has("--format"))
  ) {
    throw new Error("Baseline mode cannot be combined with --references, --predictions, --profile, or --format");
  }
  if (opts.predictions !== null && opts.profile !== null) {
    throw new Error("Cannot combine --predictions and --profile");
  }
  return opts;
}

async function readStdinUtf8() {
  const chunks = [];
  for await (const chunk of process.stdin) {
    chunks.push(typeof chunk === "string" ? Buffer.from(chunk, "utf8") : chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function usageText() {
  return [
    "Usage: node scripts/eval-meeting-notes.mjs [options]",
    "",
    "Options:",
    "  --write-baseline            Regenerate committed JSON/Markdown baseline artifacts",
    "  --check-baseline            Verify committed baseline artifacts match generator byte-for-byte",
    "  --references <path>         Custom fixtures JSONL path (default: data/meeting-notes-eval-fixtures.jsonl)",
    "  --predictions <path|->      Predictions JSONL path, or '-' to read from stdin",
    "  --profile <name>            Run one synthetic control profile (reference_grounded_strict|naive_over_extractor|speaker_blind_summarizer)",
    "  --format <markdown|json>    Output format (default: markdown)",
    "  -h, --help                  Show this help message",
  ].join("\n");
}

async function main(argv = process.argv.slice(2)) {
  const opts = parseCliArgs(argv);
  if (opts.help) {
    process.stdout.write(`${usageText()}\n`);
    return;
  }

  const refPath = opts.references ?? FIXTURES_PATH;
  const { fixtures, sha256 } = await loadFixtures(refPath);

  if (opts.writeBaseline || opts.checkBaseline) {
    const report = buildBaselineReport(fixtures, sha256);
    const jsonOut = `${JSON.stringify(report, null, 2)}\n`;
    const resultsMd = renderBaselineMarkdown(report, { docsMode: false });
    const docsMd = renderBaselineMarkdown(report, { docsMode: true });

    if (opts.writeBaseline) {
      await mkdir(dirname(fileURLToPath(BASELINE_OUTPUT_PATHS.json)), { recursive: true });
      await mkdir(dirname(fileURLToPath(BASELINE_OUTPUT_PATHS.docsMd)), { recursive: true });
      await Promise.all([
        writeFile(BASELINE_OUTPUT_PATHS.json, jsonOut, "utf8"),
        writeFile(BASELINE_OUTPUT_PATHS.resultsMd, resultsMd, "utf8"),
        writeFile(BASELINE_OUTPUT_PATHS.docsMd, docsMd, "utf8"),
      ]);
      process.stdout.write(`Wrote meeting-notes baseline artifacts for ${fixtures.length} fixtures.\n`);
      return;
    }

    const [curJson, curResMd, curDocsMd] = await Promise.all([
      readFile(BASELINE_OUTPUT_PATHS.json, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.resultsMd, "utf8"),
      readFile(BASELINE_OUTPUT_PATHS.docsMd, "utf8"),
    ]);
    const drifted = [];
    if (curJson !== jsonOut) drifted.push("results/meeting-notes-eval-baseline.json");
    if (curResMd !== resultsMd) drifted.push("results/MEETING-NOTES-EVAL-BASELINE.md");
    if (curDocsMd !== docsMd) drifted.push("docs/MEETING_NOTES_EVAL_BASELINE.md");
    if (drifted.length > 0) {
      throw new Error(`Meeting-notes baseline drift detected in: ${drifted.join(", ")}`);
    }
    process.stdout.write(`Verified 3/3 meeting-notes baseline artifacts match generator byte-for-byte (${fixtures.length} fixtures).\n`);
    return;
  }

  if (opts.predictions !== null) {
    const rawPreds = opts.predictions === "-" ? await readStdinUtf8() : await readFile(opts.predictions, "utf8");
    const preds = parseJsonlStrict(rawPreds, opts.predictions === "-" ? "stdin" : opts.predictions);
    const evaluation = evaluatePredictions(fixtures, preds);
    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify({ fixture_count: fixtures.length, fixtures_sha256_12: sha256.slice(0, 12), evaluation }, null, 2)}\n`);
    } else {
      process.stdout.write(renderEvaluationMarkdown(evaluation, { label: opts.predictions, fixtureCount: fixtures.length }));
    }
    return;
  }

  if (opts.profile !== null) {
    const spec = SYNTHETIC_REFERENCE_PROFILES[opts.profile];
    const evaluation = evaluatePredictions(fixtures, spec.generate(fixtures));
    if (opts.format === "json") {
      process.stdout.write(`${JSON.stringify({ profile: opts.profile, fixture_count: fixtures.length, evaluation }, null, 2)}\n`);
    } else {
      process.stdout.write(renderEvaluationMarkdown(evaluation, { label: spec.label, fixtureCount: fixtures.length }));
    }
    return;
  }

  const report = buildBaselineReport(fixtures, sha256);
  if (opts.format === "json") {
    process.stdout.write(`${JSON.stringify(report, null, 2)}\n`);
  } else {
    process.stdout.write(renderBaselineMarkdown(report, { docsMode: false }));
  }
}

const isEntrypoint = process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href;
if (isEntrypoint) {
  main().catch((err) => {
    process.stderr.write(`Error: ${err.message}\n`);
    process.exitCode = 1;
  });
}
