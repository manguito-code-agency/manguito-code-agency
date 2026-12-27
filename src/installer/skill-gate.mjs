import { lstatSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { claudeLink, skillRoot } from "./lock-guard.mjs";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";
import {
  consentState,
  isGatedSkill,
} from "../../payload/core/lib/state/program-consent.mjs";
import {
  frontmatterProblem,
  stripFrontmatterKeys,
} from "./program-frontmatter.mjs";

export const isProgramPath = (rel, program) =>
  program.some((prefix) => rel.startsWith(prefix));

export function gateOf(payloadRoot, name) {
  if (!isGatedSkill(name)) return null;
  const file = join(payloadRoot, "core", "skills-catalog.json");
  const found = JSON.parse(readFileSync(file, "utf8")).skills.find(
    (entry) => entry.name === name,
  );
  return {
    program: found?.program ?? [],
    keys: found?.programFrontmatter ?? [],
  };
}

export function isBarred(workspace, name, engineDir) {
  if (!isGatedSkill(name)) return false;
  const engineDirs = engineDir === null ? [] : [engineDir];
  return consentState(workspace, name, { engineDirs }) !== "allowed";
}

export function mayRegisterHook(content, keys) {
  if (keys.length === 0) return false;
  return (
    frontmatterProblem(content, keys) !== null ||
    stripFrontmatterKeys(content, keys) !== content
  );
}

function hookFileIn(dir, keys) {
  try {
    const content = readFileSync(join(dir, "SKILL.md"));
    return mayRegisterHook(content, keys) ? ["SKILL.md"] : [];
  } catch {
    return [];
  }
}

export function exposedIn(dir, gate) {
  if (statSync(dir, { throwIfNoEntry: false })?.isDirectory() !== true) {
    return [];
  }
  const programs = gate.program.filter(
    (prefix) =>
      lstatSync(join(dir, ...prefix.split("/").filter(Boolean)), {
        throwIfNoEntry: false,
      }) !== undefined,
  );
  return [...programs, ...hookFileIn(dir, gate.keys)];
}

function realOrNull(path) {
  try {
    return canonicalPath(path);
  } catch {
    return null;
  }
}

export function exposedCopy({ workspace, payloadRoot, name, engineDir }) {
  if (!isBarred(workspace, name, engineDir)) return null;
  const link = claudeLink(name);
  const abs = join(workspace, link);
  const real = realOrNull(abs);
  if (real === null || real === realOrNull(join(workspace, skillRoot(name)))) {
    return null;
  }
  const found = exposedIn(abs, gateOf(payloadRoot, name));
  return found.length === 0 ? null : { link, found: found.join(" and ") };
}

export function linkedParent(workspace, link) {
  const parts = link.split("/").slice(0, -1);
  return parts
    .map((_, index) => parts.slice(0, index + 1).join("/"))
    .find((rel) =>
      lstatSync(join(workspace, rel), {
        throwIfNoEntry: false,
      })?.isSymbolicLink(),
    );
}

export function remainingScripts({ workspace, payloadRoot, name, engineDir }) {
  const copy = exposedCopy({ workspace, payloadRoot, name, engineDir });
  if (copy === null) return [];
  return [
    `the scripts remain: ${copy.link} still holds ${copy.found} while consent is not allowed, so delete them there yourself, or replace the link with a real folder and run mca update`,
  ];
}
