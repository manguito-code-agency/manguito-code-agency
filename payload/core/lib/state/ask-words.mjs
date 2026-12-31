import { findMemorySecret } from "../hooks/secrets.mjs";
import { HIDDEN } from "../printable.mjs";

export const NOTE_ONLY = ["handoff", "cost", "park", "stop"];
export const RECORDED = ["checkpoint", "push", "ship", "draft", "send"];
export const INTENTS = [...NOTE_ONLY, ...RECORDED];
const PHRASED = ["checkpoint", "draft", "ship"];

export const MAX_PART_CHARS = 200;
const MAX_SCAN_CHARS = 200_000;
const HEAD_CHARS = 3000;
const TAIL_CHARS = 1000;
const MAX_TAGS = 200;
const MAX_PARTS = 8;
const MAX_CLAUSE_CHARS = 1000;
const PASTE_LINES = 8;
const PASTE_EDGE = 2;
const MAX_EXTRA_PHRASES = 20;
const MAX_PHRASE_WORDS = 6;
const MAX_WORD_CHARS = 32;
const WITHHELD = "(line withheld: looks like a secret)";
const ALSO_NO = "(you also wrote no)";
const MARKED_AS = {
  checkpoint: "commit",
  push: "push",
  ship: "ship",
  draft: "draft",
  send: "tracker",
};
const HIDDEN_ALL = new RegExp(HIDDEN, "gu");
const OWN_SECRETS = [
  /\bglpat-[A-Za-z0-9_-]{20,}/,
  /\bnpm_[A-Za-z0-9]{36,}/,
  /\bsk-[A-Za-z0-9_-]{20,}/,
  /\b(?:password|passwd|contrase[nñ]a)\s*[:=]\s*\S{4,}/iu,
  /\b(?:password|passwd|contrase[nñ]a)\s+(?:(?:is|es)\s+)?(?=\S*\d)\S{6,}/iu,
];

const INVISIBLE = /[\u00ad\u200b-\u200d\u2060\ufeff]/gu;
const WORD_SPLIT = /[\s,;\u2026]+/u;
const WORD_CHAR = /[\p{L}\p{N}']/u;
const AGENT_TEXT =
  /<\/?(?:agent-message|teammate-message|cross-session-message|task-notification|system_message)\b/i;
const NOT_TYPED = /^\s*\[artifact comment/i;
const OPEN_TAG = /<([a-z][a-z0-9_:-]*)(\s(?:"[^"]*"|[^<>"])*)?>/gi;
const PASTED = /^pasted[_-](?:content|text)$/i;
const PASTE_ID = /\sid="([^"]*)"/;
const FENCE_LINE = /^ {0,3}(?:(`{3,})[^`]*$|(~{3,}))/;
const QUOTED = /"[^"]*"|`[^`]*`|“[^”]*”|«[^»]*»/g;
const SENTENCE_BREAK = /(?<=[.!?\u2026;])\s+/u;
const PIECE_BREAK = /(?<=,)\s+|\s+(?=(?:but|pero|sino)\s)/iu;
const CLAUSE_BREAK =
  /[,:.!?;\u2026()\u2014\u2013]+|\s-\s|(?<![\p{L}'])(?:but|pero|sino)(?![\p{L}'])/iu;

const word = (source, flags) =>
  new RegExp(`(?<![^ ])(?:${source})(?![^ ])`, flags);
const whole = (source) => new RegExp(`^(?:${source})$`);
const opens = (source) => new RegExp(`^(?:${source})(?![^ ])`);

const IT = "(?:it|this|that|them|these|those|all|everything)";
const ESO = "(?:esto|eso|todo|los cambios|el progreso|mi progreso)";
const NOT_ONLINE =
  "(?! (?:back|(?:to|a|al) (?!(?:the )?(?:git\\w*|origin|main|remote|repo|prod\\w*|live)(?![^ ]))))";
const AFTER_NO = "(?<=(?:don't|dont|not|never|no|no l[oa]s?) )";
const NO_MORE =
  "(?: (?:it|this|that|them|anything|everything|all|nada))?(?= (?:yet|now|today|please|pls|for now|until|till|before|todavia|aun|ahora)(?![^ ])|$)";
const SOON = "now|please|pls|live|out";
const GIT_PLACE = "git\\w*|origin|main|remote|repo|prod\\w*";
const PUBLISH = [
  `${AFTER_NO}(?:publish|release|deploy|upload|launch|send|publiques|lances|despliegues|liberes|mandes|envies)${NO_MORE}`,
  `(?:publish|release|relase|deploy|upload|land) ${IT}${NOT_ONLINE}`,
  `(?:launch|send) ${IT}(?= (?:${SOON}|to (?:the )?(?:${GIT_PLACE}))(?![^ ])|$)`,
  "(?:publish|release|deploy) v?\\d[\\d.]*",
  "(?:u|you|we|i|and|then|ok|okay|good|now|lets|let's|please|pls|go) (?:can |could |just |should )?(?:publish|release|deploy|upload|launch)(?= (?:now|please|pls)|$)",
  "^(?:publish|release|deploy|upload)(?= (?:now|please|pls)$|$)",
  `(?:get|put) ${IT} (?:out|live|online|up(?! to)|(?:up )?(?:on|to|in) git\\w*)`,
  `make ${IT} live|go(?:es)? live`,
  `(?:publica|lanza|despliega|libera|manda|envia)(?:lo|la|los|las| ${ESO})${NOT_ONLINE}`,
].join("|");
const SAVE = [
  `${AFTER_NO}(?:save|guardes)${NO_MORE}`,
  `save ${IT}(?= (?:locally|now|please|pls|for now|so far)|$)`,
  "save (?:my |the |our )?(?:progress|changes|work)(?! (?:button|dialog|modal|link|icon))|save ?points?",
  `guarda(?:lo|la|los|las| ${ESO})`,
].join("|");

const VOCABULARY = {
  checkpoint: `com+it\\w*|com+ti\\w*|coomit\\w*|comite\\w*|check ?point\\w*|${SAVE}`,
  push: `push\\w*|(?:psuh|puhs|phus|pussh|oush)\\w*|sub(?:e|es|a|as|an|o|i|ir|imos|amos)(?:lo|la|los|las)?|${PUBLISH}`,
  ship: "ship\\w*|(?:shp|sihp|hsip|shpi|shiip|shhip)(?:it)?|prs?|(?<=(?:a|the|my|this|open|make) )mrs?|(?:pull|merge) requests?",
  draft:
    "draft\\w*|(?:darft|drfat|dratf)\\w*|wip(?= (?:[pm]rs?|draft|pull|merge)(?![^ ]))|borrador\\w*",
  send: "issues?|tickets?|tracker|linear",
};

const HARMLESS = word(
  "not only|no (?:problem|worries|rush|need to ask|bugs|typos|hay|pasa|falla|(?:te )?olvides|puedes|podrias)|(?:don't|dont|do not) (?:forget|wait|care|mind)|(?:can't|cant) wait|why (?:not|don't)|(?:can't|cant|couldn't|won't|wouldn't) (?:you|we|u)|stop asking|ya no falla",
  "g",
);
const NEGATOR = word(
  "don't|dont|not|no|never|nunca|sin|without|stop|hold|held|skip|cancel|wait|avoid|refrain|leave|didn't|haven't|hasn't|isn't|shouldn't|mustn't|cannot|can't|cant|won't|nobody|nothing|neither|ni|tampoco|jamas|espera|esperate|deja|who told|did i ask|quien te|before|antes de",
);
const REFUSED_AFTER = opens(
  "(?:(?:it|this|esto|lo) )?(?:nothing|no$|not yet|later|tomorrow|luego|manana|is not|isn't|not approved|denied)",
);
const REFUSED_ANYWHERE = word(
  "myself|to me|on me|yo (?:lo|hago|hare|subo)|only after|can wait|para manana|solo despues",
);
const HOLDS = word(
  "no|not|nope|nah|don't|dont|never|wait|hold|held|stop|yet|later|tomorrow|without|before|after|until|unless|cancel|skip|leave|first|only|myself|refrain|didn't|shouldn't|mustn't|can't|cant|won't|isn't|haven't|nunca|espera\\w*|todavia|aun|sin|luego|manana|antes|hasta",
);
const NO_LEAD = "(?:(?:no|ok|actually|hmm|oh|mejor|bueno|but|and|y) )*";
const BARE_NO = whole(
  `${NO_LEAD}(?:no|nope|nah|not yet|not now|wait|hold on|hold off|stop|never ?mind|cancel(?: that)?|scratch that|(?:just )?kidding|jk|or not|don't|dont|do not|let's not|lets not|(?:nah )?leave it(?: local| there| for now| as is)*|forget it|nvm|abort|hang on|i changed my mind|actually let me (?:test|check|try) it(?: first)?|let me (?:test|check|try) it first|(?:i'll|i will) do it(?: myself| later)?|on second thought|no thanks|no thank you|espera|esperate|todavia no|aun no|no todavia|mejor no|olvidalo|olvida eso|cancela(?: todo)?|ni se te ocurra|para|frena|dejalo asi|(?:ya )?(?:yo )?lo hago(?: yo)?|you also wrote no|ya no|ahora no|no gracias)(?: (?:please|yet|actually|por favor|for now))?`,
);
const WAITING = opens(`${NO_LEAD}(?:wait|hold|espera|esperate)`);
const WAITS_FOR = opens(
  `${NO_LEAD}(?:wait|hold|espera|esperate)(?: on| off)? (?:for|until|till|a que|hasta)`,
);
const PLAIN_ACTION = word(
  "(?:commit|comite|checkpoint|push|ship|draft|borrador|sub[eao])\\w*|prs?|pull requests?",
);
const YES_WORD =
  "yes|yeah|yep|sure|ok|okay|alright|si|claro|vale|dale|good|perfect|great|bueno|listo|please|por favor|do it|go ahead|go|send it|hazlo|adelante";
const BARE_YES = whole(`(?:(?:${YES_WORD})(?: |$))+`);
const YES_LEAD = opens(`${YES_WORD}|looks good`);
const FILLER = whole(
  "(?:(?:thanks|thank you|thx|please|pls|por favor|gracias|sorry|perdon|bro|man|ok|okay)(?: |$))+",
);
const ASKING = opens(
  "(?:(?:so|and|y|ok) )?(?:what|how(?! about)|why(?! (?:not|don't))|did|does|is|are|was|should|can you explain|tell me what|que (?:hace|es)|como(?! (?:draft|borrador))|explica|explain|ya (?:hiciste|subiste))",
);

export function tokens(text) {
  const words = [];
  for (const raw of text.split(WORD_SPLIT)) {
    let start = 0;
    let end = raw.length;
    while (start < end && !WORD_CHAR.test(raw[start])) start += 1;
    while (end > start && !WORD_CHAR.test(raw[end - 1])) end -= 1;
    if (end > start) words.push(raw.slice(start, end));
  }
  return words;
}

export function foldText(text) {
  return text
    .replace(INVISIBLE, "")
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[\u2018\u2019]/g, "'");
}

const plain = (text) => tokens(foldText(text)).join(" ");

function escaped(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function phraseSources(phrases) {
  if (!Array.isArray(phrases)) return [];
  return phrases.slice(0, MAX_EXTRA_PHRASES).flatMap((phrase) => {
    const words =
      typeof phrase === "string" ? tokens(foldText(phrase)) : Array.of();
    const fits =
      words.length > 0 &&
      words.length <= MAX_PHRASE_WORDS &&
      words.every((one) => one.length <= MAX_WORD_CHARS);
    return fits ? [words.map(escaped).join(" ")] : [];
  });
}

function patterns(extra) {
  return RECORDED.map((action) => {
    const own = PHRASED.includes(action) ? phraseSources(extra?.[action]) : [];
    return [action, word([VOCABULARY[action], ...own].join("|"), "g")];
  });
}

function mentions(clause, table) {
  return table.flatMap(([action, pattern]) =>
    Array.from(clause.matchAll(pattern), (match) => ({
      action,
      before: clause.slice(0, match.index).trim(),
      after: clause.slice(match.index + match[0].length).trim(),
    })),
  );
}

const harmless = (clause) =>
  clause.replace(HARMLESS, " ").replace(/\s+/g, " ").trim();

function isRefused({ before, after }, clause) {
  return (
    NEGATOR.test(before) ||
    REFUSED_AFTER.test(after) ||
    REFUSED_ANYWHERE.test(clause)
  );
}

export function actionsIn(text, extra = null) {
  const table = patterns(extra);
  const found = mentions(plain(text.replace(/\/mca-/g, " ")), table);
  return [...new Set(found.map((one) => one.action))];
}

export function holdsBack(text) {
  return HOLDS.test(harmless(plain(text)));
}

export function isBareYes(text) {
  return BARE_YES.test(plain(text));
}

export function startsWithYes(text) {
  return YES_LEAD.test(plain(text));
}

export function isBareNo(text) {
  return BARE_NO.test(plain(text));
}

export function isAsking(text) {
  return ASKING.test(plain(text));
}

function slashAction(line) {
  if (/^\/mca-(?:issues send|issue new)(?!\S)/.test(line)) return "send";
  const found = /^\/mca-([a-z]+)(?!\S)/.exec(line);
  return found !== null && RECORDED.includes(found[1]) ? found[1] : null;
}

function readClause(clause, table) {
  const cleaned = harmless(clause);
  const waits = WAITS_FOR.test(cleaned) && !PLAIN_ACTION.test(cleaned);
  if (waits || BARE_NO.test(cleaned)) return { yes: [], no: [], all: true };
  const found = mentions(cleaned, table);
  if (found.length === 0) {
    return { yes: [], no: [], all: WAITING.test(cleaned) };
  }
  const refused = found.filter((one) => isRefused(one, cleaned));
  const wanted = ASKING.test(clause)
    ? []
    : found.filter((one) => !refused.includes(one));
  return {
    yes: wanted.map((one) => one.action),
    no: refused.map((one) => one.action),
    all: false,
  };
}

const clausesOf = (line) =>
  line
    .replace(/\/mca-(?=[a-z])/g, "")
    .split(CLAUSE_BREAK)
    .map((clause) =>
      plain(clause.replace(/\s+/g, " ").slice(0, MAX_CLAUSE_CHARS)),
    )
    .filter(Boolean);

function endsInNo(lines, table) {
  const last = lines
    .flatMap(clausesOf)
    .findLast((clause) => !FILLER.test(clause));
  return last !== undefined && readClause(last, table).all;
}

export function readPart(part, extra = null) {
  const line = part.trim();
  if (line.startsWith("/")) {
    const action = slashAction(line);
    return action === null ? [] : [{ yes: [action], no: [], all: false }];
  }
  const table = patterns(extra);
  return clausesOf(line).map((clause) => readClause(clause, table));
}

function dropTagged(text, lost) {
  let kept = "";
  let from = 0;
  let seen = 0;
  const opener = new RegExp(OPEN_TAG);
  for (let found = opener.exec(text); found; found = opener.exec(text)) {
    seen += 1;
    if (seen > MAX_TAGS) return `${kept}${text.slice(from, found.index)}`;
    const [, name, attributes = ""] = found;
    const id = PASTE_ID.exec(attributes)?.[1];
    const pasted = PASTED.test(name);
    const close =
      pasted && id !== undefined ? `</${name} id="${id}">` : `</${name}>`;
    const end = pasted
      ? text.indexOf(close, opener.lastIndex)
      : text.lastIndexOf(close);
    const closed = end >= opener.lastIndex;
    const wraps =
      /[-_:]/.test(name) || text.slice(0, found.index).trim() === "";
    if (!closed && !wraps) continue;
    if (!closed) lost.push(text.slice(found.index));
    kept += `${text.slice(from, found.index)}\n`;
    from = closed ? end + close.length : text.length;
    opener.lastIndex = from;
  }
  return kept + text.slice(from);
}

function dropPasted(text) {
  let kept = "";
  let from = 0;
  const openers = /<pasted_content( id="[^"<>]*")>/g;
  for (const found of Array.from(text.matchAll(openers)).slice(0, MAX_TAGS)) {
    if (found.index < from) continue;
    const close = `</pasted_content${found[1]}>`;
    const end = text.indexOf(close, found.index);
    if (end < 0) continue;
    kept += `${text.slice(from, found.index)}\n`;
    from = end + close.length;
  }
  return kept + text.slice(from);
}

function dropFenced(text, lost) {
  const kept = [];
  let held = [];
  let fence = "";
  for (const line of text.split("\n")) {
    const found = FENCE_LINE.exec(line);
    const mark = found === null ? "" : (found[1] ?? found[2]);
    if (fence === "") {
      if (mark === "") kept.push(line);
      else fence = mark;
    } else if (mark.startsWith(fence[0]) && mark.length >= fence.length) {
      fence = "";
      held = [];
    } else {
      held.push(line);
    }
  }
  lost.push(held.join("\n"));
  return kept.join("\n");
}

export function bounded(text, lost = []) {
  if (text.length <= HEAD_CHARS + TAIL_CHARS) return text;
  lost.push(text.slice(HEAD_CHARS, -TAIL_CHARS));
  return `${text.slice(0, HEAD_CHARS)}\n${text.slice(-TAIL_CHARS)}`;
}

function ownLines(message) {
  const all = String(message ?? "").slice(0, MAX_SCAN_CHARS);
  if (AGENT_TEXT.test(all) || NOT_TYPED.test(all)) return null;
  const lost = [];
  const typed = dropTagged(dropFenced(dropPasted(all), lost), lost);
  const lines = bounded(typed, lost)
    .replace(QUOTED, " ")
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line !== "" && !line.startsWith(">"));
  return { lines, lost };
}

function chunks(sentence) {
  if (sentence.length <= MAX_PART_CHARS) return [sentence];
  const made = [""];
  for (const clause of sentence.split(PIECE_BREAK)) {
    const fits = clause.length <= MAX_PART_CHARS;
    for (const one of fits ? [clause] : clause.split(/\s+/)) {
      const joined = `${made.at(-1)} ${one}`.trim();
      if (joined.length <= MAX_PART_CHARS) made[made.length - 1] = joined;
      else made.push(one.slice(0, MAX_PART_CHARS));
    }
  }
  return made.filter(Boolean);
}

function hasSecret(text) {
  return (
    findMemorySecret(text) !== null ||
    OWN_SECRETS.some((pattern) => pattern.test(text))
  );
}

export function redact(text) {
  const clean = String(text ?? "").replace(HIDDEN_ALL, "");
  if (!hasSecret(clean)) return clean;
  const safe = clean
    .split(SENTENCE_BREAK)
    .flatMap((one) => one.split(/(?<=,)\s+/))
    .map((one) => (hasSecret(one) ? WITHHELD : one))
    .join(" ");
  return hasSecret(safe) ? WITHHELD : safe;
}

export function pieces(line) {
  return line.startsWith("/")
    ? [line]
    : line.split(SENTENCE_BREAK).flatMap(chunks);
}

function markers(texts, table, extra) {
  const lines = texts.map((text) => text.split("\n"));
  const refused = lines
    .flat()
    .flatMap(pieces)
    .flatMap((part) => readPart(part, extra))
    .flatMap((clause) => clause.no);
  const stopped = lines.some((one) => endsInNo(one, table));
  return [
    ...[...new Set(refused)].map(
      (action) => `(you also wrote a no about ${MARKED_AS[action]})`,
    ),
    ...(stopped ? [ALSO_NO] : []),
  ];
}

const namesAction = (part, table) =>
  mentions(plain(part.replace(/\/mca-/g, " ")), table).length > 0;

function trimmed(parts, table) {
  if (parts.length <= MAX_PARTS) return { kept: parts, dropped: [] };
  const from = parts.length - MAX_PARTS;
  const named = parts.findLastIndex((part) => namesAction(part, table));
  const cut = named >= 0 && named < from ? from + 1 : from;
  const kept = parts.slice(cut);
  if (cut > from) kept.unshift(parts[named]);
  const dropped = parts.slice(0, cut).filter((_, at) => at !== named);
  return { kept, dropped };
}

export function storedParts(parts, extra = null) {
  const table = patterns(extra);
  const { kept, dropped } = trimmed(parts, table);
  return [
    ...markers(dropped, table, extra),
    ...kept.flatMap((part) => {
      const safe = redact(part);
      const lost = safe.includes(WITHHELD) ? markers([part], table, extra) : [];
      return [safe.slice(0, MAX_PART_CHARS), ...lost];
    }),
  ];
}

export function isRelevant(part, extra = null) {
  if (part.startsWith("/")) return slashAction(part) !== null;
  return holdsBack(part) || readPart(part, extra).some((clause) => clause.all);
}

export function ownerParts(message, extra = null) {
  const own = ownLines(message);
  if (own === null) return null;
  const { lines, lost } = own;
  const table = patterns(extra);
  const gone = markers(lost, table, extra);
  const whole = lines.join(" ");
  if (gone.length === 0 && isBareYes(whole)) {
    return { parts: [redact(whole).slice(0, MAX_PART_CHARS)], open: false };
  }
  const long = lines.length >= PASTE_LINES;
  const relevant = lines.flatMap((line, at) => {
    const edge = !long || at < PASTE_EDGE || at >= lines.length - PASTE_EDGE;
    return pieces(line).filter(
      (part) =>
        isRelevant(part, extra) ||
        (edge && !part.startsWith("/") && namesAction(part, table)),
    );
  });
  const parts = [...storedParts(relevant, extra), ...gone];
  return { parts, open: !gone.includes(ALSO_NO) && !endsInNo(lines, table) };
}
