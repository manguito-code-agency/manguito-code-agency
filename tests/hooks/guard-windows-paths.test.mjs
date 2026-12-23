import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import { variableReadings } from "../../payload/core/lib/hooks/variables.mjs";
import { createWideValues } from "../../payload/core/lib/hooks/wide-values.mjs";
import { slashedDrivePath } from "../../payload/core/lib/hooks/msys-paths.mjs";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor } from "../helpers/guard-tables.mjs";
import { nativePath, windowsOnly } from "../helpers/platform.mjs";

const HOME = "C:\\work\\sam";

const resolved = [
  ["rm -rf $H", "H=$HOME; rm -rf $H", "rm -rf C:/work/sam"],
  ["a quoted value", `D="${HOME}"; rm -rf "$D"`, 'rm -rf "C:/work/sam"'],
  ["a single-quoted value", `D='${HOME}'; rm -rf $D`, "rm -rf C:/work/sam"],
  ["a profile value", 'D="$USERPROFILE"; rm -rf $D', "rm -rf C:/work/sam"],
];

test("a Windows drive path in a variable is followed", () => {
  for (const [name, command, expected] of resolved) {
    const readings = variableReadings(
      command,
      HOME,
      undefined,
      createWideValues(),
    );
    assert.ok(
      readings.some((reading) => reading.includes(expected)),
      `${name}: ${readings.join(" | ")}`,
    );
  }
});

test("only a backslashed drive path is rewritten", () => {
  const table = [
    ["C:\\a\\b", "C:/a/b"],
    ["a\\b", "a\\b"],
    ["/srv/sam", "/srv/sam"],
  ];
  for (const [value, expected] of table) {
    assert.equal(slashedDrivePath(value), expected);
  }
});

describe("quoted Windows paths", windowsOnly("drive letters"), () => {
  const world = makeHookWorld();
  after(() => world.cleanup());
  const folder = nativePath(`${world.workspace}/.agents`);
  const home = nativePath(world.home);
  defineRows(
    harnessesFor(guardDriver(world)),
    [
      [
        "a kit write by variable",
        `D="${folder}"; echo x > $D/kit.json`,
        "deny",
      ],
      ["a home delete by variable", `D="${home}"; rm -rf "$D"`, "deny"],
      ["a home delete by profile", 'rm -rf "$USERPROFILE"', "deny"],
    ],
    world.workspace,
  );
});
