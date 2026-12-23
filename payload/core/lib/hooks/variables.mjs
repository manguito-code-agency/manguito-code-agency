import {
  LITERAL,
  MAX_VALUE_CHARS,
  PLAIN_VALUES,
  SPECIAL_NAME,
  expandRefs,
} from "./heredoc.mjs";

const ASSIGNS = /(?:^|[\s;&|({])[A-Za-z_]\w*=/;
const ASSIGNMENT = /^([A-Za-z_]\w*)=(.*)$/s;
const WORDS = /(?:'[^']*'?|"(?:\\.|[^"\\])*"?|\\.|[^\s'"\\])+/gs;
const QUOTED = /'([^']*)'|"([^"]*)"/g;
const PWD_LEAD = /^("?)(?:\$PWD(?![A-Za-z0-9_])|\$\{PWD\})/;
const HEREDOC_WORD = /-?[ \t]*(?:'([^'\n]*)'|"([^"\n]*)"|([^\s;&|<>()'"]+))/y;
const NAME = /^[A-Za-z_]\w*$/;
const PIPES = new Set(["|", "|&", "&"]);
const LEADING_WORDS = new Set([
  "then",
  "do",
  "else",
  "elif",
  "if",
  "while",
  "until",
  "time",
  "{",
  "!",
]);
const OPENS_BLOCK = new Set(["if", "for", "while", "until", "case", "select"]);
const CLOSES_BLOCK = new Set(["fi", "done", "esac"]);
const DECLARES = new Set(["export", "declare", "typeset", "readonly", "local"]);
const CHANGES_NAMES = new Set([
  "read",
  "unset",
  "for",
  "select",
  "mapfile",
  "readarray",
  "getopts",
  "printf",
  "let",
]);
const FORGETS_ALL = new Set(["eval", "source", "."]);
const GROWTH = 4;
const SLACK = 65536;
const MAX_COPIED_NAMES = 65536;

function separatorAt(text, at) {
  const ch = text[at];
  const next = text[at + 1];
  const previous = text[at - 1];
  if (ch === ";" || ch === "\n" || ch === "(" || ch === ")") return ch;
  if (ch === "&") {
    if (next === "&") return "&&";
    return previous === ">" || previous === "<" || next === ">" ? null : ch;
  }
  if (ch === "|") {
    if (next === "|") return "||";
    if (previous === ">") return null;
    return next === "&" ? "|&" : ch;
  }
  return null;
}

function lineEnd(text, at) {
  const end = text.indexOf("\n", at);
  return end === -1 ? text.length : end;
}

function bodyEnd(text, from, waiting) {
  let at = from;
  let found = 0;
  while (found < waiting.length && at < text.length) {
    const end = lineEnd(text, at);
    if (text.slice(at, end).trim() === waiting[found]) found += 1;
    at = end + 1;
  }
  waiting.length = 0;
  return Math.min(at, text.length);
}

function splitStatements(text) {
  const statements = [];
  const waiting = [];
  let quote = null;
  let from = 0;
  let before = "";
  let depth = 0;
  const close = (to, separator) => {
    statements.push({
      text: text.slice(from, to),
      separator,
      before,
      depth,
      body: false,
    });
    before = separator;
  };
  for (let at = 0; at < text.length; at += 1) {
    const ch = text[at];
    if (ch === "\\" && quote !== "'") {
      at += 1;
    } else if (quote !== null) {
      if (ch === quote) quote = null;
    } else if (ch === "'" || ch === '"' || ch === "`") {
      quote = ch;
    } else if (ch === "#" && (at === 0 || /[\s;&|()]/.test(text[at - 1]))) {
      at = lineEnd(text, at) - 1;
    } else if (ch === "<" && text[at + 1] === "<") {
      if (text[at + 2] === "<") {
        at += 2;
      } else {
        HEREDOC_WORD.lastIndex = at + 2;
        const word = HEREDOC_WORD.exec(text);
        if (word !== null) {
          waiting.push(word[1] ?? word[2] ?? word[3].replaceAll("\\", ""));
        }
        at += 1 + (word?.[0].length ?? 0);
      }
    } else {
      const separator = separatorAt(text, at);
      if (separator === null) continue;
      close(at, separator);
      at += separator.length - 1;
      if (separator === "(") depth += 1;
      if (separator === ")") depth = Math.max(0, depth - 1);
      if (separator === "\n" && waiting.length > 0) {
        const to = bodyEnd(text, at + 1, waiting);
        statements.push({
          text: text.slice(at + 1, to),
          separator: "",
          body: true,
        });
        at = to - 1;
      }
      from = at + 1;
    }
  }
  if (from < text.length) close(text.length, "");
  return statements;
}

function literalValue(raw, scope) {
  let text = raw.replace(PWD_LEAD, "$1.");
  const whole = scope.values.whole(text, scope);
  if (whole !== null) return whole;
  if (text === "~" || text.startsWith("~/")) {
    text = `${scope.home}${text.slice(1)}`;
  }
  if (text.length > MAX_VALUE_CHARS) return null;
  const limit = MAX_VALUE_CHARS + text.length;
  const expanded = expandRefs(text, scope.env, false, null, limit);
  if (expanded === null) return null;
  const value = scope.values.path(expanded.replace(QUOTED, "$1$2"));
  return value.length <= MAX_VALUE_CHARS && LITERAL.test(value) ? value : null;
}

function assignmentOf(word, scope) {
  const match = ASSIGNMENT.exec(word);
  if (match === null) return null;
  const value = SPECIAL_NAME.test(match[1])
    ? null
    : literalValue(match[2], scope);
  return { name: match[1], value };
}

function share(scope, name) {
  if (scope.exported.has(name) && scope.env.has(name)) scope.shared.add(name);
}

function forget(scope, name) {
  scope.env.delete(name);
  scope.shared.delete(name);
}

function assign(scope, { name, value }) {
  if (value === null) {
    forget(scope, name);
  } else {
    scope.env.set(name, value);
    scope.assigned = true;
    if (scope.exportsAll) scope.exported.add(name);
    share(scope, name);
  }
}

function declare(words, scope) {
  const flags = words.filter((word) => word.startsWith("-"));
  const exporting =
    words[0] === "export" || flags.some((flag) => flag.includes("x"));
  for (const word of words.slice(1)) {
    const found = assignmentOf(word, scope);
    if (found !== null) assign(scope, found);
    const name = found?.name ?? word;
    if (exporting && NAME.test(name)) {
      scope.exported.add(name);
      share(scope, name);
    }
  }
}

function applyWords(words, assignments, scope) {
  const [head] = words;
  if (head === undefined) return;
  if (assignments.length === words.length) {
    for (const found of assignments) assign(scope, found);
  } else if (DECLARES.has(head)) {
    declare(words, scope);
  } else if (CHANGES_NAMES.has(head)) {
    if (head !== "printf" || words.includes("-v")) {
      for (const word of words) forget(scope, word);
    }
  } else if (FORGETS_ALL.has(head)) {
    scope.env.clear();
    scope.shared.clear();
  } else if (head === "set" && words.some((w) => /^-\w*a/.test(w))) {
    scope.exportsAll = true;
  }
}

function leadingAssignments(words, scope, tick) {
  const found = [];
  for (const word of words) {
    tick();
    const assignment = assignmentOf(word, scope);
    if (assignment === null) break;
    found.push(assignment);
  }
  return found;
}

function innerValues(scope, assignments) {
  const own = new Map();
  for (const { name, value } of assignments) {
    if (value !== null) own.set(name, value);
  }
  if (own.size === 0 && scope.shared.size === 0) return null;
  const shared = (name) =>
    scope.shared.has(name) ? scope.env.get(name) : undefined;
  return { get: (name) => own.get(name) ?? shared(name) };
}

function persists(statement, block, unconditionalOnly) {
  if (statement.depth > 0) return false;
  if (PIPES.has(statement.separator) || PIPES.has(statement.before)) {
    return false;
  }
  return !unconditionalOnly || (block === 0 && statement.before !== "||");
}

function childScope(scope) {
  return {
    ...scope,
    env: new Map(scope.env),
    exported: new Set(scope.exported),
    shared: new Set(scope.shared),
  };
}

function resolveBody(statement, scope, run) {
  if (run.inBody) {
    return expandRefs(
      statement.text,
      scope.env,
      false,
      null,
      run.limit,
      run.values.writer(statement.text, run.splitting),
    );
  }
  run.copied += scope.env.size + scope.exported.size;
  if (run.copied > MAX_COPIED_NAMES) return null;
  const child = childScope(scope);
  const out = resolveStatements(splitStatements(statement.text), child, {
    ...run,
    inBody: true,
  });
  if (child.assigned) scope.assigned = true;
  return out;
}

function resolveStatements(statements, scope, run) {
  let block = 0;
  let out = "";
  for (const statement of statements) {
    run.tick();
    if (statement.body) {
      const body = resolveBody(statement, scope, run);
      if (body === null) return null;
      out += body;
      if (out.length > run.limit) return null;
      continue;
    }
    const words = statement.text.match(WORDS) ?? [];
    let start = 0;
    while (LEADING_WORDS.has(words[start])) {
      if (OPENS_BLOCK.has(words[start])) block += 1;
      start += 1;
    }
    const rest = words.slice(start);
    if (OPENS_BLOCK.has(rest[0])) block += 1;
    const assignments = leadingAssignments(rest, scope, run.tick);
    const inner = innerValues(scope, assignments);
    if (inner !== null) scope.assigned = true;
    const room = run.limit - out.length;
    const assigning =
      DECLARES.has(rest[0]) || assignments.length === rest.length;
    const expanded = expandRefs(
      statement.text,
      scope.env,
      false,
      inner,
      room,
      run.values.writer(statement.text, assigning ? null : run.splitting),
    );
    if (expanded === null) return null;
    out += expanded;
    out += statement.separator;
    if (out.length > run.limit) return null;
    if (persists(statement, block, run.unconditionalOnly)) {
      applyWords(rest, assignments, scope);
    }
    if (CLOSES_BLOCK.has(rest[0])) block = Math.max(0, block - 1);
  }
  return out;
}

function resolveCommand(command, statements, home, run) {
  const known = run.values.path(home);
  const scope = {
    values: run.values,
    env: new Map(run.values.homeNames(known).map((name) => [name, known])),
    exported: new Set(),
    shared: new Set(),
    exportsAll: false,
    assigned: false,
    home: known,
  };
  const out = resolveStatements(statements, scope, {
    ...run,
    limit: command.length * GROWTH + SLACK,
    inBody: false,
    copied: 0,
  });
  if (out === null) return null;
  return scope.assigned ? out : command;
}

export function variableReadings(
  command,
  home,
  tick = () => {},
  values = PLAIN_VALUES,
) {
  if (!command.includes("$") || !ASSIGNS.test(command)) return [];
  const statements = splitStatements(command);
  const readings = new Set();
  for (const unconditionalOnly of [false, true]) {
    const splitting = values.splitting();
    for (const on of [false, true]) {
      if (on && !splitting?.seen) break;
      if (splitting !== null) splitting.on = on;
      const text = resolveCommand(command, statements, home, {
        unconditionalOnly,
        splitting,
        values,
        tick,
      });
      if (text === null) {
        if (values.tooLong()) return null;
      } else if (text !== command) readings.add(text);
    }
  }
  return [...readings];
}
