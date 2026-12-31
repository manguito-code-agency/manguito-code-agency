import {
  actionsIn,
  bounded,
  holdsBack,
  isAsking,
  isBareNo,
  isRelevant,
  MAX_PART_CHARS,
  pieces,
  readPart,
  redact,
  startsWithYes,
  storedParts,
} from "./ask-words.mjs";

const MAX_QUESTIONS = 4;
const RECOMMENDED = /\((?:recommended|recomendad[oa])\)\s*$/i;

function textOf(value) {
  return typeof value === "string"
    ? bounded(value).replace(RECOMMENDED, "").trim()
    : "";
}

const worthKeeping = (text, extra) =>
  text
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean)
    .flatMap(pieces)
    .filter(
      (part, at) =>
        at === 0 ||
        isRelevant(part, extra) ||
        actionsIn(part, extra).length > 0,
    );

function entryFor(one, response, extra) {
  const question = textOf(one?.question);
  if (question === "") return [];
  const answer = textOf(response.answers?.[one.question]);
  if (answer === "") return [];
  const note = textOf(response.annotations?.[one.question]?.notes);
  const said = [answer, note].filter(Boolean);
  const named = actionsIn(said.join(". "), extra);
  if (named.length === 0 && actionsIn(question, extra).length === 0) return [];
  const parts = said.flatMap((text) => worthKeeping(text, extra));
  const q = redact(question).slice(-MAX_PART_CHARS);
  return [{ q, parts: storedParts(parts, extra) }];
}

export function answerEntries(response, extra = null) {
  if (!Array.isArray(response?.questions)) return [];
  return response.questions
    .slice(0, MAX_QUESTIONS)
    .flatMap((one) => entryFor(one, response, extra));
}

export function readAnswer({ q, parts }, extra = null) {
  const own = actionsIn(parts.join(". "), extra);
  const about = actionsIn(q, extra);
  if (parts.some((part) => holdsBack(part) || isBareNo(part))) {
    return { yes: [], no: own.length > 0 ? own : about, all: false };
  }
  if (isAsking(parts[0])) return { yes: [], no: [], all: false };
  if (own.length > 0) return { yes: own, no: [], all: false };
  if (!startsWithYes(parts[0])) return { yes: [], no: [], all: false };
  const no = readPart(q, extra).flatMap((clause) => clause.no);
  return { yes: about.filter((one) => !no.includes(one)), no, all: false };
}
