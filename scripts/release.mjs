import { execFileSync } from "node:child_process";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  realpathSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath, pathToFileURL } from "node:url";
import { releaseHash } from "./release-hash.mjs";

const PINS = "scripts/release-pins.json";
const PACKAGE = "package.json";
const RELEASES = "payload/core/releases.json";
const WHATS_NEW = "src/installer/whats-new.mjs";
const PLACEHOLDER = "{version}";
const NUMBER = "(?:0|[1-9]\\d*)";
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}$`);
const SUBJECT = /^(\w+)(?:\(([^)]*)\))?(!)?:\s*(.+)$/;
const SECTIONS = ["Breaking changes", "Features", "Fixes", "Other"];
const TYPE_SECTIONS = { feat: "Features", fix: "Fixes" };

class ReleaseError extends Error {}

function fail(message) {
  throw new ReleaseError(message);
}

function git(root, ...args) {
  return execFileSync("git", ["-C", root, ...args], {
    encoding: "utf8",
    stdio: ["ignore", "pipe", "pipe"],
    maxBuffer: 64 * 1024 * 1024,
  });
}

function gitSucceeds(root, ...args) {
  try {
    git(root, ...args);
    return true;
  } catch {
    return false;
  }
}

function newer(next, current) {
  const left = next.split(".").map(Number);
  const right = current.split(".").map(Number);
  const index = left.findIndex((part, at) => part !== right[at]);
  return index !== -1 && left[index] > right[index];
}

function literal(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function reader(root) {
  const tracked = new Set(git(root, "ls-files", "-z").split("\0"));
  return (file) => {
    const path = join(root, file);
    if (!tracked.has(file) || !lstatSync(path).isFile()) {
      fail(`${file} is not a tracked regular file`);
    }
    return readFileSync(path, "utf8");
  };
}

function parseJson(text, file) {
  try {
    return JSON.parse(text);
  } catch {
    return fail(`${file} is not valid JSON`);
  }
}

function checkRepository(root, next, current) {
  if (git(root, "status", "--porcelain", "--untracked-files=all") !== "") {
    fail("the tree is not clean; commit or stash first");
  }
  if (!VERSION.test(current)) {
    fail(`${PACKAGE} version ${current} is not X.Y.Z`);
  }
  if (!newer(next, current)) {
    fail(`${next} is not higher than the current version ${current}`);
  }
  if (!gitSucceeds(root, "symbolic-ref", "-q", "HEAD")) {
    fail("HEAD is detached; check out the release branch");
  }
  if (gitSucceeds(root, "rev-parse", "-q", "--verify", `refs/tags/v${next}`)) {
    fail(`tag v${next} already exists`);
  }
  const previous = `refs/tags/v${current}`;
  if (!gitSucceeds(root, "merge-base", "--is-ancestor", previous, "HEAD")) {
    fail(`tag v${current} is missing or is not an ancestor of HEAD`);
  }
}

function bumpPackage(text, current, next) {
  const field = new RegExp(
    `^(\\s*"version"\\s*:\\s*")${literal(current)}(")`,
    "m",
  );
  const bumped = text.replace(field, `$1${next}$2`);
  if (parseJson(bumped, PACKAGE).version !== next) {
    fail(`cannot move the version field of ${PACKAGE}`);
  }
  return bumped;
}

function readPins(read) {
  const pins = parseJson(read(PINS), PINS);
  const sound =
    Array.isArray(pins) &&
    pins.length > 0 &&
    pins.every(
      (pin) =>
        typeof pin?.file === "string" &&
        typeof pin?.pattern === "string" &&
        pin.pattern.includes(PLACEHOLDER),
    );
  if (!sound) {
    fail(
      `${PINS} must be a list of { file, pattern } with ${PLACEHOLDER} in each pattern`,
    );
  }
  return pins;
}

function movePins(read, current, next) {
  const originals = new Map();
  const files = new Map();
  const problems = [];
  const rows = [];
  for (const { file, pattern } of readPins(read)) {
    if (!originals.has(file)) {
      originals.set(file, read(file));
      files.set(file, originals.get(file));
    }
    const parts = pattern.split(PLACEHOLDER);
    const any = new RegExp(parts.map(literal).join("\\d+\\.\\d+\\.\\d+"), "g");
    const wanted = parts.join(current);
    const found = originals.get(file).match(any) ?? [];
    const stale = found.filter((match) => match !== wanted);
    if (found.length === 0) problems.push(`${file}: no match for ${pattern}`);
    if (stale.length > 0) {
      problems.push(
        `${file}: ${stale.join(", ")} is not at version ${current} (${pattern})`,
      );
    }
    files.set(
      file,
      files.get(file).replaceAll(wanted, () => parts.join(next)),
    );
    rows.push(`  ${file}: ${found.length} x ${pattern}`);
  }
  if (problems.length > 0) fail(`pins failed\n  ${problems.join("\n  ")}`);
  return { files, rows };
}

function addFingerprint(root, text, current) {
  const list = parseJson(text, RELEASES);
  if (typeof list?.releases !== "object" || list.releases === null) {
    fail(`${RELEASES} has no releases object`);
  }
  const { version, hash } = releaseHash(`v${current}`, root);
  if (version !== current) {
    fail(`tag v${current} holds package version ${version}`);
  }
  const recorded = list.releases[current];
  if (recorded === hash) return text;
  if (recorded !== undefined) {
    fail(`${RELEASES} records another fingerprint for ${current}`);
  }
  list.releases[current] = hash;
  return `${JSON.stringify(list, null, 2)}\n`;
}

async function checkWhatsNew(root, read, next) {
  read(WHATS_NEW);
  const { releaseRows } = await import(pathToFileURL(join(root, WHATS_NEW)));
  const row = releaseRows().find((entry) => entry.version === next);
  if (!row?.lines?.length) fail(`${WHATS_NEW} has no row for ${next}`);
}

function draftNotes(root, current, next) {
  const log = git(
    root,
    "log",
    "--no-merges",
    "-z",
    "--format=%h%n%s%n%b",
    `refs/tags/v${current}..HEAD`,
  );
  const sections = new Map(SECTIONS.map((title) => [title, []]));
  for (const record of log.split("\0").filter(Boolean)) {
    const [hash, subject, ...body] = record.split("\n");
    const [, type, scope, bang, description] = SUBJECT.exec(subject) ?? [];
    const breaking =
      bang !== undefined ||
      body.some((line) => /^BREAKING[ -]CHANGE:/.test(line));
    let title = TYPE_SECTIONS[type] ?? "Other";
    if (breaking) title = "Breaking changes";
    let entry = subject;
    if (title !== "Other" && description) {
      entry = scope ? `${scope}: ${description}` : description;
    }
    sections.get(title).push(`- ${entry} (${hash})`);
  }
  const blocks = [...sections]
    .filter(([, entries]) => entries.length > 0)
    .map(([title, entries]) => `## ${title}\n\n${entries.join("\n")}\n`);
  return [`# v${next}\n`, ...blocks].join("\n");
}

function quote(value) {
  return `'${value.replaceAll("'", "'\\''")}'`;
}

function mentions(root, current) {
  const skipped = ["tests", "pnpm-lock.yaml", RELEASES, WHATS_NEW];
  const args = ["grep", "-n", "-I", "-o", "-F", "-e", current, "--", "."];
  args.push(...skipped.map((path) => `:(exclude)${path}`));
  let found;
  try {
    found = git(root, ...args);
  } catch (error) {
    if (error.status === 1) return [];
    throw error;
  }
  const lines = found
    .trim()
    .split("\n")
    .map((line) => line.split(":").slice(0, 2).join(":"));
  return [...new Set(lines)];
}

function report({ root, current, next, notes, rows }) {
  const tag = `v${next}`;
  const left = mentions(root, current);
  return [
    `Release ${current} -> ${next} is prepared in the working tree. Nothing was committed, tagged or pushed.`,
    "",
    "Pins moved:",
    ...rows,
    "",
    git(root, "diff", "--stat").trimEnd(),
    "",
    `Still mentioning ${current}, left as written (check by hand):`,
    ...(left.length > 0 ? left.map((line) => `  ${line}`) : ["  none"]),
    "",
    `Draft notes: ${notes}`,
    "",
    "Run these yourself, after the gate passes:",
    "  git add -u",
    `  git commit -m "chore: release ${next}"`,
    "  git push origin HEAD",
    "",
    "Then, once CI is green on that commit:",
    `  git tag -a ${tag} -m ${tag}`,
    `  git push origin ${tag}`,
    `  gh release create ${tag} --verify-tag --title ${tag} --notes-file ${quote(notes)}`,
    "",
  ].join("\n");
}

export async function release(next, cwd) {
  if (!VERSION.test(next)) fail(`${next} is not a version of the form X.Y.Z`);
  const root = realpathSync(git(cwd, "rev-parse", "--show-toplevel").trim());
  const read = reader(root);
  const packageText = read(PACKAGE);
  const current = String(parseJson(packageText, PACKAGE).version);
  checkRepository(root, next, current);
  const { files, rows } = movePins(read, current, next);
  const pinned = files.get(PACKAGE) ?? packageText;
  files.set(PACKAGE, bumpPackage(pinned, current, next));
  files.set(RELEASES, addFingerprint(root, read(RELEASES), current));
  await checkWhatsNew(root, read, next);
  const notes = join(mkdtempSync(join(tmpdir(), "release-notes-")), "notes.md");
  writeFileSync(notes, draftNotes(root, current, next));
  for (const [file, text] of files) writeFileSync(join(root, file), text);
  return report({ root, current, next, notes, rows });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const args = process.argv.slice(2);
  if (args.length !== 1) {
    process.stderr.write("usage: release.mjs <version>\n");
    process.exit(2);
  }
  try {
    process.stdout.write(await release(args[0], process.cwd()));
  } catch (error) {
    const said = String(error.stderr ?? "").trim() || error.message;
    const reason = error instanceof ReleaseError ? said : said.split("\n")[0];
    process.stderr.write(`release: ${reason}\n`);
    process.exit(1);
  }
}
