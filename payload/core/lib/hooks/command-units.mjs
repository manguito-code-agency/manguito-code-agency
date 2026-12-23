const MAX_DEPTH = 5;
const BLANK = /[ \t\r]/;
const DIGITS = /^\d+$/;
const ESCAPABLE = new Set(['"', "'", "\\", "$", "`", " ", "\t", ";", "&", "|"]);
const REDIRECTS = [
  "&>>",
  "<<<",
  "<<-",
  ">>",
  ">&",
  ">|",
  "<<",
  "<>",
  "<&",
  "&>",
  ">",
  "<",
];

function newStage() {
  return { words: [], redirects: [], bodies: [], live: false };
}

function reader(source, units) {
  let at = 0;
  let broken = false;

  function quotedEnd(quote) {
    const end = source.indexOf(quote, at);
    if (end === -1) broken = true;
    const stop = end === -1 ? source.length : end;
    const text = source.slice(at, stop);
    at = stop + 1;
    return text.replaceAll("\\", "/");
  }

  function escaped() {
    const next = source[at + 1];
    if (ESCAPABLE.has(next)) {
      at += 2;
      return next;
    }
    at += 1;
    return "/";
  }

  function substitution(opening, closer, depth) {
    const start = at;
    at += opening;
    if (depth >= MAX_DEPTH) {
      broken = true;
      at = source.length;
    } else read(closer, depth + 1);
    return source.slice(start, at);
  }

  function doubleQuoted(depth) {
    let text = "";
    while (at < source.length) {
      const char = source[at];
      if (char === '"') {
        at += 1;
        return text;
      }
      if (char === "\\") text += escaped();
      else if (char === "$" && source[at + 1] === "(") {
        text += substitution(2, ")", depth);
      } else if (char === "`") text += substitution(1, "`", depth);
      else {
        text += char;
        at += 1;
      }
    }
    broken = true;
    return text;
  }

  function heredocBody(delimiter, strip) {
    const lines = [];
    while (at < source.length) {
      const newline = source.indexOf("\n", at);
      const stop = newline === -1 ? source.length : newline;
      const line = source.slice(at, stop);
      at = stop + 1;
      if ((strip ? line.trimStart() : line).trimEnd() === delimiter) {
        return lines.join("\n");
      }
      lines.push(line);
    }
    broken = true;
    return lines.join("\n");
  }

  function read(closer, depth) {
    let stages = [newStage()];
    let word = null;
    let quoted = false;
    let redirect = null;
    let heredocs = [];

    const stage = () => stages.at(-1);
    const add = (text) => {
      word = (word ?? "") + text;
    };
    const endWord = () => {
      if (word === null) return;
      if (redirect === null) stage().words.push(word);
      else if (redirect === "<<" || redirect === "<<-") {
        heredocs.push({
          delimiter: word,
          strip: redirect === "<<-",
          live: !quoted,
          stage: stage(),
        });
      } else if (redirect === "<<<") stage().bodies.push(word);
      else stage().redirects.push({ op: redirect, target: word });
      redirect = null;
      word = null;
      quoted = false;
    };
    const endUnit = () => {
      endWord();
      const used = stages.some(
        (one) => one.words.length > 0 || one.redirects.length > 0,
      );
      if (used) units.push({ stages });
      stages = [newStage()];
    };

    while (at < source.length) {
      const char = source[at];
      const next = source[at + 1];
      if (char === closer) {
        at += 1;
        endUnit();
        return;
      }
      if (BLANK.test(char)) {
        endWord();
        at += 1;
      } else if (char === "\n") {
        endWord();
        at += 1;
        for (const doc of heredocs) {
          const body = heredocBody(doc.delimiter, doc.strip);
          doc.stage.bodies.push(body);
          if (doc.live && (body.includes("$(") || body.includes("`"))) {
            doc.stage.live = true;
          }
        }
        if (heredocs.length === 0 && stages.length > 1) {
          if (stage().words.length === 0) continue;
        }
        heredocs = [];
        endUnit();
      } else if (char === "#" && word === null) {
        const newline = source.indexOf("\n", at);
        at = newline === -1 ? source.length : newline;
      } else if (char === "'") {
        at += 1;
        quoted = true;
        add(quotedEnd("'"));
      } else if (char === '"') {
        at += 1;
        quoted = true;
        add(doubleQuoted(depth));
      } else if (char === "\\") {
        quoted = true;
        add(escaped());
      } else if (char === "$" && next === "(") {
        add(substitution(2, ")", depth));
      } else if (char === "`") {
        add(substitution(1, "`", depth));
      } else if ((char === "<" || char === ">") && next === "(") {
        add(substitution(2, ")", depth));
      } else if (
        char === ">" ||
        char === "<" ||
        (char === "&" && next === ">")
      ) {
        if (word !== null && DIGITS.test(word)) word = null;
        endWord();
        redirect = REDIRECTS.find((op) => source.startsWith(op, at));
        at += redirect.length;
      } else if (char === "|" && next !== "|") {
        endWord();
        stages.push(newStage());
        at += next === "&" ? 2 : 1;
      } else if (
        char === ";" ||
        char === "&" ||
        char === "|" ||
        char === "(" ||
        char === ")" ||
        ((char === "{" || char === "}") &&
          word === null &&
          (next === undefined || /[\s;|&)]/.test(next)))
      ) {
        endUnit();
        at += char === "|" ? 2 : 1;
      } else {
        add(char);
        at += 1;
      }
    }
    if (closer !== null) broken = true;
    endUnit();
  }

  return () => {
    read(null, 0);
    return broken;
  };
}

export function commandUnits(command) {
  const units = [];
  const source = command.replace(/(?:\\|(?<=[ \t])[`^])\r?\n/g, "");
  const broken = reader(source, units)();
  return { units, broken };
}
