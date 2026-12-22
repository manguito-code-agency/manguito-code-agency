import { existsSync, realpathSync } from "node:fs";
import {
  dirname,
  isAbsolute,
  join,
  posix,
  relative,
  resolve,
  sep,
} from "node:path";
import { nulList } from "./git.mjs";

const COMMAND_KEY =
  /^(?:filter\..*\.(?:clean|smudge|process)|diff\..*\.(?:textconv|command)|diff\.external|merge\..*\.driver|core\.fsmonitor)$/s;
const HOOKS_KEY = "core.hookspath";
const SWITCH = /^(?:true|false|yes|no|on|off|[01])?$/i;
const HUSKY_STUBS = /(?<=.)\/_\/?$/;
const WORD_BREAKS = /[\s"'`;|&()<>={}$]+/;
const FILE_LIKE = /[./]/;

function insideMain(mainDir, path) {
  const full = resolve(mainDir, path);
  let existing = full;
  while (!existsSync(existing)) existing = dirname(existing);
  const real = join(realpathSync(existing), relative(existing, full));
  const inside = relative(realpathSync(mainDir), real).split(sep).join("/");
  const outside = inside.split("/")[0] === ".." || isAbsolute(inside);
  return outside ? null : inside;
}

function spellings(mainDir, word) {
  const root = `${mainDir.replaceAll("\\", "/")}/`.toLowerCase();
  const full = posix.normalize(word).replace(/\/$/, "");
  const written = full.toLowerCase().startsWith(root)
    ? full.slice(root.length)
    : full;
  return [written, insideMain(mainDir, full)]
    .filter((path) => path !== null && path !== "" && path !== ".")
    .map((path) => path.toLowerCase());
}

const touches = (path, changed) =>
  path === changed || path.startsWith(`${changed}/`);

function inCommand(mainDir, word) {
  const folder = word.includes("/");
  return spellings(mainDir, word).map((path) => {
    const file =
      FILE_LIKE.test(word) && !posix.isAbsolute(path)
        ? posix.basename(path)
        : null;
    return (changed) =>
      touches(path, changed) ||
      path.endsWith(`/${changed}`) ||
      file === posix.basename(changed) ||
      (folder &&
        (changed.startsWith(`${path}/`) || changed.startsWith(`${path}.`)));
  });
}

function underHooks(mainDir, value) {
  return spellings(mainDir, value.replace(HUSKY_STUBS, "")).map(
    (folder) => (changed) =>
      touches(folder, changed) || changed.startsWith(`${folder}/`),
  );
}

function runBy(mainDir, entry) {
  const at = entry.indexOf("\n");
  const key = entry.slice(0, at);
  const value = entry.slice(at + 1).replaceAll("\\", "/");
  if (at < 0 || SWITCH.test(value)) return [];
  if (key === HOOKS_KEY) return underHooks(mainDir, value);
  if (!COMMAND_KEY.test(key)) return [];
  return value.split(WORD_BREAKS).flatMap((word) => inCommand(mainDir, word));
}

export function configScripts(main, mainDir, changed) {
  const tests = nulList(main.run("config", "-z", "--list")).flatMap((entry) =>
    runBy(mainDir, entry),
  );
  return changed.filter((path) =>
    tests.some((runs) => runs(path.toLowerCase())),
  );
}
