import { DEST_WRITERS } from "./wrappers.mjs";
const COPY_TOOLS = new Set([...DEST_WRITERS, "mv"]);
const TARGET_DIR_TOOLS = new Set([...COPY_TOOLS].filter((n) => n !== "rsync"));
const FILTER_FLAGS = new Set(["--exclude", "--include", "--filter"]);
const TAR_TOOLS = new Set(["tar", "bsdtar", "gtar"]);
const TAR_VALUE_LETTERS = new Set(["f", "C", "X", "T", "b", "F", "I"]);
const TAR_VALUE_FLAGS = new Set([
  "--file",
  "--directory",
  "--exclude",
  "--exclude-from",
  "--files-from",
  "--use-compress-program",
  "--strip-components",
]);
const UNZIP_READS = /^-[a-zA-Z]*[lptvzZ]/;
const CLONE_VALUE_LETTERS = new Set(["b", "o", "c", "u", "j"]);
const CLONE_VALUE_FLAGS = new Set([
  "--branch",
  "--depth",
  "--origin",
  "--reference",
  "--reference-if-able",
  "--separate-git-dir",
  "--config",
  "--upload-pack",
  "--template",
  "--jobs",
  "--filter",
  "--shallow-since",
  "--shallow-exclude",
  "--server-option",
  "--bundle-uri",
  "--revision",
]);
const UNNAMED = /[*?[{$`%!]/;
const WILD = /[*?[]/;
const CONTENTS = /(?:^|[/\\])(?:\.{1,2})?$/;

function trimSlashes(text) {
  let end = text.length;
  while (end > 0 && (text[end - 1] === "/" || text[end - 1] === "\\")) {
    end -= 1;
  }
  return text.slice(0, end);
}

function lastPart(path) {
  const trimmed = trimSlashes(path);
  const slash = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf("\\"));
  return trimmed.slice(slash + 1);
}

export function plainLeaf(path) {
  const leaf = lastPart(path);
  if (leaf === "" || leaf === "." || leaf === "..") return null;
  return UNNAMED.test(leaf) ? null : leaf;
}

export function leafJoiner(folder) {
  const separator = folder.includes("\\") ? "\\" : "/";
  const base = trimSlashes(folder);
  return (leaf) => (folder === "" ? leaf : `${base}${separator}${leaf}`);
}

function targetOption(arg) {
  const long = /^--([a-z-]+)(?:=(.*))?$/s.exec(arg);
  if (long !== null) {
    const named = "target-directory".startsWith(long[1]);
    return named ? { value: long[2] ?? null } : null;
  }
  const short = /^-[a-zA-Z]*?t(.*)$/s.exec(arg);
  if (short === null || arg.startsWith("--")) return null;
  return { value: short[1] === "" ? null : short[1] };
}

function transferArguments(name, args) {
  const operands = [];
  let folder = null;
  let afterDashes = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (!afterDashes && arg === "--") {
      afterDashes = true;
    } else if (afterDashes || !arg.startsWith("-")) {
      operands.push(arg);
    } else {
      const target = TARGET_DIR_TOOLS.has(name) ? targetOption(arg) : null;
      if (target !== null) {
        folder = target.value ?? args[(at += 1)] ?? null;
      } else if (FILTER_FLAGS.has(arg)) {
        at += 1;
      }
    }
  }
  return { operands, folder };
}

const NO_TARGET_FOLDER = /^(?:-[a-zA-Z]*T[a-zA-Z]*|--no-target-directory)$/;
const NO_DEREFERENCE = /^(?:-[a-zA-Z]*n[a-zA-Z]*|--no-dereference)$/;
const ENDS_INSIDE = /[/\\]\.?$/;

function replacedFolders(name, args, target) {
  if (name !== "mv" && name !== "ln") return [];
  const forced =
    args.some((arg) => NO_TARGET_FOLDER.test(arg)) ||
    (name === "ln" &&
      (args.some((arg) => NO_DEREFERENCE.test(arg)) ||
        !ENDS_INSIDE.test(target)));
  return [{ path: target, forced }];
}

function transferDrops(name, args) {
  const { operands, folder } = transferArguments(name, args);
  const linksHere = folder === null && operands.length === 1 && name === "ln";
  if (folder === null && operands.length < 2 && !linksHere) return null;
  const target = folder ?? (linksHere ? "." : operands.at(-1));
  const sources =
    folder === null && !linksHere ? operands.slice(0, -1) : operands;
  const writes = [target];
  const unnamed = [];
  const patterns = [];
  const join = leafJoiner(target);
  for (const source of sources) {
    const leaf = plainLeaf(source);
    if (leaf === null && WILD.test(lastPart(source))) {
      patterns.push(join(lastPart(source)));
    }
    if (leaf === null || CONTENTS.test(source)) unnamed.push(target);
    if (leaf === null) continue;
    const landed = join(leaf);
    writes.push(landed);
    unnamed.push(landed);
  }
  if (name === "cp" && args.some((arg) => NO_TARGET_FOLDER.test(arg))) {
    unnamed.push(target);
  }
  const over = folder === null ? replacedFolders(name, args, target) : [];
  return { writes, unnamed, patterns, over };
}

function unpacked(folder, members) {
  const join = leafJoiner(folder);
  const writes = [
    folder,
    ...members.map((member) => join(member.replace(/^\/+/, ""))),
  ];
  return { writes, unnamed: [folder] };
}

function readTarCluster(letters, args, at, found) {
  let next = at;
  for (let i = 0; i < letters.length; i += 1) {
    const letter = letters[i];
    if (letter === "x") found.extracts = true;
    if (letter === "O") found.stdout = true;
    if (!TAR_VALUE_LETTERS.has(letter)) continue;
    const attached = letters.slice(i + 1);
    const value = attached === "" ? args[(next += 1)] : attached;
    if (letter === "C") found.folder = value ?? found.folder;
    break;
  }
  return next;
}

function readOldTarBundle(args, found) {
  let next = 1;
  for (const letter of args[0]) {
    if (letter === "x") found.extracts = true;
    if (letter === "O") found.stdout = true;
    if (!TAR_VALUE_LETTERS.has(letter)) continue;
    if (letter === "C") found.folder = args[next] ?? found.folder;
    next += 1;
  }
  return next;
}

function readTarLong(args, at, found) {
  const arg = args[at];
  const equals = arg.indexOf("=");
  const name = equals === -1 ? arg : arg.slice(0, equals);
  const inline = equals === -1 ? null : arg.slice(equals + 1);
  if (name === "--extract" || name === "--get") found.extracts = true;
  if (name === "--to-stdout") found.stdout = true;
  const folds = name === "--one-top-level" || name === "--directory";
  const value = inline ?? (TAR_VALUE_FLAGS.has(name) ? args[at + 1] : null);
  if (folds && value !== null && value !== undefined) found.folder = value;
  return inline === null && TAR_VALUE_FLAGS.has(name) ? at + 1 : at;
}

function tarDrops(args) {
  if (args.length === 0) return null;
  const found = { extracts: false, stdout: false, folder: "." };
  const members = [];
  let at = args[0].startsWith("-") ? 0 : readOldTarBundle(args, found);
  for (; at < args.length; at += 1) {
    const arg = args[at];
    if (arg.startsWith("--")) at = readTarLong(args, at, found);
    else if (arg.startsWith("-") && arg.length > 1) {
      at = readTarCluster(arg.slice(1), args, at, found);
    } else members.push(arg);
  }
  if (!found.extracts || found.stdout) return null;
  return unpacked(found.folder, members);
}

function unzipDrops(args) {
  const operands = [];
  let folder = ".";
  let excluding = false;
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg.startsWith("-d")) {
      folder = arg.length > 2 ? arg.slice(2) : (args[(at += 1)] ?? folder);
      excluding = false;
    } else if (arg === "-x") excluding = true;
    else if (arg === "-P") at += 1;
    else if (UNZIP_READS.test(arg)) return null;
    else if (!arg.startsWith("-") && !excluding) operands.push(arg);
  }
  if (operands.length === 0) return null;
  return unpacked(folder, operands.slice(1));
}

export function dropTargets(name, args) {
  if (COPY_TOOLS.has(name)) return transferDrops(name, args);
  if (TAR_TOOLS.has(name)) return tarDrops(args);
  if (name === "unzip") return unzipDrops(args);
  return null;
}

function repositoryName(url) {
  const trimmed = trimSlashes(trimSlashes(url).replace(/\.git$/, ""));
  const cut = Math.max(trimmed.lastIndexOf("/"), trimmed.lastIndexOf(":"));
  return trimmed.slice(cut + 1);
}

function takesCloneValue(arg) {
  if (arg.startsWith("--")) return CLONE_VALUE_FLAGS.has(arg);
  return CLONE_VALUE_LETTERS.has(arg.at(-1));
}

export function cloneDrops(args) {
  const operands = [];
  const writes = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg.startsWith("--separate-git-dir")) {
      const equals = arg.indexOf("=");
      writes.push(
        equals === -1 ? (args[at + 1] ?? ".") : arg.slice(equals + 1),
      );
    }
    if (arg.startsWith("-") && arg !== "--") {
      if (takesCloneValue(arg)) at += 1;
    } else if (arg !== "--") operands.push(arg);
  }
  if (operands.length === 0) return null;
  const folder = operands[1] ?? repositoryName(operands[0]);
  if (folder === "") return null;
  return { writes: [...writes, folder], unnamed: [folder] };
}

const CURL_LOGS = [
  "--alt-svc",
  "--cookie-jar",
  "--dump-header",
  "--etag-save",
  "--hsts",
  "--libcurl",
  "--stderr",
  "--trace",
  "--trace-ascii",
];
const CURL_NAMES = new Map([
  ["--output", "output"],
  ["--output-dir", "folder"],
  ["--remote-name", "remote"],
  ["--remote-name-all", "remote"],
  ...CURL_LOGS.map((name) => [name, "log"]),
]);
const WGET_NAMES = [
  ["--output-document", "output"],
  ["--output-file", "log"],
  ["--append-output", "log"],
  ["--save-cookies", "log"],
  ["--rejected-log", "log"],
  ["--hsts-file", "log"],
  ["--directory-prefix", "folder"],
  ["--execute", "exec"],
  ["--spider", "spider"],
];
const WGET_SHORTEST_NAME = 8;
const WGET_SETTINGS = {
  outputdocument: "output",
  logfile: "log",
  savecookies: "log",
  dirprefix: "folder",
};
const VALUELESS = new Set(["remote", "spider"]);
const LONG_VALUES = new Set([
  "--body-file",
  "--ca-certificate",
  "--cacert",
  "--capath",
  "--cert",
  "--certificate",
  "--config",
  "--cookie",
  "--data",
  "--data-binary",
  "--data-raw",
  "--data-urlencode",
  "--form",
  "--header",
  "--input-file",
  "--key",
  "--load-cookies",
  "--netrc-file",
  "--pass",
  "--password",
  "--post-data",
  "--post-file",
  "--private-key",
  "--proxy",
  "--referer",
  "--upload-file",
  "--user",
  "--user-agent",
]);

const FETCHERS = {
  curl: {
    short: { o: "output", O: "remote", c: "log", D: "log" },
    valued: new Set("AbcCdDeEFhHKmoPQrtTuUwxXyYz"),
    long: (name) => CURL_NAMES.get(name),
    split: (arg) => arg === "--next" || arg === "-:",
    savesUrls: (roles) => roles.has("remote"),
    inFolder: true,
  },
  wget: {
    short: { O: "output", P: "folder", o: "log", a: "log", e: "exec" },
    valued: new Set("aABDeiIloOPQRtTUwX"),
    long: (name) =>
      name.length < WGET_SHORTEST_NAME
        ? undefined
        : WGET_NAMES.find(([full]) => full.startsWith(name))?.[1],
    split: () => false,
    savesUrls: (roles) => !roles.has("output") && !roles.has("spider"),
    inFolder: false,
  },
};

function readCluster(tool, args, at, found) {
  const cluster = args[at];
  for (let i = 1; i < cluster.length; i += 1) {
    const role = tool.short[cluster[i]];
    if (!tool.valued.has(cluster[i])) {
      if (role !== undefined) found.push([role]);
      continue;
    }
    const attached = cluster.slice(i + 1);
    const value = attached === "" ? args[at + 1] : attached;
    if (role !== undefined) found.push([role, value]);
    return attached === "" ? at + 1 : at;
  }
  return at;
}

function readLongOption(tool, args, at, found) {
  const arg = args[at];
  const equals = arg.indexOf("=");
  const role = tool.long(equals === -1 ? arg : arg.slice(0, equals));
  if (role === undefined) return LONG_VALUES.has(arg) ? at + 1 : at;
  if (equals !== -1) found.push([role, arg.slice(equals + 1)]);
  else if (VALUELESS.has(role)) found.push([role]);
  else found.push([role, args[at + 1]]);
  return equals === -1 && !VALUELESS.has(role) ? at + 1 : at;
}

function wgetSetting([role, value]) {
  if (role !== "exec") return [role, value];
  const [key, ...rest] = (value ?? "").split("=");
  const named = WGET_SETTINGS[key.trim().replace(/[-_]/g, "").toLowerCase()];
  return [named, rest.join("=").trim()];
}

function savedName(url) {
  const path = url.replace(/[?#].*$/, "");
  return path.includes("/") ? path.slice(path.lastIndexOf("/") + 1) : "";
}

function fetched(tool, args) {
  const options = [];
  const operands = [];
  for (let at = 0; at < args.length; at += 1) {
    const arg = args[at];
    if (arg.startsWith("--")) at = readLongOption(tool, args, at, options);
    else if (arg.startsWith("-")) at = readCluster(tool, args, at, options);
    else operands.push(arg);
  }
  const roles = new Map();
  for (const [role, value] of options.map(wgetSetting)) {
    if (!roles.has(role)) roles.set(role, []);
    roles.get(role).push(value);
  }
  const values = (role) =>
    (roles.get(role) ?? []).filter((value) => value && value !== "-");
  const folder = values("folder").at(-1);
  const placed = (files) =>
    folder === undefined ? files : files.map(leafJoiner(folder));
  const named = tool.savesUrls(roles)
    ? operands.map(savedName).filter((name) => name !== "")
    : [];
  const outputs = values("output");
  return [
    ...(tool.inFolder ? placed(outputs) : outputs),
    ...placed(named),
    ...values("log"),
  ];
}

export function downloadTargets(name, args) {
  if (!Object.hasOwn(FETCHERS, name)) return null;
  const tool = FETCHERS[name];
  const parts = [[]];
  for (const arg of args) {
    if (tool.split(arg)) parts.push([]);
    else parts.at(-1).push(arg);
  }
  return parts.flatMap((part) => fetched(tool, part));
}

const FIND_GLOBAL = /^-(?:[HLPEXdsx]+|O\d*|D)$/;
const FIND_OPENERS = new Set(["!", "(", ")", ","]);
const FIND_RUNS = new Set(["-exec", "-execdir", "-ok", "-okdir"]);
const FIND_PLAIN_TYPE = /^[fdl](?:,[fdl])*$/;
const FIND_COMBINERS = new Set(["!", "-not", "-o", "-or", ","]);
const FIND_NOT_FILTERS = new Set([
  "-a",
  "-and",
  "-d",
  "-daystart",
  "-delete",
  "-depth",
  "-fls",
  "-follow",
  "-fprint",
  "-fprint0",
  "-fprintf",
  "-ignore_readdir_race",
  "-ls",
  "-maxdepth",
  "-mindepth",
  "-mount",
  "-noignore_readdir_race",
  "-noleaf",
  "-not",
  "-nowarn",
  "-o",
  "-or",
  "-print",
  "-print0",
  "-printf",
  "-prune",
  "-quit",
  "-regextype",
  "-true",
  "-warn",
  "-xdev",
]);

function findStarts(args) {
  const starts = new Set();
  let at = 0;
  for (; at < args.length; at += 1) {
    const arg = args[at];
    if (arg === "-f") starts.add(args[(at += 1)] ?? ".");
    else if (arg === "-D") at += 1;
    else if (FIND_GLOBAL.test(arg) || arg === "--") continue;
    else if (arg.startsWith("-") || FIND_OPENERS.has(arg)) break;
    else starts.add(arg);
  }
  if (starts.size === 0) starts.add(".");
  return { starts: [...starts], at };
}

function commandEnd(args, from) {
  for (let at = from; at < args.length; at += 1) {
    if (args[at] === ";" || (args[at] === "+" && args[at - 1] === "{}")) {
      return at;
    }
  }
  return args.length;
}

export function readFind(args) {
  const { starts, at: from } = findStarts(args);
  const actions = [];
  const plain = !args.slice(from).some((arg) => FIND_COMBINERS.has(arg));
  let filtered = false;
  let typed = false;
  let skipsFiles = false;
  let filesOnly = false;
  let links = false;
  for (let at = from; at < args.length; at += 1) {
    const arg = args[at];
    if (FIND_RUNS.has(arg)) {
      const end = commandEnd(args, at + 1);
      const words = args.slice(at + 1, end);
      actions.push({ words, filtered, typed, filesOnly, links });
      at = end;
    } else if (arg === "-delete") {
      actions.push({ words: null, filtered: filtered || skipsFiles, typed });
    } else if (arg === "-type" && FIND_PLAIN_TYPE.test(args[at + 1] ?? "")) {
      typed = true;
      skipsFiles ||= plain && args[at + 1] === "d";
      links ||= args[at + 1].includes("l");
      filesOnly ||= plain && args[at + 1] === "f";
      at += 1;
    } else if (arg.startsWith("-") && !FIND_NOT_FILTERS.has(arg)) {
      filtered = true;
    }
  }
  return { starts, actions };
}
