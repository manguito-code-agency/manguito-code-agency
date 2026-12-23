import { after, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { notify } from "../../payload/core/lib/hooks/gates/notify.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { engineCore, providerWorld } from "../helpers/provider-world.mjs";

const QUESTION = { event: "pre-tool", tool: "ask", content: "Pick one\nnow" };
const BLOCKED = { event: "stop", lastMessage: "Blocked: a decision" };

function gate(world, event, command = "") {
  const calls = [];
  const spawn = (file, args, options) => {
    const call = { file, args, options, input: "" };
    calls.push(call);
    const stdin = new PassThrough();
    stdin.on("data", (chunk) => (call.input += chunk));
    return { stdin, on: () => {}, unref: () => (call.detached = true) };
  };
  const result = notify.run(event, {
    workspace: world.ws,
    env: { MCA_ENGINE_HOME: world.engine },
    homedir: world.home,
    config: { enabled: true, command },
    spawn,
  });
  return { result, calls };
}

async function sent(calls) {
  await sleep(10);
  return calls.map((call) => JSON.parse(call.input));
}

describe("the notify gate and a provider", posixOnly("tools"), () => {
  let world;
  let bare;

  before(async () => {
    world = await providerWorld(["ping"]);
    bare = await providerWorld(["track"]);
  });

  after(() => {
    world.dispose();
    bare.dispose();
  });

  const PINGS = [
    ["a question", QUESTION, "Question waiting: Pick one"],
    ["a blocked stop", BLOCKED, "Blocked: a decision"],
  ];
  for (const [name, event, message] of PINGS) {
    test(`${name} is handed to provide notify send`, async () => {
      const { result, calls } = gate(world, event);
      assert.equal(result, null);
      assert.deepEqual(calls[0].args.slice(1), [
        "provide",
        "notify",
        "send",
        "--in",
        "-",
      ]);
      assert.match(calls[0].args[0], /bin[\\/]mca\.mjs$/);
      assert.deepEqual(
        [calls[0].options.detached, calls[0].options.stdio, calls[0].detached],
        [true, ["pipe", "ignore", "ignore"], true],
      );
      const [{ title, message: line }] = await sent(calls);
      assert.equal(line, message);
      assert.equal(title, "ws");
    });
  }

  const QUIET = [
    ["no notify provider", () => bare, BLOCKED],
    ["an event that is no ping", () => world, { event: "pre-tool" }],
    ["a folder with no lock", () => ({ ...world, ws: world.home }), QUESTION],
  ];
  for (const [name, at, event] of QUIET) {
    test(`${name}: nothing is spawned`, () => {
      assert.deepEqual(gate(at(), event).calls, []);
    });
  }

  test("gates.notify.command wins over the provider", () => {
    const { calls } = gate(world, QUESTION, "missing-program-for-this-test");
    assert.deepEqual(calls, []);
  });

  test("the real hook delivers the ping to the plugin", async () => {
    const kit = world.json(".agents/kit.json");
    kit.gates = { ...kit.gates, notify: { enabled: true } };
    writeFileSync(join(world.ws, ".agents/kit.json"), JSON.stringify(kit));
    const trusted = await world.cli([
      "init",
      "--yes",
      "--no-third-party",
      "--trust-kit-json",
    ]);
    assert.equal(trusted.code, 0, trusted.err);
    const input = JSON.stringify({
      cwd: world.ws,
      hook_event_name: "PreToolUse",
      tool_name: "AskUserQuestion",
      tool_input: { questions: [{ header: "Ship it", question: "Now?" }] },
    });
    const hook = spawnSync(
      process.execPath,
      [
        join(engineCore(world), "bin/mca.mjs"),
        "hook",
        "--harness",
        "claude",
        "--event",
        "pre-tool",
      ],
      {
        input,
        cwd: world.ws,
        env: {
          ...process.env,
          HOME: world.home,
          MCA_ENGINE_HOME: world.engine,
          CLAUDE_PROJECT_DIR: world.ws,
        },
        timeout: 60_000,
      },
    );
    assert.equal(hook.status, 0);
    const marker = join(world.ws, "pinged.json");
    for (let i = 0; i < 400 && !existsSync(marker); i += 1) await sleep(50);
    await sleep(100);
    const { job, input: request } = JSON.parse(readFileSync(marker, "utf8"));
    assert.equal(job, "send");
    assert.match(request.message, /^Question waiting: Ship it/);
  });
});
