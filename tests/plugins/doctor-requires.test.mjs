import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { AUTH_CHECK_MS } from "../../payload/core/lib/doctor/plugin-requires.mjs";
import { SIGNED_IN, fakeSpawn } from "../helpers/fake-spawn.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { screenTerminal } from "../helpers/screen-terminal.mjs";
import {
  ORG,
  makePluginWorld,
  manifestOf,
} from "../helpers/plugin-fixture.mjs";
import { auth, mcp, setting, tool } from "../helpers/requirement-world.mjs";

const REPO = `${ORG}/mca-plugin-gated`;
const SIGN_IN = auth({ help: { any: { command: "gh auth login" } } });

let world;

async function addPlugin(requires, extra) {
  world.publish(REPO, {
    manifest: manifestOf("gated", {
      contributes: {
        connectors: [
          {
            name: "example-http",
            type: "http",
            url: "https://mcp.example.com/mcp",
          },
        ],
      },
      requires,
    }),
  });
  const asked = requires.some((item) => item.kind === "config");
  const flags = asked ? ["--plugin-config", "gated.topic=alerts"] : [];
  const yes = extra === undefined ? ["--yes"] : [];
  const done = await world.cli(
    ["plugin", "add", REPO, ...yes, ...flags],
    extra,
  );
  assert.equal(done.code, 0, `${done.err}\n${done.out}`);
}

async function doctorLines(answers = SIGNED_IN) {
  const spawn = fakeSpawn(answers);
  const result = await world.cli(["doctor"], { spawn });
  const lines = result.out
    .split("\n")
    .filter((line) => line.slice(5).startsWith("plugin-requires:"));
  return { lines, spawn, result };
}

describe("doctor plugin-requires", posixOnly("tools"), () => {
  beforeEach(async () => {
    world = makePluginWorld();
    await world.init();
  });

  afterEach(() => world.dispose());

  test("met requirements are one OK line, sign-ins marked as online", async () => {
    await addPlugin([tool(), SIGN_IN, setting("topic", "slug")]);
    const { lines, spawn } = await doctorLines();
    assert.deepEqual(lines, [
      "OK   plugin-requires: gated: requirements met (sign-in checks may go online)",
    ]);
    const signIn = spawn.calls.find((call) => call.line === "gh auth status");
    assert.ok(signIn, spawn.calls.map((call) => call.line).join("\n"));
    assert.equal(AUTH_CHECK_MS, 5_000);
  });

  const UNMET = [
    [
      "a failed sign-in",
      { "gh auth status": { code: 1 } },
      /^WARN plugin-requires: gated: .*\(may go online\).*gated says, run: gh auth login/,
    ],
    [
      "an old tool",
      { "gh --version": { code: 0, stdout: "gh version 1.0.0" } },
      /^WARN plugin-requires: gated: .*2\.40/,
    ],
  ];
  for (const [name, answers, want] of UNMET) {
    test(`${name} is a warning with its help`, async () => {
      await addPlugin([tool(), SIGN_IN]);
      const { lines, result } = await doctorLines({
        ...SIGNED_IN,
        ...answers,
      });
      assert.equal(result.code, 0, result.out);
      assert.ok(
        lines.some((line) => want.test(line)),
        lines.join("\n"),
      );
      assert.ok(!lines.some((line) => line.startsWith("OK")));
    });
  }

  test("a harness sign-in is reported, never run", async () => {
    const { extra } = screenTerminal({
      reply: (question) => (question.startsWith("Install") ? "y" : "r"),
    });
    await addPlugin([mcp()], extra);
    const { lines, spawn } = await doctorLines();
    assert.deepEqual(lines, [
      "OK   plugin-requires: gated: sign-in for connector example-http is checked in your agent app; if you have not signed in: Claude Code: run /mcp in a new session and sign in to example-http",
    ]);
    assert.equal(spawn.calls.length, 0);
  });

  test("a plugin that needs nothing adds no line", async () => {
    await addPlugin([]);
    assert.deepEqual((await doctorLines()).lines, []);
  });
});
