import { after, describe } from "node:test";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor } from "../helpers/guard-tables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const harnesses = harnessesFor(guardDriver(world));

const sameEverywhere = (expected, commands) =>
  commands.map((command) => [command, command, expected]);

const consentDrops = [
  ...sameEverywhere("deny", [
    "cp x/impeccable-consent.md .agents/state/",
    "mv x/impeccable-consent.md .agents/state",
    "rsync -a x/design-taste-frontend-consent.md .agents/state",
    "cp -t .agents/state x/impeccable-consent.md",
    "install -m 644 x/impeccable-consent.md .agents/state/",
    "ln -s /tmp/impeccable-consent.md .agents/state/",
    "cd .agents/state && ln /tmp/impeccable-consent.md",
    "cd .agents/state && cp /tmp/impeccable-consent.md .",
  ]),
  ...sameEverywhere("ask", [
    "rsync x/ .agents/state/",
    "cp -r x/. .agents/state/",
    "cp x/*.md .agents/state/",
  ]),
  ...sameEverywhere("pass", [
    "cp notes.md .agents/state/",
    "mv notes.md .claude/",
    "cp .agents/kit.json /tmp/backup/",
    "cp .claude/settings.json backup.json",
    "cp -r docs/ .agents/state/references/",
    "cp src/* build/",
    "cp a.txt b.txt",
    "mv .agents/state/a.md .agents/state/b.md",
  ]),
];

const skillRewrites = [
  ...sameEverywhere("deny", [
    "cp -r upstream/impeccable .agents/skills/",
    "cp -R upstream/impeccable/ .agents/skills",
    "cp -r -t .agents/skills upstream/impeccable",
    "cp --target-directory=.agents/skills -r upstream/impeccable",
    "tar -xzf impeccable.tgz -C .agents/skills/impeccable",
    "unzip -d .agents/skills/impeccable x.zip",
    "unzip x.zip kit.json -d .agents",
    "git clone https://example.com/x/impeccable.git .agents/skills/impeccable",
    "cd .agents/skills && git clone git@example.com:x/impeccable.git",
    "git -C .agents/skills clone https://example.com/x/impeccable",
  ]),
  ...sameEverywhere("ask", [
    "tar -C .agents/skills -xzf impeccable.tgz",
    "tar xzf a.tgz -C .agents/skills",
    "tar xzfC a.tgz .agents/skills",
    "cd .agents/skills && tar -xf ../../a.tar",
    "unzip x.zip -d .agents/skills",
    "git clone https://example.com/x/impeccable.git .agents/skills",
  ]),
  ...sameEverywhere("pass", [
    "tar -czf out.tgz -C .agents skills",
    "tar -tzf a.tgz",
    "tar -xzf release.tgz",
    "tar -xzf a.tgz -C /tmp/x",
    "unzip -l x.zip -d .agents",
    "unzip -o x.zip -d dist",
    "git clone https://example.com/x/y.git",
    "git clone --depth 1 https://example.com/x/y.git vendor/y",
    "cp -r templates/.github .",
  ]),
];

describe("a copy into a kit folder is judged as folder/file", () => {
  defineRows(harnesses, consentDrops, ws);
});

describe("a one-command rewrite of a gated kit folder", () => {
  defineRows(harnesses, skillRewrites, ws);
});
