import { lstatSync, realpathSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { isInside, relativePosix } from "../paths.mjs";
import { readRegularFile } from "../regular-file.mjs";
import { runGit } from "../../git/repo.mjs";
import { checkHtml, MAX_BYTES } from "../../report/check.mjs";
import { tokenize } from "../../report/tokenize.mjs";

const MARKDOWN = /\.(?:md|markdown)$/i;
const DIAGRAM = /-(?:light|dark)\.svg$/i;
const EMBEDDED =
  /(?:\b(?:src|srcset)\s*=\s*["']|\]\()([^"'()\s<>]+-(?:light|dark)\.svg)/gi;
const PRIVATE_FOLDER = /(?:^|\/)(?:node_modules|\.(?!github\/)[^/]+)\//;
const FENCE = /^[ \t>]*(`{3,}|~{3,})[ \t]*(.*)$/;
const UNSAFE_RULES = new Set([
  "attribute-name",
  "control-character",
  "css-import",
  "css-resource",
  "css-script",
  "css-url",
  "element-not-allowed",
  "event-handler",
  "external-resource",
  "link-network-path",
  "link-scheme",
  "script",
  "script-url",
  "unterminated-element",
  "unterminated-tag",
]);
const MAX_MARKDOWN_BYTES = 2 * 1024 * 1024;
const MAX_EMBEDDED = 24;

export function mermaidFences(text) {
  const found = [];
  let open = null;
  for (const [index, line] of text.split(/\r?\n/).entries()) {
    const match = FENCE.exec(line);
    if (open === null) {
      if (match === null) continue;
      const [, marker, info] = match;
      const mermaid = /^\{?\s*mermaid\b/i.test(info);
      open = { marker, mermaid, line: index + 1, body: [] };
    } else if (match?.[1].startsWith(open.marker) && match[2].trim() === "") {
      if (open.mermaid) found.push(open);
      open = null;
    } else {
      open.body.push(line.replace(/^[ \t>]+/, "").trimEnd());
    }
  }
  if (open?.mermaid) found.push(open);
  return found.map(({ line, body }) => ({ line, body: body.join("\n") }));
}

function addedFences(before, after) {
  const known = mermaidFences(before).map((fence) => fence.body);
  return mermaidFences(after).filter((fence) => {
    const at = known.indexOf(fence.body);
    if (at === -1) return true;
    known.splice(at, 1);
    return false;
  });
}

export function svgProblems(path) {
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat?.isFile()) return [];
  if (stat.size > MAX_BYTES) return ["too-large"];
  const text = readRegularFile(path, MAX_BYTES);
  if (text === null) return [];
  const rules = checkHtml(text)
    .map((entry) => entry.rule)
    .filter((rule) => UNSAFE_RULES.has(rule));
  const linksOut = tokenize(text).tags.some(
    (tag) =>
      tag.name === "a" &&
      tag.attrs.some(
        (attr) => /(?:^|:)href$/.test(attr.name) && !attr.value.startsWith("#"),
      ),
  );
  if (linksOut) rules.push("external-resource");
  return [...new Set(rules)].sort();
}

function locate(workspace, path) {
  let file;
  let root;
  try {
    file = realpathSync.native(path);
    root = realpathSync.native(workspace);
  } catch {
    return null;
  }
  const rel = relativePosix(root, file);
  if (rel === null || PRIVATE_FOLDER.test(rel)) return null;
  const toplevel = runGit(dirname(file), ["rev-parse", "--show-toplevel"]);
  if (!toplevel.ok) return null;
  const top = realpathSync.native(toplevel.out.trim());
  const repoRel = relativePosix(top, file);
  if (runGit(top, ["check-ignore", "-q", "--", repoRel]).ok) return null;
  return { file, rel, top, repoRel };
}

function mermaidWarning({ rel, top, repoRel }, text) {
  const committed = runGit(top, ["cat-file", "blob", `HEAD:${repoRel}`]);
  const added = addedFences(committed.out, text);
  if (added.length === 0) return null;
  const lines = added.map((fence) => fence.line).join(", ");
  return `Diagram gate: ${rel} has a new or changed mermaid diagram (line ${lines}) in public markdown. Draw it with the diagram-design skill as <name>-light.svg and <name>-dark.svg under docs/diagrams/ (or the repo's asset folder), embed them with <picture> and keep the text version in a collapsed <details>, as .agents/core/templates/public-diagrams.md shows. Without the skill, keep the text version only and say \`diagram-design is not installed; run mca update\`.`;
}

function embeddedDiagrams({ file, top }, text) {
  const targets = [...text.matchAll(EMBEDDED)]
    .map((match) => match[1])
    .filter((target) => !/^(?:[a-z][a-z0-9+.-]*:|\/)/i.test(target))
    .map((target) => resolve(dirname(file), target))
    .filter((target) => isInside(target, top));
  return [...new Set(targets)].slice(0, MAX_EMBEDDED);
}

function svgWarning(top, path) {
  const rules = svgProblems(path);
  if (rules.length === 0) return null;
  return `Diagram gate: ${relativePosix(top, path)} is not safe to publish (${rules.join(", ")}). Remove scripts, event handlers and external links or resources, and keep it under ${MAX_BYTES / 1024 / 1024} MiB.`;
}

function warningsFor(found) {
  if (DIAGRAM.test(found.file)) return [svgWarning(found.top, found.file)];
  if (!MARKDOWN.test(found.file)) return [];
  const text = readRegularFile(found.file, MAX_MARKDOWN_BYTES);
  if (text === null) return [];
  return [
    mermaidWarning(found, text),
    ...embeddedDiagrams(found, text).map((path) => svgWarning(found.top, path)),
  ];
}

export const diagrams = {
  key: "diagrams",
  events: ["post-tool"],
  run(event, ctx) {
    if (event.tool !== "write" && event.tool !== "edit") return null;
    const messages = event.paths
      .filter((path) => MARKDOWN.test(path) || DIAGRAM.test(path))
      .map((path) => locate(ctx.workspace, path))
      .filter(Boolean)
      .flatMap(warningsFor)
      .filter(Boolean);
    if (messages.length === 0) return null;
    return { action: "warn", message: messages.join("\n") };
  },
};
