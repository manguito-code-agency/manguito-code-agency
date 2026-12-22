import { lstatSync, mkdirSync } from "node:fs";
import { join, resolve } from "node:path";
import { writeThroughTemp } from "../fs-retry.mjs";
import { locate, ReportPathError } from "../report/paths.mjs";
import { UsageError } from "../report/pdf.mjs";
import { assertPlain } from "../safe-path.mjs";

const REFERENCES_REL = ".agents/state/references";

const NAME = /^[A-Za-z0-9][A-Za-z0-9_-]{0,63}$/;
const FOLDER_SEGMENT = /^[A-Za-z0-9._-]+$/;
const DOTS_ONLY = /^\.+$/;
const ROUND = /^[1-9]\d{0,2}$/;
const PHASES = ["before", "after"];

export function fileNames({ screen, state, phase, scheme }) {
  for (const [flag, value] of Object.entries({ screen, state })) {
    if (!NAME.test(value ?? "")) {
      throw new UsageError(
        `--${flag} takes letters, digits, - and _, at most 64`,
      );
    }
  }
  if (!PHASES.includes(phase)) {
    throw new UsageError("--phase takes before or after");
  }
  const suffix = scheme === "dark" ? "-dark" : "";
  return (size, extension) =>
    `${screen}-${state}-${size}-${phase}${suffix}.${extension}`;
}

function requestedFolder({ workspace, cwd, out, topic, round }) {
  const rounds = topic !== undefined || round !== undefined;
  if (rounds === (out !== undefined)) {
    throw new UsageError("pass --topic with --round, or --out");
  }
  if (!rounds) return { base: cwd, target: out };
  if (!NAME.test(topic ?? "") || !ROUND.test(round ?? "")) {
    throw new UsageError("--topic takes a plain name and --round 1 to 999");
  }
  const target = `${REFERENCES_REL}/${topic}/rounds/${round}`;
  return { base: workspace, target };
}

export function outputFolder(options) {
  const { base, target } = requestedFolder(options);
  const found = locate(options.workspace, base, target);
  if (found === null || !found.rel.startsWith(`${REFERENCES_REL}/`)) {
    throw new ReportPathError("outside-references", target);
  }
  const { root, rel } = found;
  const plain = (part) => FOLDER_SEGMENT.test(part) && !DOTS_ONLY.test(part);
  if (!rel.split("/").every(plain)) throw new ReportPathError("bad-name", rel);
  assertPlain(root, rel, { kind: "folder" });
  const abs = resolve(root, ...rel.split("/"));
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat !== undefined && !stat.isDirectory()) {
    throw new ReportPathError("not-a-folder", rel);
  }
  return { root, rel, abs };
}

export function writeImage({ root, rel, abs }, name, bytes) {
  assertPlain(root, rel, { kind: "folder" });
  mkdirSync(abs, { recursive: true });
  assertPlain(root, rel, { kind: "folder" });
  assertPlain(root, `${rel}/${name}`);
  writeThroughTemp(join(abs, name), bytes);
}
