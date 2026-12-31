export const ASSIGNMENT = /^[A-Za-z_][A-Za-z0-9_]*=/;

const FLAG = "flag";
const VALUE = "value";
const OPTIONAL = "optional";
const QUERY = "query";
const SHELL = "shell";
const EDIT = "edit";
const CHDIR = "chdir";
const SPLIT = "split";
const OUTPUT = "output";
const COMMAND = "command";
const TAKES_VALUE = new Set([VALUE, CHDIR, SPLIT, OUTPUT, COMMAND]);
const NUMBER_OPTION = /^--?\d+$/;
const MAX_INNER_STEPS = 8;
const SAFE_WORD = /^[\w@%+=:,./~^-]+$/;
const SHOWN_OPTION_CHARS = 40;
const PROGRAM_EXTENSIONS = new Set(["exe", "cmd", "bat", "ps1", "com"]);
const UNREAD_SPLIT =
  "Guard: env -S splits its value with backslash and ${…} rules the guard does not read. Confirm it by hand.";
const UNREAD_EVAL =
  "Guard: eval runs text the shell builds from an expansion, which the guard cannot read. Confirm it by hand.";
const EXPANSION = /[$`]/;

const WRITER_COMMANDS = {
  paths: [
    "rm",
    "mv",
    "tee",
    "touch",
    "chmod",
    "chown",
    "truncate",
    "unlink",
    "rmdir",
  ],
  destination: ["cp", "install", "rsync", "ln"],
  output: ["dd"],
};
export const PATH_WRITERS = new Set(WRITER_COMMANDS.paths);
export const DEST_WRITERS = new Set(WRITER_COMMANDS.destination);
export const WRITER_NAMES = new Set(Object.values(WRITER_COMMANDS).flat());

export function ddOutput(word) {
  return word.startsWith("of=") ? word.slice(3) : null;
}

export function editsInPlace(args) {
  return args.some(
    (arg) => /^-[a-zA-Z]*i/.test(arg) || arg.startsWith("--in-place"),
  );
}

function writesUnseenPaths(words) {
  if (words.length === 0) return false;
  const name = programName(words[0]);
  if (WRITER_NAMES.has(name)) return true;
  return name === "sed" && editsInPlace(words.slice(1));
}

const SUDO = {
  runsAnother: true,
  assign: true,
  endOptions: true,
  options: {
    "-u": VALUE,
    "-g": VALUE,
    "-h": VALUE,
    "-p": VALUE,
    "-C": VALUE,
    "-D": CHDIR,
    "-r": VALUE,
    "-R": VALUE,
    "-t": VALUE,
    "-T": VALUE,
    "-U": VALUE,
    "-A": FLAG,
    "-B": FLAG,
    "-b": FLAG,
    "-E": FLAG,
    "-H": FLAG,
    "-k": FLAG,
    "-N": FLAG,
    "-n": FLAG,
    "-P": FLAG,
    "-S": FLAG,
    "-s": SHELL,
    "-i": SHELL,
    "-e": EDIT,
    "-l": QUERY,
    "-v": QUERY,
    "-K": QUERY,
    "-V": QUERY,
    "--user": VALUE,
    "--group": VALUE,
    "--host": VALUE,
    "--prompt": VALUE,
    "--close-from": VALUE,
    "--chdir": CHDIR,
    "--chroot": VALUE,
    "--role": VALUE,
    "--type": VALUE,
    "--command-timeout": VALUE,
    "--other-user": VALUE,
    "--preserve-env": OPTIONAL,
    "--askpass": FLAG,
    "--background": FLAG,
    "--bell": FLAG,
    "--set-home": FLAG,
    "--non-interactive": FLAG,
    "--preserve-groups": FLAG,
    "--reset-timestamp": FLAG,
    "--stdin": FLAG,
    "--no-update": FLAG,
    "--shell": SHELL,
    "--login": SHELL,
    "--edit": EDIT,
    "--list": QUERY,
    "--validate": QUERY,
    "--remove-timestamp": QUERY,
    "--version": QUERY,
    "--help": QUERY,
  },
};

const SCRIPT = {
  endOptions: true,
  operands: 1,
  operandWrites: true,
  trailing: true,
  options: {
    "-a": FLAG,
    "-d": FLAG,
    "-e": FLAG,
    "-f": FLAG,
    "-k": FLAG,
    "-p": FLAG,
    "-q": FLAG,
    "-r": FLAG,
    "-t": VALUE,
    "-F": OUTPUT,
    "-c": COMMAND,
    "-I": OUTPUT,
    "-O": OUTPUT,
    "-B": OUTPUT,
    "-T": OUTPUT,
    "-E": VALUE,
    "-m": VALUE,
    "-o": VALUE,
    "-h": QUERY,
    "-V": QUERY,
    "--append": FLAG,
    "--command": COMMAND,
    "--echo": VALUE,
    "--flush": FLAG,
    "--force": FLAG,
    "--log-in": OUTPUT,
    "--log-io": OUTPUT,
    "--log-out": OUTPUT,
    "--log-timing": OUTPUT,
    "--logging-format": VALUE,
    "--output-limit": VALUE,
    "--quiet": FLAG,
    "--return": FLAG,
    "--timing": OPTIONAL,
    "--help": QUERY,
    "--version": QUERY,
  },
};

const BASE_WRAPPERS = {
  sudo: SUDO,
  script: SCRIPT,
  sudoedit: { ...SUDO, edits: true },
  doas: {
    runsAnother: true,
    endOptions: true,
    options: {
      "-u": VALUE,
      "-C": VALUE,
      "-a": VALUE,
      "-L": FLAG,
      "-n": FLAG,
      "-s": SHELL,
    },
  },
  exec: {
    endOptions: true,
    options: { "-a": VALUE, "-c": FLAG, "-l": FLAG },
  },
  time: {
    endOptions: true,
    parenTail: true,
    options: {
      "-p": FLAG,
      "-a": FLAG,
      "-v": FLAG,
      "-l": FLAG,
      "-h": FLAG,
      "-q": FLAG,
      "-f": VALUE,
      "-o": OUTPUT,
      "-V": QUERY,
      "--portability": FLAG,
      "--append": FLAG,
      "--verbose": FLAG,
      "--quiet": FLAG,
      "--format": VALUE,
      "--output": OUTPUT,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  command: {
    endOptions: true,
    options: { "-p": FLAG, "-v": QUERY, "-V": QUERY },
  },
  env: {
    assign: true,
    endOptions: true,
    dashAlone: true,
    options: {
      "-i": FLAG,
      "-0": FLAG,
      "-v": FLAG,
      "-u": VALUE,
      "-a": VALUE,
      "-P": VALUE,
      "-C": CHDIR,
      "-S": SPLIT,
      "--ignore-environment": FLAG,
      "--null": FLAG,
      "--debug": FLAG,
      "--list-signal-handling": FLAG,
      "--unset": VALUE,
      "--argv0": VALUE,
      "--chdir": CHDIR,
      "--split-string": SPLIT,
      "--block-signal": OPTIONAL,
      "--default-signal": OPTIONAL,
      "--ignore-signal": OPTIONAL,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  nohup: {
    endOptions: true,
    options: { "--help": QUERY, "--version": QUERY },
  },
  nice: {
    endOptions: true,
    number: true,
    options: {
      "-n": VALUE,
      "--adjustment": VALUE,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  timeout: {
    endOptions: true,
    operands: 1,
    options: {
      "-s": VALUE,
      "-k": VALUE,
      "-p": FLAG,
      "-f": FLAG,
      "-v": FLAG,
      "--signal": VALUE,
      "--kill-after": VALUE,
      "--preserve-status": FLAG,
      "--foreground": FLAG,
      "--verbose": FLAG,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  stdbuf: {
    endOptions: true,
    options: {
      "-i": VALUE,
      "-o": VALUE,
      "-e": VALUE,
      "--input": VALUE,
      "--output": VALUE,
      "--error": VALUE,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  ionice: {
    endOptions: true,
    options: {
      "-c": VALUE,
      "-n": VALUE,
      "-p": VALUE,
      "-P": VALUE,
      "-u": VALUE,
      "-t": FLAG,
      "-h": QUERY,
      "-V": QUERY,
      "--class": VALUE,
      "--classdata": VALUE,
      "--pid": VALUE,
      "--pgid": VALUE,
      "--uid": VALUE,
      "--ignore": FLAG,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  chrt: {
    endOptions: true,
    operands: 1,
    options: {
      "-a": FLAG,
      "-b": FLAG,
      "-d": FLAG,
      "-f": FLAG,
      "-i": FLAG,
      "-o": FLAG,
      "-p": FLAG,
      "-r": FLAG,
      "-R": FLAG,
      "-v": FLAG,
      "-T": VALUE,
      "-P": VALUE,
      "-D": VALUE,
      "-m": QUERY,
      "-h": QUERY,
      "-V": QUERY,
      "--all-tasks": FLAG,
      "--batch": FLAG,
      "--deadline": FLAG,
      "--fifo": FLAG,
      "--idle": FLAG,
      "--other": FLAG,
      "--pid": FLAG,
      "--rr": FLAG,
      "--reset-on-fork": FLAG,
      "--verbose": FLAG,
      "--sched-runtime": VALUE,
      "--sched-period": VALUE,
      "--sched-deadline": VALUE,
      "--max": QUERY,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  taskset: {
    endOptions: true,
    operands: 1,
    options: {
      "-a": FLAG,
      "-c": FLAG,
      "-p": FLAG,
      "-h": QUERY,
      "-V": QUERY,
      "--all-tasks": FLAG,
      "--cpu-list": FLAG,
      "--pid": FLAG,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  flock: {
    endOptions: true,
    operands: 1,
    trailing: true,
    options: {
      "-s": FLAG,
      "-x": FLAG,
      "-e": FLAG,
      "-u": FLAG,
      "-n": FLAG,
      "-o": FLAG,
      "-F": FLAG,
      "-v": FLAG,
      "-w": VALUE,
      "-E": VALUE,
      "-c": COMMAND,
      "-h": QUERY,
      "-V": QUERY,
      "--shared": FLAG,
      "--exclusive": FLAG,
      "--unlock": FLAG,
      "--nonblock": FLAG,
      "--nb": FLAG,
      "--close": FLAG,
      "--no-fork": FLAG,
      "--verbose": FLAG,
      "--timeout": VALUE,
      "--wait": VALUE,
      "--conflict-exit-code": VALUE,
      "--command": COMMAND,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  caffeinate: {
    endOptions: true,
    options: {
      "-d": FLAG,
      "-i": FLAG,
      "-m": FLAG,
      "-s": FLAG,
      "-u": FLAG,
      "-t": VALUE,
      "-w": VALUE,
    },
  },
  unbuffer: { options: { "-p": FLAG } },
  watch: {
    endOptions: true,
    shell: true,
    options: {
      "-b": FLAG,
      "-c": FLAG,
      "-C": FLAG,
      "-d": OPTIONAL,
      "-e": FLAG,
      "-g": FLAG,
      "-p": FLAG,
      "-r": FLAG,
      "-t": FLAG,
      "-w": FLAG,
      "-x": FLAG,
      "-q": VALUE,
      "-n": VALUE,
      "-h": QUERY,
      "-v": QUERY,
      "--beep": FLAG,
      "--color": FLAG,
      "--no-color": FLAG,
      "--differences": OPTIONAL,
      "--errexit": FLAG,
      "--chgexit": FLAG,
      "--precise": FLAG,
      "--no-rerun": FLAG,
      "--no-title": FLAG,
      "--no-linewrap": FLAG,
      "--exec": FLAG,
      "--equexit": VALUE,
      "--interval": VALUE,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  xargs: {
    runsAnother: true,
    endOptions: true,
    stdinArguments: true,
    replace: ["-I", "-J", "-i", "--replace"],
    options: {
      "-0": FLAG,
      "-o": FLAG,
      "-p": FLAG,
      "-r": FLAG,
      "-t": FLAG,
      "-x": FLAG,
      "-a": VALUE,
      "-d": VALUE,
      "-E": VALUE,
      "-I": VALUE,
      "-J": VALUE,
      "-L": VALUE,
      "-n": VALUE,
      "-P": VALUE,
      "-R": VALUE,
      "-S": VALUE,
      "-s": VALUE,
      "-e": OPTIONAL,
      "-i": OPTIONAL,
      "-l": OPTIONAL,
      "--null": FLAG,
      "--open-tty": FLAG,
      "--interactive": FLAG,
      "--no-run-if-empty": FLAG,
      "--verbose": FLAG,
      "--exit": FLAG,
      "--show-limits": FLAG,
      "--arg-file": VALUE,
      "--delimiter": VALUE,
      "--max-args": VALUE,
      "--max-procs": VALUE,
      "--max-chars": VALUE,
      "--process-slot-var": VALUE,
      "--eof": OPTIONAL,
      "--replace": OPTIONAL,
      "--max-lines": OPTIONAL,
      "--help": QUERY,
      "--version": QUERY,
    },
  },
  busybox: {
    endOptions: true,
    options: { "--list": QUERY, "--list-full": QUERY, "--help": QUERY },
  },
  toybox: {
    endOptions: true,
    options: { "--help": QUERY, "--version": QUERY },
  },
};

const KEYWORD_WRAPPERS = {
  builtin: { endOptions: true, options: {} },
  eval: { runsAnother: true, endOptions: true, evalLine: true, options: {} },
};

export const WRAPPERS = { ...BASE_WRAPPERS, ...KEYWORD_WRAPPERS };

export function wrapperTable(keywords) {
  return keywords ? WRAPPERS : BASE_WRAPPERS;
}

export function programName(token) {
  const slash = Math.max(token.lastIndexOf("/"), token.lastIndexOf("\\"));
  const name = token.slice(slash + 1).toLowerCase();
  const dot = name.lastIndexOf(".");
  if (dot > 0 && PROGRAM_EXTENSIONS.has(name.slice(dot + 1))) {
    return name.slice(0, dot);
  }
  return name;
}

export function isWrapper(name, table = WRAPPERS) {
  return Object.hasOwn(table, name);
}

function resolveLong(options, key) {
  if (Object.hasOwn(options, key)) return key;
  const matches = Object.keys(options).filter(
    (name) => name.startsWith("--") && name.startsWith(key),
  );
  return matches.length === 1 ? matches[0] : null;
}

function quoteWord(word) {
  if (SAFE_WORD.test(word)) return word;
  return `'${word.split("'").join("'\\''")}'`;
}

function unknownOption(parsed, state, token) {
  parsed.unknown = true;
  parsed.asks.push(
    `Guard: ${parsed.name} was given an option the guard does not know (${token.slice(0, SHOWN_OPTION_CHARS)}). Confirm it by hand.`,
  );
  state.at += 1 + state.extra;
  state.extra = 0;
}

function applyOption(parsed, state, kind, value, resolveDir) {
  if (kind === QUERY) parsed.runs = false;
  else if (kind === SHELL) state.shell = true;
  else if (kind === EDIT) state.edit = true;
  else if (value === undefined) return;
  else if (kind === CHDIR) parsed.cwd = resolveDir(parsed.cwd, value);
  else if (kind === OUTPUT) parsed.writes.push(resolveDir(parsed.cwd, value));
  else if (kind === COMMAND) parsed.nested.push(value);
  else if (kind === SPLIT) {
    state.splits.push(value);
    if (value.includes("\\") || value.includes("${")) {
      parsed.asks.push(UNREAD_SPLIT);
    }
  }
}

function noteReplace(row, key, value, parsed) {
  if (row.replace?.includes(key)) parsed.replace.push(value || "{}");
}

function takeValue(kind, inline, tokens, parsed, state, resolveDir) {
  if (inline !== undefined) {
    applyOption(parsed, state, kind, inline, resolveDir);
    state.at += 1;
  } else {
    applyOption(parsed, state, kind, tokens[state.at + 1], resolveDir);
    state.at += 2;
  }
}

function readLong(row, tokens, parsed, state, resolveDir) {
  const token = tokens[state.at];
  const equals = token.indexOf("=");
  const given = equals === -1 ? token : token.slice(0, equals);
  const key = resolveLong(row.options, given);
  if (key !== null) {
    const attached = equals === -1 ? undefined : token.slice(equals + 1);
    const next = TAKES_VALUE.has(row.options[key])
      ? tokens[state.at + 1]
      : undefined;
    noteReplace(row, key, attached ?? next, parsed);
  }
  if (key === null) {
    unknownOption(parsed, state, token);
  } else if (!TAKES_VALUE.has(row.options[key])) {
    applyOption(parsed, state, row.options[key], undefined, resolveDir);
    state.at += 1;
  } else {
    const inline = equals === -1 ? undefined : token.slice(equals + 1);
    takeValue(row.options[key], inline, tokens, parsed, state, resolveDir);
  }
}

function readShort(row, tokens, parsed, state, resolveDir) {
  const token = tokens[state.at];
  for (let i = 1; i < token.length; i += 1) {
    const key = `-${token[i]}`;
    if (!Object.hasOwn(row.options, key)) {
      unknownOption(parsed, state, token);
      return;
    }
    const kind = row.options[key];
    const following = TAKES_VALUE.has(kind) ? tokens[state.at + 1] : undefined;
    noteReplace(row, key, token.slice(i + 1) || following, parsed);
    if (TAKES_VALUE.has(kind)) {
      const attached = token.slice(i + 1);
      const inline = attached === "" ? undefined : attached;
      takeValue(kind, inline, tokens, parsed, state, resolveDir);
      return;
    }
    if (kind === OPTIONAL) break;
    applyOption(parsed, state, kind, undefined, resolveDir);
  }
  state.at += 1;
}

function gluedParen(token) {
  return token.startsWith("-") && token.indexOf("(") > 0;
}

function walkOptions(row, tokens, parsed, state, resolveDir) {
  let optionsEnded = false;
  while (state.at < tokens.length) {
    const token = tokens[state.at];
    if (row.assign && ASSIGNMENT.test(token)) {
      state.at += 1;
    } else if (optionsEnded) {
      return;
    } else if (row.parenTail === true && gluedParen(token)) {
      state.tail = token.slice(token.indexOf("("));
      state.at += 1;
      return;
    } else if (token === "--" && row.endOptions) {
      optionsEnded = true;
      state.at += 1;
    } else if (token === "-" && row.dashAlone) {
      state.at += 1;
    } else if (row.number === true && NUMBER_OPTION.test(token)) {
      state.at += 1;
    } else if (token.startsWith("--") && token.length > 2) {
      readLong(row, tokens, parsed, state, resolveDir);
    } else if (token.startsWith("-") && token.length > 1) {
      readShort(row, tokens, parsed, state, resolveDir);
    } else {
      return;
    }
  }
}

function finish(row, tokens, parsed, state, resolveDir) {
  let skip = row.operands ?? 0;
  while (skip > 0 && state.at < tokens.length) {
    if (row.operandWrites === true) {
      parsed.writes.push(resolveDir(parsed.cwd, tokens[state.at]));
    }
    state.at += 1;
    skip -= 1;
  }
  if (row.trailing === true) {
    walkOptions(row, tokens, parsed, state, resolveDir);
  }
  let rest = tokens.slice(state.at);
  if (state.tail !== null) rest = [state.tail, ...rest];
  if (state.edit) {
    const files = rest.filter((word) => !word.startsWith("-"));
    parsed.writes.push(...files.map((word) => resolveDir(parsed.cwd, word)));
    parsed.runs = false;
  }
  if (!parsed.runs) rest = [];
  if (state.shell && rest.some((word) => /\s/.test(word))) {
    parsed.nested.push(rest.join(" "));
  }
  if (row.evalLine === true && parsed.runs) {
    parsed.eval = true;
    parsed.opaque = rest.some((word) => EXPANSION.test(word));
    if (parsed.opaque) parsed.asks.push(UNREAD_EVAL);
    if (rest.length > 0) parsed.nested.push(rest.join(" "));
    rest = [];
  }
  const split = state.splits.join(" ");
  if (split.trim() !== "" && parsed.runs) {
    parsed.nested.push([parsed.name, split, ...rest.map(quoteWord)].join(" "));
    rest = [];
  }
  parsed.rest = rest;
}

function readWrapper(tokens, cwd, resolveDir, extra, table) {
  const name = programName(tokens[0]);
  if (!isWrapper(name, table)) return null;
  const row = table[name];
  const parsed = {
    name,
    cwd,
    rest: [],
    nested: [],
    writes: [],
    asks: [],
    unknown: false,
    runs: true,
    eval: false,
    opaque: false,
    fed: row.stdinArguments === true,
    replace: [],
  };
  const state = {
    at: 1,
    extra,
    shell: row.shell === true,
    edit: row.edits === true,
    splits: [],
    tail: null,
  };
  walkOptions(row, tokens, parsed, state, resolveDir);
  finish(row, tokens, parsed, state, resolveDir);
  return parsed;
}

function innerCommand(tokens, cwd, resolveDir, table) {
  let words = tokens;
  for (let step = 0; step < MAX_INNER_STEPS; step += 1) {
    if (words.length === 0) return words;
    const inner = readWrapper(words, cwd, resolveDir, 0, table);
    if (inner === null || !inner.runs) return inner === null ? words : [];
    words = inner.rest;
  }
  return words;
}

export function parseWrapper(
  tokens,
  cwd,
  resolveDir,
  extra = 0,
  table = WRAPPERS,
) {
  const parsed = readWrapper(tokens, cwd, resolveDir, extra, table);
  if (parsed === null || !table[parsed.name].stdinArguments || !parsed.runs) {
    return parsed;
  }
  const command = innerCommand(parsed.rest, parsed.cwd, resolveDir, table);
  if (writesUnseenPaths(command)) {
    parsed.asks.push(
      `Guard: xargs gives ${programName(command[0])} arguments the guard cannot see. Confirm it by hand.`,
    );
  }
  return parsed;
}
