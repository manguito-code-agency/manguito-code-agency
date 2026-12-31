import {
  dropTargets,
  leafJoiner,
  plainLeaf,
  readFind,
} from "./drop-targets.mjs";
import { cmdParts, cmdScripts, cmdTokens, readCmd } from "./guard-cmd.mjs";
import { spelledOut } from "./shell-patterns.mjs";
import {
  MAX_STATES,
  departure,
  forkReason,
  keepStates,
  mergeStates,
  partitionStates,
  skippable,
  startsList,
} from "./folder-fork.mjs";
import { wildcardBase } from "./paths.mjs";
import {
  FLOOR_SHELLS,
  commandOperands,
  inlineCommands,
  shellName,
} from "./shell-flags.mjs";
import { splitPowerShell, splitRedirects } from "./powershell.mjs";
import { ddOutput, isWrapper, programName, wrapperTable } from "./wrappers.mjs";

const DROP = /\bdrop\s+(?:database|schema)\b/i;
const HOME_FORM =
  /^(?:~|\$home|\$\{home\}|\$env:(?:userprofile|home)|\$\{env:(?:userprofile|home)\})(?=[\\/]|$)/i;
const ROOTED = /^(?:[\\/]|[A-Za-z]:)/;
const NULL_SINK = /^\$null$/i;
const POWERSHELLS = new Set(["powershell", "pwsh"]);
const PROVIDER_PATH = /::|^[A-Za-z][\w.]+:/;
const STATIC_CALL = /\]::/;
const FILE_FLAG = /^(?:f(?:i(?:l(?:e)?)?)?|commandw[a-z]*|cwa)$/;
const VALUE_FLAG =
  /^(?:ep|executionpolicy|w|wi[a-z]*|if|inp[a-z]*|of|ou[a-z]*|v|ve[a-z]*|wd|wo[a-z]*|config[a-z]*|settings[a-z]*|custompipename)$/;
const MAX_DEPTH = 3;
const RUNS_TEXT =
  "Guard: Invoke-Expression and Invoke-Command run text the guard cannot read. Confirm it by hand.";
const LAUNCHES =
  "Guard: this PowerShell command starts another program the guard cannot read. Confirm it by hand.";
const DRIVES =
  "Guard: New-PSDrive can point a drive letter into a protected folder. Confirm it by hand.";
const ALWAYS_ASK = new Map([
  ["invoke-expression", RUNS_TEXT],
  ["iex", RUNS_TEXT],
  ["invoke-command", RUNS_TEXT],
  ["icm", RUNS_TEXT],
  ["start-process", LAUNCHES],
  ["saps", LAUNCHES],
  ["start", LAUNCHES],
  ["new-psdrive", DRIVES],
  ["ndr", DRIVES],
  ["mount", DRIVES],
]);
const WRITERS = new Set([
  "set-content",
  "sc",
  "add-content",
  "ac",
  "clear-content",
  "clc",
  "out-file",
  "tee-object",
  "tee",
  "export-csv",
  "export-clixml",
  "set-item",
  "si",
]);
const NEW_ITEMS = new Set(["new-item", "ni", "mkdir", "md"]);
const RENAMERS = new Set(["rename-item", "rni", "ren"]);
const MOVERS = new Set(["move-item", "mi", "mv", "move"]);
const REMOVERS = new Set([
  "remove-item",
  "ri",
  "rm",
  "del",
  "erase",
  "rmdir",
  "rd",
]);
const COPIERS = new Set(["copy-item", "cpi", "cp", "copy", "compress-archive"]);
const EXPANDERS = new Set(["expand-archive"]);
const DOWNLOADERS = new Set([
  "invoke-webrequest",
  "iwr",
  "invoke-restmethod",
  "irm",
  "curl",
  "wget",
]);
export const POWERSHELL_TABLES = {
  removing: [...REMOVERS, ...MOVERS, ...RENAMERS],
  writing: [...WRITERS, ...NEW_ITEMS, ...COPIERS, ...EXPANDERS, ...DOWNLOADERS],
  asking: [...ALWAYS_ASK.keys()],
};
const MOVE_INTO = new Set([
  "cd",
  "chdir",
  "sl",
  "set-location",
  "pushd",
  "push-location",
]);
const MOVE_BACK = new Set(["popd", "pop-location"]);
const PUSHERS = new Set(["pushd", "push-location"]);
const PLAIN_MOVES = new Set(["cd", "chdir", "sl", "set-location"]);
const NON_PLAIN_FOLDER = /[()*?[\]{};,|<>&`$@%!#]/;
const LINK_TYPES = /^(?:-[a-z]+:)?(?:symboliclink|junction|hardlink)$/i;
const UNNAMED_SOURCE = /(?:^|[/\\])(?:\.{1,2}|[^/\\]*[*?[][^/\\]*)?$/;
const PATH_PARAMETERS = ["path", "literalpath", "filepath"];
const DESTINATION_PARAMETERS = ["destination", "destinationpath"];
const VALUE_PARAMETERS = [
  "value",
  "inputobject",
  "encoding",
  "filter",
  "include",
  "exclude",
  "itemtype",
  "stream",
  "width",
  "depth",
  "delimiter",
  "credential",
  "newname",
];
const UNREADABLE =
  "Guard: this PowerShell command uses syntax the guard cannot read. Confirm it by hand.";
const UNRESOLVED =
  "Guard: this PowerShell command writes to a path the guard cannot resolve (a variable or a subexpression). Confirm it by hand.";
const DYNAMIC_COMMAND =
  "Guard: this PowerShell command runs a command the guard cannot name. Confirm it by hand.";
const PIPED =
  "Guard: this PowerShell command writes or deletes whatever the pipeline hands it, which the guard cannot see. Name the path or confirm it by hand.";
const PROVIDER =
  "Guard: this PowerShell path uses a provider or drive the guard does not know. Confirm it by hand.";
const STATIC =
  "Guard: a .NET static call can write or delete files the guard cannot see. Confirm it by hand.";
export const SCRIPT_FILE =
  "Guard: a PowerShell script file or argument list cannot be read. Confirm it by hand.";
const NO_PATH =
  "Guard: this PowerShell delete names no path the guard can read. Name the path or confirm it by hand.";
const FOLDERS_FORKED =
  "Guard: this PowerShell command moves between folders in more ways than the guard can follow. Confirm it by hand.";
const CMD_UNREADABLE =
  "Guard: this cmd.exe command uses syntax the guard cannot read. Confirm it by hand.";
export const ENCODED =
  "Guard: an encoded PowerShell command cannot be read. Confirm it by hand.";
export const ENCODED_FLAG = /^-e(?:c|nc[a-z]*)?$/i;

function stateKey(state) {
  return [
    state.cwd,
    state.known,
    state.stack.join("\u0001"),
    state.status,
  ].join("\u0000");
}

function folderIndependent(text) {
  return text !== null && ROOTED.test(text);
}

function flagName(word) {
  if (word.quoted || !/^-[A-Za-z]/.test(word.text)) return null;
  return word.text.slice(1).split(":")[0].toLowerCase();
}

function optionName(word) {
  if (!word.quoted && /^\/[A-Za-z]+$/.test(word.text)) {
    return word.text.slice(1).toLowerCase();
  }
  return flagName(word);
}

function inlineValue(word) {
  const at = word.text.indexOf(":");
  return at === -1 ? "" : word.text.slice(at + 1);
}

function prefixOf(name, candidates, min = 2) {
  return name.length >= min && candidates.some((full) => full.startsWith(name));
}

function plain(text, word) {
  return { text, quoted: false, dynamic: word.dynamic };
}

function takeValue(words, at) {
  const inline = inlineValue(words[at]);
  if (inline !== "") return { word: plain(inline, words[at]), used: 0 };
  const next = words[at + 1];
  return { word: next ?? null, used: next === undefined ? 0 : 1 };
}

function joinPath(base, name) {
  if (base === "" || /[\\/]$/.test(base)) return `${base}${name}`;
  return `${base}/${name}`;
}

function folderOf(text) {
  const at = Math.max(text.lastIndexOf("\\"), text.lastIndexOf("/"));
  return at === -1 ? "" : text.slice(0, at + 1);
}

function joinWords(words) {
  if (words.length === 1) return words[0].text;
  return words
    .map((word) =>
      /\s/.test(word.text) || word.quoted
        ? `'${word.text.replaceAll("'", "''")}'`
        : word.text,
    )
    .join(" ");
}

function readArguments(words, nameFlag = null) {
  const found = { paths: [], destination: null, named: null };
  for (let at = 0; at < words.length; at += 1) {
    const flag = flagName(words[at]);
    if (flag === null) {
      found.paths.push(words[at]);
    } else if (nameFlag !== null && prefixOf(flag, [nameFlag], 1)) {
      const taken = takeValue(words, at);
      found.named = taken.word;
      at += taken.used;
    } else if (prefixOf(flag, DESTINATION_PARAMETERS)) {
      const taken = takeValue(words, at);
      found.destination = taken.word;
      at += taken.used;
    } else if (prefixOf(flag, PATH_PARAMETERS)) {
      const value = inlineValue(words[at]);
      if (value !== "") found.paths.push(plain(value, words[at]));
    } else if (prefixOf(flag, VALUE_PARAMETERS)) {
      if (inlineValue(words[at]) === "") at += 1;
    }
  }
  return found;
}

function outFileOf(words) {
  const at = words.findIndex((word) => {
    const name = flagName(word);
    return name !== null && prefixOf(name, ["outfile"], 4);
  });
  if (at === -1) return [];
  const { word } = takeValue(words, at);
  return word === null ? [] : [word];
}

function isRecursive(words) {
  return words.some((word) => {
    const name = flagName(word);
    return name !== null && name !== "" && "recurse".startsWith(name);
  });
}

function rejoinLists(words) {
  const joined = [];
  let listed = false;
  for (const word of words) {
    if (listed) {
      const last = joined.at(-1);
      joined[joined.length - 1] = {
        text: `${last.text},${word.text}`,
        quoted: last.quoted || word.quoted,
        dynamic: last.dynamic || word.dynamic,
      };
    } else joined.push(word);
    listed = word.listed === true;
  }
  return joined.length === words.length ? null : joined;
}

function landedIn(target, sources) {
  if (target === null || target === undefined) return [];
  const join = leafJoiner(target.text);
  return sources.flatMap((source) => {
    const leaf = source.dynamic ? null : plainLeaf(source.text);
    if (leaf === null) return [];
    return [plain(join(leaf), target)];
  });
}

function carriedIn(target, sources) {
  if (target === null || target === undefined) return [];
  const join = leafJoiner(target.text);
  return sources.flatMap((source) => {
    const last = source.text.split(/[\\/]/).pop();
    return source.dynamic || !/[*?[]/.test(last)
      ? []
      : [{ ...plain(join(last), target), folder: target.text }];
  });
}

function outputsOfDd(args) {
  const writes = args.flatMap((word) => {
    const target = ddOutput(word.text);
    return target === null ? [] : [plain(target, word)];
  });
  return writes.length === 0 ? null : { ...emptySpec(), writes };
}

function emptySpec() {
  return { writes: [], removes: [], into: [], recursive: false };
}

function newItemPaths({ paths, named }) {
  if (named === null) return paths;
  const bases = paths.length === 0 ? [plain("", named)] : paths;
  return bases.map((base) =>
    plain(joinPath(base.text, named.text), {
      dynamic: base.dynamic || named.dynamic,
    }),
  );
}

function newItemSpec(args) {
  const writes = newItemPaths(readArguments(args, "name"));
  const linking = args.some((word) => LINK_TYPES.test(word.text));
  return {
    ...emptySpec(),
    writes,
    over: linking ? writes : [],
    overWhen: "always",
  };
}

function specFor(name, args) {
  if (REMOVERS.has(name)) {
    const { paths } = readArguments(args);
    return {
      ...emptySpec(),
      writes: paths,
      removes: paths,
      recursive: isRecursive(args),
    };
  }
  if (MOVERS.has(name)) {
    const { paths, destination } = readArguments(args);
    const split = destination === null && paths.length > 1;
    const sources = split ? paths.slice(0, -1) : paths;
    const target = split ? paths.at(-1) : destination;
    const landed = landedIn(target, sources);
    return {
      ...emptySpec(),
      carried: carriedIn(target, sources),
      landed,
      writes: [
        ...(destination === null ? paths : [...paths, destination]),
        ...landed,
      ],
      removes: split ? paths.slice(0, -1) : paths,
      moved: true,
      over: target === null || target === undefined ? [] : [target],
      overWhen: "missing",
    };
  }
  if (RENAMERS.has(name)) {
    const { paths, named } = readArguments(args, "newname");
    const sources = named === null ? paths.slice(0, 1) : paths;
    const newName = named ?? paths[1] ?? null;
    const renamed =
      newName === null
        ? []
        : sources.map((source) =>
            plain(`${folderOf(source.text)}${newName.text}`, {
              dynamic: source.dynamic || newName.dynamic,
            }),
          );
    return {
      ...emptySpec(),
      writes: [...sources, ...renamed],
      removes: sources,
      moved: true,
      over: renamed,
      overWhen: "missing",
    };
  }
  if (NEW_ITEMS.has(name)) return newItemSpec(args);
  if (COPIERS.has(name) || EXPANDERS.has(name)) {
    const { paths, destination } = readArguments(args);
    const fallback =
      EXPANDERS.has(name) && paths.length < 2 ? plain(".", {}) : null;
    const target = destination ?? fallback ?? paths.at(-1) ?? null;
    const writes = target === null ? [] : [target];
    if (EXPANDERS.has(name)) return { ...emptySpec(), writes, into: writes };
    const sources =
      name === "compress-archive"
        ? []
        : paths.filter((word) => word !== target);
    const landed = landedIn(target, sources);
    return {
      ...emptySpec(),
      landed,
      writes: [...writes, ...landed],
      carried: carriedIn(target, sources),
      filled: sources.some((word) => UNNAMED_SOURCE.test(word.text))
        ? writes
        : [],
    };
  }
  if (name === "dd") return outputsOfDd(args);
  if (DOWNLOADERS.has(name)) {
    return { ...emptySpec(), writes: outFileOf(args) };
  }
  if (WRITERS.has(name)) {
    return { ...emptySpec(), writes: readArguments(args).paths };
  }
  return null;
}

export function scriptStart(rest) {
  for (let at = 0; at < rest.length; at += 1) {
    const flag = optionName(rest[at]);
    if (flag === null) return at;
    if (flag !== "" && "command".startsWith(flag)) return at + 1;
    if (FILE_FLAG.test(flag)) return -2;
    if (VALUE_FLAG.test(flag) && inlineValue(rest[at]) === "") at += 1;
  }
  return -1;
}

export function createPowerShellChecker(host) {
  const { ctx, result, readOnlyReason } = host;

  function resolvable(word) {
    const text = word.text.replace(HOME_FORM, ctx.homedir);
    if (word.dynamic && /[$@%!]/.test(text)) return null;
    return text;
  }

  function wildcardAware(text, cwd) {
    const base = wildcardBase(text);
    return { base, abs: host.absolute(cwd, base), wild: base !== text };
  }

  function wildVerdict(text, cwd) {
    return (
      host.wildFile?.(host.absolute(cwd, text), { dotfiles: true }) ?? null
    );
  }

  function carriedVerdict(word, cwd) {
    const found = wildVerdict(resolvable(word), cwd);
    const kit =
      found !== null &&
      host.kitFolderReason(host.absolute(cwd, word.folder), {
        ancestors: false,
        contents: true,
      });
    const unsure =
      found !== null && (kit || !spelledOut(word.text, found.name));
    if (unsure && !kit && found.launcher) return null;
    return unsure ? result("ask", found.message) : found;
  }

  function checkWrite(text, cwd) {
    const { abs, wild } = wildcardAware(text, cwd);
    const reason =
      readOnlyReason(abs) ||
      (wild ? host.kitFolderReason(abs, { ancestors: false }) : null);
    return reason ? result("block", reason) : null;
  }

  function checkRemove(text, cwd, recursive, moved = false) {
    const { base, abs, wild } = wildcardAware(text, cwd);
    const reason = host.kitFolderReason(abs, { contents: moved && !wild });
    if (reason) return result("block", reason);
    if (recursive && host.removalDenied(base, cwd)) {
      return result(
        "block",
        `Guard: recursive delete of ${text} would remove the workspace, a repository root, the home folder or a parent of them.`,
      );
    }
    return null;
  }

  function checkInto(text, cwd) {
    const { abs } = wildcardAware(text, cwd);
    const reason =
      readOnlyReason(abs) ||
      host.kitFolderReason(abs, { ancestors: false, contents: true });
    return reason ? result("block", reason) : null;
  }

  function checkFilled(text, cwd) {
    const { abs } = wildcardAware(text, cwd);
    const reason = host.kitFolderReason(abs, {
      ancestors: false,
      contents: "only",
    });
    return reason ? result("ask", reason) : null;
  }

  function checkLanded(text, cwd) {
    const { abs } = wildcardAware(text, cwd);
    const reason = host.kitFolderReason(abs, {
      ancestors: false,
      contents: "skill",
    });
    return reason ? result("ask", reason) : null;
  }

  function checkOver(text, cwd, over) {
    const { abs } = wildcardAware(text, cwd);
    const reason = host.kitFolderReason(abs, { over });
    return reason ? result("ask", reason) : null;
  }

  function checkSpec(spec, state, segment) {
    const everything = [...spec.writes, ...spec.removes, ...spec.into];
    const texts = everything.map(resolvable);
    const needsHelp =
      segment.opens ||
      texts.includes(null) ||
      (!state.known && everything.length > 0);
    const checks = [
      ...spec.writes.map((word) => ({
        word,
        run: (cwd) => checkWrite(resolvable(word), cwd),
      })),
      ...spec.removes.map((word) => ({
        word,
        run: (cwd) =>
          checkRemove(resolvable(word), cwd, spec.recursive, spec.moved),
      })),
      ...spec.into.map((word) => ({
        word,
        run: (cwd) => checkInto(resolvable(word), cwd),
      })),
      ...(spec.filled ?? []).map((word) => ({
        word,
        run: (cwd) => checkFilled(resolvable(word), cwd),
      })),
      ...(spec.landed ?? []).map((word) => ({
        word,
        run: (cwd) => checkLanded(resolvable(word), cwd),
      })),
      ...(spec.over ?? []).map((word) => ({
        word,
        run: (cwd) => checkOver(resolvable(word), cwd, spec.overWhen),
      })),
    ];
    const due = needsHelp
      ? checks.filter(({ word }) => folderIndependent(resolvable(word)))
      : checks;
    const written = new Set([...spec.writes, ...spec.into]);
    const carried = needsHelp ? [] : (spec.carried ?? []);
    const wild = due
      .filter(({ word }) => written.has(word))
      .map(({ word }) => word)
      .map((word) => ({
        run: (cwd) => wildVerdict(resolvable(word), cwd),
      }))
      .concat(
        carried.map((word) => ({
          run: (cwd) => carriedVerdict(word, cwd),
        })),
      );
    let asked = null;
    for (const { run } of [...due, ...wild]) {
      const verdict = host.settle(() => run(state.cwd));
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    if (needsHelp) return result("ask", UNRESOLVED);
    if (asked !== null) return asked;
    if (texts.some((text) => PROVIDER_PATH.test(text))) {
      return result("ask", PROVIDER);
    }
    return null;
  }

  function checkRedirects(targets, state) {
    const real = targets.filter((word) => !NULL_SINK.test(word.text));
    return checkSpec({ ...emptySpec(), writes: real }, state, { opens: false });
  }

  function legacyOperand(rest) {
    const at = rest.findIndex((word) => {
      const flag = flagName(word);
      return flag !== null && flag !== "" && "command".startsWith(flag);
    });
    return at === -1 ? [] : [at + 1];
  }

  function shellReads(rest, shell) {
    const floor = host.floor();
    const texts = rest.map((word) => word.text);
    const operands = [
      ...new Set([
        ...commandOperands(texts, shell, { floor }),
        ...legacyOperand(rest),
      ]),
    ]
      .filter((at) => at < rest.length)
      .sort((a, b) => a - b);
    const inline = floor
      ? []
      : inlineCommands(texts, shell).map(({ at, text }) => ({
          at,
          word: { ...rest[at], text },
        }));
    const reads = [
      ...operands.map((at) => ({ at, word: rest[at] })),
      ...inline,
    ];
    return reads.flatMap(({ at, word }) => {
      const after = rest.slice(at + 1);
      if (after.length === 0) return [[word]];
      return floor ? [[word, ...after]] : [[word, ...after], [word]];
    });
  }

  function shellOf(name, text) {
    if (host.floor()) return FLOOR_SHELLS.has(name) ? name : null;
    return shellName(text);
  }

  function nestedBash(rest, cwd, depth, shell) {
    const reads = shellReads(rest, shell);
    if (reads.length === 0) return null;
    if (depth >= MAX_DEPTH) return result("ask", UNREADABLE);
    let asked = null;
    for (const words of reads) {
      const verdict = host.bashIn(shell, joinWords(words), cwd, depth + 1);
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    return asked;
  }

  function nestedWrapper(rest, cwd, depth) {
    if (depth >= MAX_DEPTH) return result("ask", UNREADABLE);
    return host.bash(joinWords(rest), cwd, depth + 1);
  }

  function nestedWrappers(rest, cwd, depth) {
    const first = nestedWrapper(rest, cwd, depth);
    const listed = rejoinLists(rest);
    if (first?.action === "block" || listed === null) return first;
    const second = nestedWrapper(listed, cwd, depth);
    return second?.action === "block" ? second : (first ?? second);
  }

  function nestedPowerShell(rest, cwd, depth) {
    if (rest.some((word) => !word.quoted && ENCODED_FLAG.test(word.text))) {
      return result("ask", ENCODED);
    }
    const start = scriptStart(rest);
    if (start === -2) return result("ask", SCRIPT_FILE);
    if (start === -1 || start >= rest.length) return null;
    if (depth >= MAX_DEPTH) return result("ask", UNREADABLE);
    return check(joinWords(rest.slice(start)), cwd, depth + 1);
  }

  function cmdBashReadings(part, first) {
    const lead = part.trimStart();
    const end = lead.search(/\s/);
    const word = end === -1 ? lead : lead.slice(0, end);
    const readings = [lead];
    const name = programName(first);
    if (!word.includes('"') && name !== word) {
      readings.push(`${name}${lead.slice(word.length)}`);
    }
    return readings;
  }

  function checkCmdPart(part, state, depth) {
    const tokens = cmdTokens(part);
    if (tokens.length === 0) return null;
    const first = tokens[0].replace(/^[@(]+/, "");
    let asked = null;
    if (programName(first) === "git") {
      const pushed = host.checkGit([first, ...tokens.slice(1)], state.cwd);
      if (pushed?.action === "block") return pushed;
      asked = pushed;
    }
    if (depth >= MAX_DEPTH) return asked ?? result("ask", CMD_UNREADABLE);
    for (const reading of cmdBashReadings(part, first)) {
      const verdict = host.settle(() =>
        host.bash(reading, state.cwd, depth + 1),
      );
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    return asked;
  }

  function checkCmd(script, state, segment, depth) {
    const { specs, unreadable } = readCmd(script);
    let asked = unreadable ? result("ask", CMD_UNREADABLE) : null;
    for (const spec of specs) {
      host.tick();
      const verdict = host.settle(() =>
        checkSpec({ ...spec, into: [] }, state, segment),
      );
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    for (const part of host.floor() ? [] : cmdParts(script)) {
      host.tick();
      const verdict = checkCmdPart(part, state, depth);
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    return asked;
  }

  function legacyCmdScripts(rest) {
    const at = rest.findIndex(
      (word) => !word.quoted && /^\/[ck]$/i.test(word.text),
    );
    if (at === -1) return [];
    return [
      rest
        .slice(at + 1)
        .map((word) => word.text)
        .join(" "),
    ];
  }

  function* nestedCmdScripts(rest) {
    const legacy = legacyCmdScripts(rest);
    yield* legacy;
    if (host.floor()) return;
    for (const script of cmdScripts(rest.map((word) => word.text))) {
      if (!legacy.includes(script)) yield script;
    }
  }

  function nestedCmd(rest, state, segment, depth) {
    let asked = null;
    for (const script of nestedCmdScripts(rest)) {
      host.tick();
      const verdict = checkCmd(script, state, segment, depth);
      if (verdict?.action === "block") return verdict;
      asked ??= verdict;
    }
    return asked;
  }

  function checkCommand(rest, segment, state, depth) {
    if (rest.length === 0) return null;
    if (rest.some((word) => !word.quoted && STATIC_CALL.test(word.text))) {
      return result("ask", STATIC);
    }
    const [first, ...args] = rest;
    if (first.dynamic) {
      return segment.lead === null || segment.call
        ? result("ask", DYNAMIC_COMMAND)
        : null;
    }
    const name = programName(first.text);
    if (ALWAYS_ASK.has(name)) return result("ask", ALWAYS_ASK.get(name));
    const wrapping =
      !host.floor() && isWrapper(name, wrapperTable(host.keywords()));
    const wrapped = wrapping ? nestedWrappers(rest, state.cwd, depth) : null;
    if (wrapped?.action === "block") return wrapped;
    const shell = shellOf(name, first.text);
    if (shell !== null) {
      const ran = nestedBash(args, state.cwd, depth, shell);
      return ran?.action === "block" ? ran : (wrapped ?? ran);
    }
    if (wrapping) return wrapped;
    if (POWERSHELLS.has(name)) return nestedPowerShell(args, state.cwd, depth);
    if (name === "cmd") return nestedCmd(args, state, segment, depth);
    if (name === "node") {
      const kitCli = host.checkKitCli(
        name,
        args.map((word) => word.text),
        state.cwd,
        state.known,
      );
      if (kitCli) return kitCli;
    }
    if (name === "git") {
      return host.checkGit(
        rest.map((word) => word.text),
        state.cwd,
      );
    }
    if (MOVE_INTO.has(name) || MOVE_BACK.has(name)) {
      return host.floor()
        ? moveFloor(name, args, state)
        : move(name, args, state, segment);
    }
    const found = name === "find" ? checkFindDeletes(args, state) : null;
    if (found !== null) return found;
    const saved = checkSaved(name, args, state);
    if (saved !== null) return saved;
    const spec = specFor(name, args);
    if (spec === null) return checkNativeDrops(name, args, state);
    const empty = spec.writes.length + spec.removes.length === 0;
    if (segment.piped && empty && !DOWNLOADERS.has(name)) {
      return result("ask", PIPED);
    }
    if (REMOVERS.has(name) && spec.removes.length === 0) {
      return result("ask", NO_PATH);
    }
    return checkSpec(spec, state, segment);
  }

  function checkFindDeletes(args, state) {
    if (host.floor() || !state.known) return null;
    const { starts, actions } = readFind(args.map((word) => word.text));
    if (!actions.some(({ words, filtered }) => words === null && !filtered)) {
      return null;
    }
    for (const start of starts) {
      const removed = checkRemove(start, state.cwd, true);
      if (removed !== null) {
        return result(removed.action, `${removed.message} ${host.findHint}`);
      }
    }
    return null;
  }

  function checkSaved(name, args, state) {
    if (host.floor() || !state.known) return null;
    const texts = args.map((word) => word.text);
    return host.checkDownloads(name, texts, state.cwd);
  }

  function checkNativeDrops(name, args, state) {
    if (host.floor() || !state.known) return null;
    const drops = dropTargets(
      name,
      args.map((word) => word.text),
    );
    return drops === null ? null : host.checkDrops(drops, state.cwd);
  }

  function checkSegment(segment, state, depth) {
    let words = segment.words;
    if (
      words[0].text.startsWith("$") &&
      /^[+\-*/]?=$/.test(words[1]?.text ?? "")
    ) {
      words = words.slice(2);
    }
    const { rest, targets } = splitRedirects(words);
    const redirected = checkRedirects(targets, state);
    if (redirected?.action === "block") return redirected;
    const ran = host.settle(() => checkCommand(rest, segment, state, depth));
    if (ran?.action === "block") return ran;
    return redirected ?? ran;
  }

  function plainMoveTarget(args, segment) {
    if (segment.opens) return null;
    const flags = args.filter((word) => flagName(word) !== null);
    if (flags.some((word) => !prefixOf(flagName(word), PATH_PARAMETERS))) {
      return null;
    }
    const { paths } = readArguments(args);
    if (paths.length !== 1) return null;
    const word = paths[0];
    const text = resolvable(word);
    if (text === null || text === "") return null;
    if (NON_PLAIN_FOLDER.test(text) || /^~|^[-+]$/.test(text)) return null;
    if (/^[A-Za-z][\w.]*:/.test(text) && !/^[A-Za-z]:(?:[\\/]|$)/.test(text)) {
      return null;
    }
    return text;
  }

  function moveFloor(name, args, state) {
    if (MOVE_BACK.has(name)) {
      state.cwd = state.stack.pop() ?? state.cwd;
      return null;
    }
    const target = readArguments(args).paths[0];
    if (!PLAIN_MOVES.has(name)) state.stack.push(state.cwd);
    if (target === undefined) return null;
    const path = resolvable(target);
    if (path === null) state.known = false;
    else state.cwd = host.absolute(state.cwd, path);
    return null;
  }

  function move(name, args, state, segment) {
    if (MOVE_BACK.has(name)) {
      const back = state.stack.pop();
      state.cwd = back ?? state.cwd;
      return null;
    }
    const pushes = PUSHERS.has(name);
    const goesHome = args.length === 0 && !pushes;
    if (pushes) state.stack.push(state.cwd);
    if (args.length === 0 && pushes && !segment.opens) return null;
    const path = goesHome ? null : plainMoveTarget(args, segment);
    if (path === null) state.known = false;
    else state.cwd = host.absolute(state.cwd, path);
    return null;
  }

  function leadWords(segment) {
    const first = segment.words[0];
    if (first.quoted || first.dynamic) return [];
    return [
      first.text.toLowerCase(),
      ...segment.words.slice(1).map((word) => word.text),
    ];
  }

  function forked(verdict, state) {
    if (state.phantom !== true || state.forkedBy === undefined) return verdict;
    return result("block", forkReason(verdict.message, state.forkedBy));
  }

  function stayedAfter(stayed, segment, conditional, skipped) {
    if (skipped) return { ...stayed, status: null };
    return {
      ...stayed,
      status: conditional ? "failed" : null,
      phantom: true,
      forkedBy: segment.words
        .map((word) => word.text)
        .join(" ")
        .slice(0, 80),
    };
  }

  function movesFolder(segment) {
    const first = segment.words[0];
    if (first.dynamic || segment.call) return false;
    const name = programName(first.text);
    return PLAIN_MOVES.has(name) || PUSHERS.has(name);
  }

  function check(command, startCwd, depth = 0) {
    if (DROP.test(command)) {
      return result(
        "block",
        "Guard: DROP DATABASE and DROP SCHEMA are blocked.",
      );
    }
    const parsed = splitPowerShell(command);
    if (!parsed.ok) return result("ask", UNREADABLE);
    host.count(parsed.segments);
    const forking = host.keywords() && !host.floor();
    let states = [
      { cwd: startCwd, known: true, stack: [], status: null, phantom: false },
    ];
    let asked = null;
    let before = "";
    let listStart = states;
    for (const segment of parsed.segments) {
      host.tick();
      if (startsList(before)) listStart = states;
      const { live, held } = forking
        ? partitionStates(states, before)
        : { live: states, held: [] };
      const forks = forking && movesFolder(segment);
      const conditional = segment.after === "&&" || segment.after === "||";
      const next = new Map();
      for (const state of live) {
        const stayed = forks ? { ...state, stack: [...state.stack] } : null;
        const verdict = host.withPhantom(state.phantom, () =>
          host.settle(() => checkSegment(segment, state, depth)),
        );
        if (verdict?.action === "block") return forked(verdict, state);
        asked ??= verdict;
        const leaving = departure({
          before,
          status: state.status,
          tokens: leadWords(segment),
          after: segment.after,
          nested: segment.lead !== null || segment.call || segment.opens,
          inFunction: false,
          nullDevices: ["$null"],
        });
        if (leaving === "exit") continue;
        const moved = { ...state, status: forks && conditional ? "ok" : null };
        const skipped = forks && conditional && skippable(before, state);
        const outcomes = forks
          ? [moved, stayedAfter(stayed, segment, conditional, skipped)]
          : [moved];
        for (const outcome of outcomes) {
          const key = stateKey(outcome);
          const prior = next.get(key);
          if (prior !== undefined) {
            outcome.phantom = prior.phantom && outcome.phantom;
          }
          next.set(key, outcome);
        }
      }
      states = [...next.values(), ...held];
      if (segment.after === "&")
        states = mergeStates(states, listStart, stateKey);
      if (states.length === 0) states = live;
      if (states.length > MAX_STATES) {
        asked ??= result("ask", FOLDERS_FORKED);
        states = keepStates(states, held);
      }
      before = segment.after ?? "";
    }
    return asked;
  }

  return { check, checkCmd };
}
