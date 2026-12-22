import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { recommends } from "../../payload/core/lib/plugins/recommend.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { makeRequirementWorld } from "../helpers/requirement-world.mjs";

describe("recommend predicates", posixOnly("tools"), () => {
  const world = makeRequirementWorld();
  after(() => world.cleanup());
  world.box.mkdir("home/.example");
  const facts = {
    ...world.context(),
    homedir: world.home,
    hosts: new Set(["github.com"]),
    connectors: new Set(["tracker"]),
    stacks: new Set(["expo"]),
  };
  const yes = { gitRemoteHost: "github.com" };
  const no = { never: true };
  const rows = [
    ["no predicate", undefined, false],
    ["a remote host", yes, true],
    ["a host written in capitals", { gitRemoteHost: "GitHub.com" }, true],
    ["another host", { gitRemoteHost: "example.com" }, false],
    ["a connector", { connector: "tracker" }, true],
    ["a missing connector", { connector: "other" }, false],
    ["a stack", { stack: "expo" }, true],
    ["a missing stack", { stack: "web-ui" }, false],
    ["a tool on PATH", { tool: "gh" }, true],
    ["a missing tool", { tool: "nothing" }, false],
    ["a home path", { path: "~/.example/" }, true],
    ["a missing home path", { path: "~/.nothing/" }, false],
    ["never", no, false],
    ["any with one true", { any: [no, yes] }, true],
    ["any with none", { any: [no, no] }, false],
    ["all true", { all: [yes, { tool: "gh" }] }, true],
    ["all with one false", { all: [yes, no] }, false],
  ];
  for (const [name, predicate, want] of rows) {
    test(name, () => {
      assert.equal(recommends(predicate, facts), want);
      assert.equal(world.spawn.calls.length, 0);
    });
  }
});
