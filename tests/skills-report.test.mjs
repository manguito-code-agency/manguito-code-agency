import { test } from "node:test";
import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { parseFrontmatter } from "../payload/core/lib/frontmatter.mjs";
import { root } from "./helpers/genericity-patterns.mjs";
import { embedImage } from "../payload/core/lib/report/embed.mjs";
import { runReportCommand } from "../payload/core/lib/report/cli.mjs";
import {
  capture,
  filledTemplate,
  roundsPage,
  makeReportWorkspace,
  REPORTS,
  writeAt,
} from "./report/helpers.mjs";

const skill = readFileSync(
  join(root, "payload", "skills", "mca-report", "SKILL.md"),
  "utf8",
);
const { body } = parseFrontmatter(skill);
const template = readFileSync(
  join(root, "payload", "core", "templates", "report.html"),
  "utf8",
);
const diagram = readFileSync(
  join(root, "tests", "fixtures", "report", "diagram-part.svg"),
  "utf8",
);

const required = [
  ["has the sections", /^## Style$/m],
  ["names who runs it", /^## Who runs it$\n\n`report-writer`/m],
  ["hands off a pdf", /pdf handoff[\s\S]*mca\.mjs report pdf <file>/],
  ["runs check", /mca\.mjs report check/],
  ["runs open", /mca\.mjs report open/],
  ["writes under reports", /\.agents\/state\/reports\//],
  ["doc output path", /\.agents\/state\/reports\/docs\/<name>\.html/],
  ["template path", /\.agents\/core\/templates\/report\.html/],
  ["Claude question tool", /AskUserQuestion/],
  ["Antigravity question tool", /ask_question/],
  ["marker file", /<workspace>\/\.diagram-design/],
  ["profile store", /~\/\.diagram-design\/profiles\/<slug>\.md/],
  ["marker content", /profile: <slug>/],
  [
    "four choices",
    /Default skin[\s\S]*Blueprint[\s\S]*Mono print[\s\S]*Graphite/,
  ],
  ["system fonts", /Font source: system/],
  ["id prefix", /d01-/],
  ["allowed script one", /self_check\.py/],
  ["allowed script two", /verify_geometry\.py/],
  ["allowed script three", /mermaid_extract\.py/],
  ["never export", /export_\*\.py/],
  ["missing skill line", /diagram-design is not installed; run mca update/],
  ["parts folder", /parts\//],
  ["relative links never start with a slash", /never `\/` or `\\`/],
  ["isolated python", /python3 -I/],
  ["slug pattern", /\[a-z0-9\]\[a-z0-9-\]\{0,63\}[\s\S]*OK before any path/],
  ["plain file names", /\[A-Za-z0-9\._-\]/],
  ["raster data images only", /never `image\/svg\+xml`/],
  ["rounds output path", /\.agents\/state\/reports\/<topic>\/rounds-<n>\.html/],
  ["rounds split output path", /rounds-<n>-<screen>\.html/],
  ["embed command", /mca\.mjs report embed <image>/],
  ["inline command", /mca\.mjs report inline <file>/],
  ["embed placeholder", /embed:<workspace-relative image path>/],
  ["rounds capture settings", /viewport only[\s\S]*device pixel ratio 1/],
  ["never edit installed skill", /\.agents\/skills\/diagram-design\//],
];

for (const [label, pattern] of required) {
  test(`mca-report ${label}`, () => {
    assert.match(body, pattern);
  });
}

for (const file of [
  "skills/mca-report/SKILL.md",
  "skills/mca-improve-design/SKILL.md",
  "core/WORKFLOW.md",
  "core/roles/planner.md",
]) {
  test(`${file} routes report pages to report-writer`, () => {
    assert.match(
      readFileSync(join(root, "payload", file), "utf8"),
      /`report-writer`/,
    );
  });
}

test("mca-report names no external font or script host", () => {
  assert.doesNotMatch(skill, /fonts\.googleapis|https?:\/\/\S+\.js/);
});

test("a rendered fixture page with a prefixed diagram passes report check", async () => {
  const workspace = makeReportWorkspace();
  const html = filledTemplate(template).replace(
    "<p>Text</p>",
    `<figure>${diagram}<figcaption>Flow</figcaption></figure>`,
  );
  writeAt(workspace, `${REPORTS}/docs/sample.html`, html);
  const io = capture();
  const code = await runReportCommand(
    ["--workspace", workspace, "check", `${REPORTS}/docs`],
    { cwd: workspace, ...io },
  );
  assert.equal(io.err.join(""), "");
  assert.equal(code, 0);
});

test("a rounds page with embedded captures and a split page passes report check and the template carries .pairs", async () => {
  const workspace = makeReportWorkspace();
  writeAt(workspace, "shots/a.jpg", Buffer.from([0xff, 0xd8, 0xff, 0xe0, 1]));
  const uri = embedImage({
    workspace,
    cwd: workspace,
    target: "shots/a.jpg",
  });
  writeAt(
    workspace,
    `${REPORTS}/ui/rounds-1.html`,
    roundsPage({ uris: [uri, uri] }),
  );
  writeAt(
    workspace,
    `${REPORTS}/ui/rounds-1-home.html`,
    roundsPage({ uris: [uri, uri], split: "rounds-1.html" }),
  );
  const io = capture();
  const code = await runReportCommand(
    ["--workspace", workspace, "check", `${REPORTS}/ui`],
    { cwd: workspace, ...io },
  );
  assert.equal(io.err.join(""), "");
  assert.equal(code, 0);
  assert.match(template, /\.pairs \{/);
});
