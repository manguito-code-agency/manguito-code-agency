import { after, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  rmSync,
  truncateSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import {
  diagrams,
  mermaidFences,
  svgProblems,
} from "../../payload/core/lib/hooks/gates/diagrams.mjs";
import { root } from "../helpers/genericity-patterns.mjs";

const workspaces = [];
after(() =>
  workspaces.forEach((dir) => rmSync(dir, { recursive: true, force: true })),
);

const fence = (body, marker = "```") =>
  `${marker}mermaid\n${body}\n${marker}\n`;
const OLD = fence("graph TD; A-->B");
const NEW = fence("graph TD; C-->D");
const SVG = '<svg xmlns="http://www.w3.org/2000/svg">';

function put(dir, rel, text) {
  const path = join(dir, rel);
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, text);
  return path;
}

function world(committed = {}) {
  const workspace = mkdtempSync(join(tmpdir(), "mca-diagrams-"));
  workspaces.push(workspace);
  const repo = join(workspace, "alpha");
  mkdirSync(repo);
  const git = (...args) =>
    execFileSync("git", ["-C", repo, ...args], { stdio: "ignore" });
  git("init", "-q");
  for (const [rel, text] of Object.entries(committed)) put(repo, rel, text);
  git("add", "-A");
  git(
    "-c",
    "user.name=t",
    "-c",
    "user.email=t@example.com",
    "commit",
    "-qm",
    "base",
    "--allow-empty",
  );
  const run = (path, tool = "write") =>
    diagrams.run({ tool, paths: [path] }, { workspace })?.message ?? "";
  return { workspace, repo, run };
}

test("the gate is a warn-only post-tool gate", () => {
  const w = world();
  const event = {
    tool: "edit",
    paths: [put(w.repo, "README.md", NEW)],
  };
  assert.equal(diagrams.key, "diagrams");
  assert.deepEqual(diagrams.events, ["post-tool"]);
  assert.equal(diagrams.run(event, { workspace: w.workspace }).action, "warn");
});

for (const [rel, text] of [
  ["README.md", NEW],
  ["docs/deep/flow.md", NEW],
  ["CONTRIBUTING.md", fence("sequenceDiagram", "~~~~")],
  [".github/CONTRIBUTING.md", NEW],
  ["docs/list.md", "- step\n\n      ```mermaid\n      graph LR\n      ```\n"],
]) {
  test(`a new mermaid fence in ${rel} is flagged with the fix`, () => {
    const w = world();
    const message = w.run(put(w.repo, rel, text));
    assert.match(message, new RegExp(`alpha/${rel}.*line \\d`));
    assert.match(message, /diagram-design skill[^]*<picture>/);
    assert.match(message, /templates\/public-diagrams\.md/);
  });
}

for (const [name, text] of [
  ["a fence that was already there", `intro\n\n${OLD}\nmore\n`],
  [
    "a mermaid example inside another fence",
    `${OLD}\n\`\`\`\`md\n${NEW}\`\`\`\`\n`,
  ],
  ["another language", `${OLD}\n\`\`\`js\nmermaid();\n\`\`\`\n`],
]) {
  test(`${name} is silent`, () => {
    const w = world({ "README.md": OLD });
    assert.equal(w.run(put(w.repo, "README.md", text), "edit"), "");
  });
}

test("only the added or changed fence is named", () => {
  const w = world({ "README.md": OLD });
  const added = w.run(put(w.repo, "README.md", `${OLD}\n${NEW}`));
  assert.match(added, /\(line 5\)/);
  const changed = w.run(put(w.repo, "README.md", NEW));
  assert.match(changed, /\(line 1\)/);
  assert.match(w.run(put(w.repo, "README.md", OLD + OLD)), /\(line 4\)/);
});

test("state briefs, harness folders, ignored files and loose files are silent", () => {
  const w = world({ ".gitignore": "scratch.md\n" });
  for (const path of [
    put(w.workspace, ".agents/state/human-plan/t/flows.md", NEW),
    put(w.repo, ".agents/state/human-plan/t/flows.md", NEW),
    put(w.repo, ".claude/notes.md", NEW),
    put(w.repo, "scratch.md", NEW),
    put(w.workspace, "loose.md", NEW),
    put(w.repo, "src/flow.txt", NEW),
    join(w.repo, "gone.md"),
  ]) {
    assert.equal(w.run(path), "", path);
  }
});

test("other tools are ignored", () => {
  const w = world();
  assert.equal(w.run(put(w.repo, "README.md", NEW), "read"), "");
});

for (const [name, body, rule] of [
  ["a script", "<script>alert(1)</script>", "script"],
  ["an event handler", '<rect onload="x()"/>', "event-handler"],
  [
    "a remote image",
    '<image href="https://x.invalid/a.png"/>',
    "external-resource",
  ],
  [
    "a remote link",
    '<a href="https://x.invalid/"><rect/></a>',
    "external-resource",
  ],
  ["a css import", "<style>@import 'a.css';</style>", "css-import"],
  ["foreign content", "<foreignObject/>", "element-not-allowed"],
]) {
  test(`a diagram with ${name} is flagged from the file and from its page`, () => {
    const w = world();
    const svg = put(w.repo, "docs/diagrams/a-dark.svg", `${SVG}${body}</svg>`);
    assert.ok(svgProblems(svg).includes(rule), svgProblems(svg).join());
    assert.match(w.run(svg), /a-dark\.svg is not safe to publish/);
    const page = put(
      w.repo,
      "docs/a.md",
      '<source srcset="diagrams/a-dark.svg">\n',
    );
    assert.match(w.run(page), /docs\/diagrams\/a-dark\.svg is not safe/);
  });
}

test("a diagram over the size cap is flagged", () => {
  const w = world();
  const svg = put(w.repo, "a-light.svg", `${SVG}</svg>`);
  truncateSync(svg, 5 * 1024 * 1024 + 1);
  assert.match(w.run(put(w.repo, "a.md", "![a](a-light.svg)\n")), /too-large/);
});

test("the repo's own diagrams and logos pass the safety check", () => {
  for (const folder of ["docs/diagrams", "docs/brand"]) {
    for (const name of readdirSync(join(root, folder))) {
      assert.deepEqual(svgProblems(join(root, folder, name)), [], name);
    }
  }
});

test("an unclosed mermaid fence still counts", () => {
  assert.deepEqual(mermaidFences("> ```mermaid\n> graph TD\n"), [
    { line: 1, body: "graph TD\n" },
  ]);
});
