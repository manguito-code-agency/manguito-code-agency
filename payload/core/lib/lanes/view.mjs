import { createHash } from "node:crypto";
import {
  constants,
  copyFileSync,
  lstatSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  readlinkSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { canonicalPath } from "../canonical-path.mjs";
import { removeTree } from "../fs-retry.mjs";
import { SCANNED_PATHSPECS } from "../hooks/comments-scan.mjs";
import { readRegularFile } from "../hooks/regular-file.mjs";
import { nulList } from "./git.mjs";
import { LaneError } from "./paths.mjs";

const FILESYSTEM_KEYS = [
  "filemode",
  "ignorecase",
  "precomposeunicode",
  "symlinks",
];
const LINE_KEYS = ["autocrlf", "eol"];
const LINE_VALUE = /^(?:true|false|input|lf|crlf|native)$/i;
const INSTALL_FOLDERS = [
  "node_modules",
  ".pnpm-store",
  ".yarn",
  ".venv",
  ".gradle",
  "Pods",
];
const LITTER = [".DS_Store", "Thumbs.db"];
const NOT_WORK = [
  ...INSTALL_FOLDERS.flatMap((name) => [`**/${name}`, `**/${name}/**`]),
  ...LITTER.map((name) => `**/${name}`),
].map((glob) => `:(exclude,glob)${glob}`);
const PATCH_ARGS = [
  "-r",
  "-p",
  "--binary",
  "--full-index",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--no-renames",
  "--unified=3",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--submodule=short",
  "--ignore-submodules=none",
];
const ADDED_ARGS = [
  "-r",
  "-p",
  "-U0",
  "--no-renames",
  "--diff-filter=MT",
  "--no-color",
  "--no-ext-diff",
  "--no-textconv",
  "--text",
  "--src-prefix=a/",
  "--dst-prefix=b/",
  "--ignore-submodules=all",
];
const SKIPPED_FOLDERS = new Set([".git", ...INSTALL_FOLDERS]);
const VIEW_PREFIX = "mca-lane-view-";
const VIEW_NAME = /^mca-lane-view-(\d+)-[A-Za-z0-9]{6}$/;
const VIEW_HEAD = "ref: refs/heads/mca-view\n";
const TREE_ARGS = ["-r", "-z", "--no-renames", "--ignore-submodules=none"];
const MAX_HASHED_BYTES = 32 * 1024 * 1024;

const statOf = (path) => lstatSync(path, { throwIfNoEntry: false });

export function copyGitInfo(main, mainDir, info) {
  for (const name of ["exclude", "attributes"]) {
    const path = main.attempt("rev-parse", "--git-path", `info/${name}`);
    if (path === null) continue;
    const source = resolve(mainDir, path);
    if (statSync(source, { throwIfNoEntry: false })?.isFile() !== true) {
      continue;
    }
    mkdirSync(info, { recursive: true });
    copyFileSync(source, join(info, name));
  }
}

export function lineSettings(main) {
  return LINE_KEYS.flatMap((key) => {
    const value = main.attempt("config", "--get", `core.${key}`);
    return value !== null && LINE_VALUE.test(value) ? [[key, value]] : [];
  });
}

function viewConfig(main, format) {
  const lines = [
    "[core]",
    `\trepositoryformatversion = ${format === "sha1" ? 0 : 1}`,
    "\tbare = false",
    "\tlogallrefupdates = false",
    "\tcommitgraph = false",
  ];
  for (const key of FILESYSTEM_KEYS) {
    const value = main.attempt("config", "--type=bool", "--get", `core.${key}`);
    if (value !== null) lines.push(`\t${key} = ${value}`);
  }
  for (const [key, value] of lineSettings(main)) {
    lines.push(`\t${key} = ${value}`);
  }
  if (format !== "sha1") lines.push("[extensions]", "\tobjectformat = sha256");
  return `${lines.join("\n")}\n`;
}

function writeAlternates(folder, alternates) {
  mkdirSync(join(folder, "info"), { recursive: true });
  writeFileSync(
    join(folder, "info", "alternates"),
    `${alternates.join("\n")}\n`,
  );
}

function build(folder, { main, mainDir, dir, store }) {
  const [format, objects] = main
    .run("rev-parse", "--show-object-format", "--git-path", "objects")
    .trim()
    .split("\n");
  writeFileSync(join(folder, "HEAD"), VIEW_HEAD);
  writeFileSync(join(folder, "config"), viewConfig(main, format));
  mkdirSync(join(folder, "refs"));
  const trusted = [resolve(mainDir, objects)];
  if (statOf(store)?.isDirectory() === true) trusted.push(store);
  writeAlternates(join(folder, "objects"), trusted);
  writeAlternates(join(folder, "history"), [
    ...trusted,
    join(dir, ".git", "objects"),
  ]);
  copyGitInfo(main, mainDir, join(folder, "info"));
  const shallow = join(dir, ".git", "shallow");
  if (statOf(shallow)?.isFile()) {
    copyFileSync(shallow, join(folder, "shallow"));
  }
}

const holdsFiles = (path) =>
  statOf(path)?.isDirectory() === true && readdirSync(path).length > 0;

export function fingerprint(path) {
  const stat = statOf(path);
  if (stat?.isSymbolicLink()) return `link:${readlinkSync(path)}`;
  if (stat?.isFile() !== true) return null;
  if (stat.size > MAX_HASHED_BYTES) return `size:${stat.size}`;
  return createHash("sha256").update(readFileSync(path)).digest("hex");
}

function realFolder(path) {
  mkdirSync(path, { recursive: true, mode: 0o700 });
  if (statOf(path)?.isDirectory() !== true) {
    throw new LaneError(`refusing ${path}: it must be a real folder`);
  }
}

function keepObjects(from, store) {
  realFolder(dirname(store));
  realFolder(store);
  for (const name of readdirSync(from).filter((entry) => entry !== "info")) {
    realFolder(join(store, name));
    for (const file of readdirSync(join(from, name))) {
      const target = join(store, name, file);
      if (statOf(target)?.isFile()) continue;
      rmSync(target, { force: true });
      copyFileSync(join(from, name, file), target, constants.COPYFILE_EXCL);
    }
  }
}

function closedFolder(dir, rel = ".") {
  const path = join(dir, rel);
  if ((lstatSync(path).mode & 0o500) !== 0o500) return rel;
  for (const entry of readdirSync(path, { withFileTypes: true })) {
    if (!entry.isDirectory() || SKIPPED_FOLDERS.has(entry.name)) continue;
    const found = closedFolder(dir, join(rel, entry.name));
    if (found !== null) return found;
  }
  return null;
}

function refuseClosed(dir) {
  if (process.platform === "win32") return;
  const closed = closedFolder(dir);
  if (closed === null) return;
  throw new LaneError(
    `the folder ${closed} of the lane cannot be read, so its files would be skipped; run chmod u+rx on it and try again`,
  );
}

function viewOf(folder, { at, dir, store }) {
  const pinned = [`--git-dir=${folder}`, `--work-tree=${dir}`];
  const objects = { GIT_OBJECT_DIRECTORY: join(folder, "objects") };
  const repo = at(dir, pinned, objects);
  const history = at(dir, pinned, {
    GIT_OBJECT_DIRECTORY: join(folder, "history"),
  });
  const submodules = () =>
    nulList(repo.run("ls-files", "-s", "-z"))
      .filter((entry) => entry.startsWith("160000 "))
      .map((entry) => entry.slice(entry.indexOf("\t") + 1));
  const names = (from, to, { source = repo, args = [] } = {}) =>
    nulList(
      source.run("diff-tree", ...TREE_ARGS, ...args, "--name-only", from, to),
    );
  return {
    history,
    names,
    snapshot(base) {
      refuseClosed(dir);
      repo.run("read-tree", base);
      const skipped = submodules().map((rel) => `:(exclude,literal)${rel}`);
      repo.run("add", "-A", "--", ".", ...skipped);
      return repo.run("write-tree").trim();
    },
    filledSubmodules: () =>
      submodules().filter((rel) => holdsFiles(join(dir, rel))),
    added: (base, tree) => ({
      files: names(base, tree, { args: ["--diff-filter=A"] }),
      patch: repo.run(
        "diff-tree",
        ...ADDED_ARGS,
        base,
        tree,
        "--",
        ...SCANNED_PATHSPECS,
      ),
    }),
    patch(base, tree) {
      const file = join(folder, "changes.patch");
      repo.run("diff-tree", ...PATCH_ARGS, `--output=${file}`, base, tree);
      return statSync(file).size === 0 ? null : file;
    },
    ignored() {
      const found = repo.run(
        "ls-files",
        "-z",
        "--others",
        "--ignored",
        "--exclude-standard",
        "--",
        ".",
        ...NOT_WORK,
      );
      return Object.fromEntries(
        nulList(found).map((rel) => [rel, fingerprint(join(dir, rel))]),
      );
    },
    flagged() {
      const own = join(dir, ".git");
      const names = readdirSync(own).filter(
        (name) => name === "index" || name.startsWith("sharedindex."),
      );
      for (const name of names) {
        if (statOf(join(own, name))?.isFile() !== true) continue;
        copyFileSync(join(own, name), join(folder, name));
      }
      const listed = at(dir, pinned, {
        ...objects,
        GIT_INDEX_FILE: join(folder, "index"),
      }).run("ls-files", "-v", "-z");
      return nulList(listed)
        .filter((entry) => /^[a-zS] /.test(entry))
        .map((entry) => entry.slice(2));
    },
    keep: () => keepObjects(join(folder, "objects"), store),
  };
}

function isGone(pid) {
  try {
    process.kill(pid, 0);
    return false;
  } catch (error) {
    return error.code === "ESRCH";
  }
}

export function isAbandoned(path, name, pattern, uid) {
  const match = pattern.exec(name);
  if (match === null || !isGone(Number(match[1]))) return false;
  const stat = statOf(path);
  if (stat?.isDirectory() !== true) return false;
  return uid === undefined || stat.uid === uid;
}

const isLeftover = (path, name, uid) =>
  isAbandoned(path, name, VIEW_NAME, uid) &&
  readRegularFile(join(path, "HEAD")) === VIEW_HEAD;

export function sweepViews(base = tmpdir(), uid = process.getuid?.()) {
  for (const name of readdirSync(base)) {
    const path = join(base, name);
    if (!isLeftover(path, name, uid)) continue;
    try {
      removeTree(path);
    } catch {
      continue;
    }
  }
}

export function withView(options, use) {
  const prefix = join(tmpdir(), `${VIEW_PREFIX}${process.pid}-`);
  const folder = canonicalPath(mkdtempSync(prefix));
  try {
    build(folder, options);
    return use(viewOf(folder, options));
  } finally {
    removeTree(folder);
  }
}
