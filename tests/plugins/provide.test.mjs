import { after, afterEach, before, describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawn as nodeSpawn } from "node:child_process";
import {
  existsSync,
  mkdirSync,
  readFileSync,
  readdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { dirname, join } from "node:path";
import { PassThrough } from "node:stream";
import { setTimeout as sleep } from "node:timers/promises";
import { checkProviders } from "../../payload/core/lib/doctor/providers.mjs";
import {
  pickProvider,
  providersOf,
  runProvide,
} from "../../payload/core/lib/plugins/provide.mjs";
import { stageProviderError } from "../../payload/core/lib/plugins/provider-error.mjs";
import { fakeChild } from "../helpers/fake-spawn.mjs";
import { makeSandbox } from "../helpers/installer-fixture.mjs";
import { posixOnly } from "../helpers/platform.mjs";
import { DOWN, ENTER, screenTerminal } from "../helpers/screen-terminal.mjs";
import { engineCore, providerWorld } from "../helpers/provider-world.mjs";

const PENDING = ".agents/state/tracker/pending";
const NOW = Date.parse("2026-01-02T03:04:05.000Z");
const PR = "https://example.com/pr/1";
const REQUESTS = ".agents/state/requests";

function providerSpawn(answer) {
  const calls = [];
  const spawn = (file, args, options) => {
    const child = fakeChild(answer);
    const call = { args, options, input: "" };
    child.stdin = new PassThrough();
    child.stdin.on("data", (chunk) => (call.input += chunk));
    calls.push(call);
    return child;
  };
  return Object.assign(spawn, { calls });
}

async function provide(world, argv, { answer = {}, stdin, ...extra } = {}) {
  const spawn = providerSpawn(answer);
  const out = [];
  const err = [];
  const input = new PassThrough();
  input.end(stdin ?? "");
  const code = await runProvide(argv, {
    spawn,
    stdin: input,
    out: (text) => out.push(text),
    err: (text) => err.push(text),
    now: () => NOW,
    cwd: world.ws,
    coreDir: engineCore(world),
    env: { MCA_ENGINE_HOME: world.engine },
    homedir: world.home,
    ...extra,
  });
  const text = out.join("");
  return {
    code,
    text,
    reply: text.startsWith("{") ? JSON.parse(text) : null,
    err: err.join(""),
    calls: spawn.calls,
  };
}

const says = (reply, code = 0) => ({ code, stdout: JSON.stringify(reply) });

function request(world, name, value) {
  writeFileSync(join(world.ws, name), JSON.stringify(value));
  return name;
}

const pending = (world) => {
  try {
    return readdirSync(join(world.ws, PENDING));
  } catch {
    return [];
  }
};

function put(world, rel, value = {}) {
  mkdirSync(dirname(join(world.ws, rel)), { recursive: true });
  writeFileSync(join(world.ws, rel), JSON.stringify(value));
  return rel;
}

const alive = (pid) => {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
};

async function until(check) {
  for (let i = 0; i < 400 && !check(); i += 1) await sleep(25);
  return check();
}

const STAGED = {
  status: "staged",
  entry: "2026-01-02-ENG-1-comment-1.md",
  reason: "offline",
  n: 1,
  target: "ENG",
  detail: "no network",
};
const CALL = { connector: "live", tool: "get_issue", arguments: { id: "E-1" } };
const AGENT = { status: "agent", entry: "read-get-E-1", call: CALL };

describe("provide with one tracker", posixOnly("tools"), () => {
  let world;

  before(async () => {
    world = await providerWorld(["track"]);
  });

  after(() => world.dispose());

  afterEach(() => {
    for (const rel of [".agents/state/tracker", REQUESTS, "pids.json"]) {
      rmSync(join(world.ws, rel), { recursive: true, force: true });
    }
  });

  test("the job, request and environment reach the script", async () => {
    const file = request(world, "in.json", { scope: "mine" });
    const run = await provide(world, ["tracker", "list", "--in", file], {
      answer: says({ status: "done", data: { issues: [] } }),
    });
    assert.deepEqual(
      [run.code, run.reply],
      [0, { status: "done", data: { issues: [] } }],
    );
    const [{ args, options, input }] = run.calls;
    assert.match(args[0], /plugins\/track\/bin\/provide\.mjs$/);
    assert.deepEqual(args.slice(1), ["list"]);
    assert.deepEqual(JSON.parse(input), { scope: "mine" });
    assert.equal(options.env.MCA_PROVIDER_STATE, ".agents/state/tracker/");
    assert.equal(options.shell, undefined);
  });

  const RESULTS = [
    ["flat", { entry: "e", ok: true, response: { a: 1 } }],
    ["wrapped", { entry: "e", result: { ok: true, response: { a: 1 } } }],
  ];
  for (const [name, file] of RESULTS) {
    test(`a ${name} --result file joins the request`, async () => {
      const run = await provide(
        world,
        ["tracker", "comment", "--result", request(world, "r.json", file)],
        { answer: says({ status: "done", data: {} }) },
      );
      assert.deepEqual(JSON.parse(run.calls[0].input), {
        entry: "e",
        result: { ok: true, response: { a: 1 } },
      });
    });
  }

  const PASSED = [
    ["done", { status: "done", data: { id: "E-2" } }, 0, 0],
    ["staged", STAGED, 0, 0],
    ["agent", { ...AGENT, remaining: 2 }, 0, 0],
    ["refused", { status: "refused", reason: "no" }, 1, 1],
    ["unsupported", { status: "unsupported" }, 2, 1],
  ];
  for (const [name, reply, exit, code] of PASSED) {
    test(`a ${name} reply passes`, async () => {
      const run = await provide(world, ["tracker", "list"], {
        answer: says(reply, exit),
      });
      assert.deepEqual([run.code, run.reply], [code, reply]);
    });
  }

  test("a server the kit held back for your own is not passed", async () => {
    const own = join(world.home, ".claude.json");
    writeFileSync(
      own,
      JSON.stringify({
        projects: { [world.ws]: { mcpServers: { live: { command: "x" } } } },
      }),
    );
    const run = await provide(world, ["tracker", "list"], {
      answer: says(AGENT),
    });
    rmSync(own);
    assert.equal(run.code, 1);
    assert.equal(run.reply.status, "refused");
    assert.equal(
      run.reply.reason,
      "the tracker provider track failed: the reply is not usable",
    );
  });

  const BAD = [
    ["not JSON", { stdout: "oops" }],
    ["an unknown status", says({ status: "ok" })],
    ["an extra key", says({ status: "done", data: {}, more: 1 })],
    ["data that is no object", says({ status: "done", data: [] })],
    ["a done that exits 1", says({ status: "done", data: {} }, 1)],
    ["an unknown staged reason", says({ ...STAGED, reason: "later" })],
    ["a path as an entry", says({ ...STAGED, entry: "../x" })],
    [
      "a connector the config did not compile",
      says({ ...AGENT, call: { ...CALL, connector: "idle" } }),
    ],
    [
      "a foreign connector",
      says({ ...AGENT, call: { ...CALL, connector: "other" } }),
    ],
    [
      "a tool the plugin denies",
      says({ ...AGENT, call: { ...CALL, tool: "delete_issue" } }),
    ],
    [
      "a tool that is no plain name",
      says({ ...AGENT, call: { ...CALL, tool: "a b" } }),
    ],
    ["free text in a call", says({ ...AGENT, call: { ...CALL, note: "do" } })],
    [
      "a huge reply",
      says({ status: "done", data: { x: "x".repeat(262_144) } }),
    ],
    ["a crash", { code: 3 }],
    ["a hang", { hang: true }],
  ];
  for (const [name, answer] of BAD) {
    test(`${name}: a read is refused and nothing is staged`, async () => {
      const run = await provide(world, ["tracker", "list"], {
        answer,
        timeoutMs: 20,
      });
      assert.equal(run.code, 1);
      assert.match(run.reply.reason, /^the tracker provider track failed: /);
      assert.deepEqual(pending(world), []);
    });
  }

  const WRITES = [
    [
      "comment",
      {
        issue: "#eng-1",
        body: "line\r\nnext\u001b[2J",
        pr: PR,
        branch: "b",
        repo: "app",
      },
      "ENG-1",
      "line\nnext[2J",
      /\nissue: ENG-1\nkey: comment:ENG-1:https:\/\/example.com\/pr\/1:[0-9a-f]{16}\npr: https:\/\/example.com\/pr\/1\nrepo: app\nbranch: b\nreason: provider-error\ntries: 0\ncreated: 2026-01-02T03:04:05.000Z\n/,
    ],
    [
      "create",
      { title: "A title", body: "words", assign: true },
      "new",
      "words",
      /\ntitle: A title\nassign: true\n/,
    ],
    ["move", { issue: "12", state: "done" }, "12", "done", /\njob: move\n/],
    [
      "link-pr",
      { issue: "ENG-2", pr: PR },
      "ENG-2",
      "Pull request",
      /\njob: link-pr\n/,
    ],
    [
      "comment",
      { issue: "2026-01-02-new-create-1.md", body: "after it" },
      "new",
      "after it",
      /\nafter: 2026-01-02-new-create-1\.md\n/,
    ],
    [
      "comment",
      { issue: "../x", body: "kept", repo: "../up", pr: "file:///x" },
      "new",
      "kept",
      /\ndetail: .*; issue given as \.\.\/x\n/,
    ],
  ];
  for (const [job, asked, issue, body, head] of WRITES) {
    test(`a crash stages the ${job} for ${issue}`, async () => {
      const file = request(world, "in.json", asked);
      const run = await provide(world, ["tracker", job, "--in", file], {
        answer: { code: 3 },
      });
      const name = `2026-01-02-${issue}-${job}-1.md`;
      assert.deepEqual(
        [run.code, run.reply.status, run.reply.entry, run.reply.reason],
        [0, "staged", name, "provider-error"],
      );
      const text = readFileSync(join(world.ws, PENDING, name), "utf8");
      assert.match(text, head);
      assert.ok(text.endsWith(`\n---\n${body}\n`), text);
    });
  }

  test("a second crash takes the next number", async () => {
    mkdirSync(join(world.ws, ".agents/state/tracker/done"), {
      recursive: true,
    });
    writeFileSync(
      join(world.ws, ".agents/state/tracker/done/2026-01-02-E-1-comment-1.md"),
      "x",
    );
    const file = request(world, "in.json", { issue: "E-1", body: "b" });
    const run = await provide(world, ["tracker", "comment", "--in", file], {
      answer: { code: 3 },
    });
    assert.equal(run.reply.entry, "2026-01-02-E-1-comment-2.md");
  });

  test("an entry the provider wrote before it died is not doubled", async () => {
    const own = "2026-01-02-E-1-comment-7.md";
    const file = request(world, "in.json", { issue: "E-1", body: "b" });
    const run = await provide(world, ["tracker", "comment", "--in", file], {
      spawn: () => {
        mkdirSync(join(world.ws, PENDING), { recursive: true });
        writeFileSync(
          join(world.ws, PENDING, own),
          "---\njob: comment\nissue: E-1\n---\nb\n",
        );
        const child = fakeChild({ code: 3 });
        child.stdin = new PassThrough();
        return child;
      },
    });
    assert.equal(run.reply.entry, own);
    assert.deepEqual(pending(world), [own]);
  });

  test("a linked staging folder refuses instead of writing", async () => {
    mkdirSync(join(world.ws, ".agents/state/tracker"), { recursive: true });
    symlinkSync(world.home, join(world.ws, PENDING));
    const file = request(world, "in.json", { issue: "E-1", body: "b" });
    const run = await provide(world, ["tracker", "comment", "--in", file], {
      answer: { code: 3 },
    });
    assert.equal(run.code, 1);
    assert.match(run.reply.reason, /could not be staged/);
  });

  test("a crash on a --result call stages nothing", async () => {
    const file = request(world, "r.json", { entry: "e", ok: false });
    const run = await provide(world, ["tracker", "comment", "--result", file], {
      answer: { code: 3 },
    });
    assert.equal(run.reply.status, "refused");
    assert.deepEqual(pending(world), []);
  });

  test("hidden characters are escaped, not lost", async () => {
    const data = { title: "a\u202Eb\u{E0041}" };
    const run = await provide(world, ["tracker", "list"], {
      answer: says({ status: "done", data }),
    });
    assert.ok(!/[\u202E\u{E0041}]/u.test(run.text));
    assert.deepEqual(run.reply.data, data);
  });

  test("a job the plugin does not offer is unsupported", async () => {
    const run = await provide(world, ["tracker", "progress"]);
    assert.deepEqual(
      [run.code, run.reply, run.calls],
      [1, { status: "unsupported" }, []],
    );
  });

  test("no provider of that kind is skipped", async () => {
    const run = await provide(world, ["notify", "send"]);
    assert.deepEqual(
      [run.code, run.text],
      [0, "no notify provider; skipped\n"],
    );
  });

  const USAGE = [
    ["no job", ["tracker"]],
    ["an unknown kind", ["pager", "send"]],
    ["an unknown job", ["tracker", "delete"]],
    ["an unknown flag", ["tracker", "list", "--run"]],
    ["a missing file", ["tracker", "list", "--in", "none.json"]],
    ["a folder as the file", ["tracker", "list", "--in", "."]],
    ["a request that is no object", ["tracker", "list", "--in", "-"], "[1]"],
    ["a result without ok", ["tracker", "list", "--result", "in.json"]],
  ];
  for (const [name, argv, stdin] of USAGE) {
    test(`${name} is a usage error`, async () => {
      request(world, "in.json", {});
      const run = await provide(world, argv, { stdin });
      assert.deepEqual([run.code, run.text, run.calls], [2, "", []]);
      assert.match(run.err, /Usage:|mca: /);
    });
  }

  test("a changed plugin file is refused before it runs", async () => {
    const script = join(world.ws, ".agents/plugins/track/bin/provide.mjs");
    const was = readFileSync(script);
    writeFileSync(script, "x\n");
    const run = await provide(world, ["tracker", "list"]);
    writeFileSync(script, was);
    assert.deepEqual([run.code, run.calls], [1, []]);
    assert.match(run.reply.reason, /files of track were changed/);
  });

  test("outside a workspace it is refused", async () => {
    const run = await provide(world, ["tracker", "list"], { cwd: world.home });
    assert.deepEqual([run.code, run.reply.status], [1, "refused"]);
  });

  const MINE = `${REQUESTS}/tracker-a1.json`;
  const LINKS = [
    ["a request file linked out of the workspace", MINE, MINE],
    ["a linked requests folder", REQUESTS, MINE],
    ["a linked file outside the workspace", "../linked.json", "../linked.json"],
  ];
  for (const [name, link, asked] of LINKS) {
    test(`${name} is not read`, async () => {
      const real = join(world.home, "real");
      mkdirSync(real, { recursive: true });
      writeFileSync(join(real, "tracker-a1.json"), "{}");
      const at = join(world.ws, link);
      mkdirSync(dirname(at), { recursive: true });
      symlinkSync(link === REQUESTS ? real : join(real, "tracker-a1.json"), at);
      const run = await provide(world, ["tracker", "list", "--in", asked]);
      rmSync(at, { force: true });
      assert.deepEqual([run.code, run.calls], [2, []]);
      assert.match(run.err, /goes through a link/);
    });
  }

  test("a plain file outside the workspace still works", async () => {
    const file = join(world.home, "given.json");
    writeFileSync(file, JSON.stringify({ scope: "mine" }));
    const run = await provide(world, ["tracker", "list", "--in", file], {
      answer: says({ status: "done", data: {} }),
    });
    assert.equal(run.code, 0, run.err);
    assert.ok(existsSync(file));
  });

  const RESULT = `${REQUESTS}/tracker-a1-result.json`;
  const CLEANUP = [
    ["done", { status: "done", data: {} }, []],
    ["staged", STAGED, []],
    ["agent", AGENT, ["tracker-a1-result.json", "tracker-a1.json"]],
    [
      "refused",
      { status: "refused", reason: "no" },
      ["tracker-a1-result.json", "tracker-a1.json"],
    ],
  ];
  for (const [name, reply, left] of CLEANUP) {
    test(`request files after a ${name} reply`, async () => {
      put(world, MINE);
      put(world, RESULT, { ok: true });
      put(world, `${REQUESTS}/tracker-other.json`);
      put(world, `${REQUESTS}/tracker-old.json`);
      put(world, `${REQUESTS}/notes.json`);
      const old = new Date("2025-01-01T00:00:00Z");
      for (const file of ["tracker-old.json", "notes.json"]) {
        utimesSync(join(world.ws, REQUESTS, file), old, old);
      }
      await provide(
        world,
        ["tracker", "list", "--in", MINE, "--result", RESULT],
        { answer: says(reply, reply.status === "refused" ? 1 : 0) },
      );
      const kept = readdirSync(join(world.ws, REQUESTS)).sort();
      const stale = left.length === 0 ? [] : ["tracker-old.json"];
      assert.deepEqual(
        kept,
        ["notes.json", "tracker-other.json", ...left, ...stale].sort(),
      );
    });
  }

  for (const signal of ["SIGTERM", "SIGINT", "SIGHUP"]) {
    test(`${signal} to the caller stops the provider and its child`, async () => {
      const caller = nodeSpawn(
        process.execPath,
        [
          join(engineCore(world), "bin/mca.mjs"),
          "provide",
          "tracker",
          "list",
          "--in",
          "-",
        ],
        {
          cwd: world.ws,
          env: {
            ...process.env,
            HOME: world.home,
            MCA_ENGINE_HOME: world.engine,
          },
          stdio: ["pipe", "ignore", "ignore"],
        },
      );
      caller.stdin.end(JSON.stringify({ hang: true }));
      const ended = new Promise((done) =>
        caller.on("exit", (code, by) => done(by ?? code)),
      );
      const marker = join(world.ws, "pids.json");
      let pids = [];
      await until(() => {
        try {
          pids = JSON.parse(readFileSync(marker, "utf8"));
        } catch {
          return false;
        }
        return true;
      });
      assert.equal(pids.length, 2);
      caller.kill(signal);
      assert.equal(await ended, signal);
      const gone = await until(() => !pids.some(alive));
      for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
      assert.ok(gone, "the provider is still running");
    });
  }

  test("a finished run leaves no signal handlers behind", async () => {
    const before = process.listenerCount("SIGTERM");
    await provide(world, ["tracker", "list"], {
      answer: says({ status: "done", data: {} }),
    });
    assert.equal(process.listenerCount("SIGTERM"), before);
  });
});

const MOVE = { issue: "ENG-1", state: "done" };
const NOTE = { issue: "#12", body: "b", repo: "acme/one", pr: PR };
const IN_A = { ...NOTE, repo: "./a" };

describe("an entry is taken as already written only for the same request", () => {
  const rows = [
    ["the same request", "move", MOVE, {}, 1],
    ["another issue, same state", "move", MOVE, { issue: "ENG-2" }, 2],
    ["another repo, same number", "comment", NOTE, { repo: "acme/two" }, 2],
    ["another folder", "comment", IN_A, { repo: "./b" }, 2],
    ["the same folder", "comment", IN_A, {}, 1],
    ["a folder, then none", "comment", IN_A, { repo: undefined }, 2],
    ["another pull request", "comment", NOTE, { pr: `${PR}0` }, 2],
    ["another branch", "comment", NOTE, { branch: "feat/x" }, 2],
    ["another title", "create", { title: "A", body: "b" }, { title: "B" }, 2],
  ];
  for (const [name, job, first, change, files] of rows) {
    test(name, () => {
      const box = makeSandbox();
      const stage = (request) =>
        stageProviderError({
          workspace: box.root,
          job,
          request,
          detail: "d",
          before: [],
          now: () => NOW,
        });
      const names = [stage(first), stage({ ...first, ...change })];
      assert.equal(new Set(names).size, files);
      assert.equal(readdirSync(join(box.root, PENDING)).length, files);
      box.cleanup();
    });
  }
});

describe("two notify providers", posixOnly("tools"), () => {
  let world;

  before(async () => {
    world = await providerWorld(["ping", "buzz"]);
  });

  after(() => world.dispose());

  test("nothing runs until one is picked", async () => {
    const run = await provide(world, ["notify", "send"]);
    assert.deepEqual([run.code, run.calls], [1, []]);
    assert.match(run.reply.reason, /\(.*ping.*\); run mca plugins/);
  });

  test("mca plugins asks once and remembers", async () => {
    const screens = [];
    for (const round of [1, 2]) {
      const term = screenTerminal({ lists: [[ENTER], [DOWN, ENTER]] });
      const done = await world.cli(["plugins"], {
        fetch: world.listing,
        ...term.extra,
      });
      assert.equal(done.code, 0, `${round}: ${done.err}`);
      screens.push(...term.screens.slice(1));
    }
    assert.equal(screens.length, 1);
    assert.match(
      screens[0],
      /Which plugin should the kit use for phone pings\?/,
    );
    assert.deepEqual(world.json(".agents/kit.json").plugins.providers, {
      notify: "ping",
    });
    const run = await provide(world, ["notify", "send"], {
      answer: says({ status: "done", data: {} }),
    });
    assert.match(run.calls[0].args[0], /plugins\/ping\//);
  });

  test("removing the picked one forgets the pick", async () => {
    const done = await world.cli(["plugin", "remove", "ping"]);
    assert.equal(done.code, 0, done.err);
    assert.deepEqual(world.json(".agents/kit.json").plugins.providers, {});
  });
});

const record = (name, extra = {}) => ({
  name,
  contributions: { provides: { notify: {} }, ...extra },
});

describe("picking a provider", () => {
  const other = process.platform === "win32" ? "linux" : "windows";
  const rows = [
    ["none", [], undefined, null],
    ["one, whatever is named", [record("a")], "z", "a"],
    ["two, one named", [record("a"), record("b")], "b", "b"],
    ["two, none named", [record("a"), record("b")], undefined, null],
    ["one for another system", [record("a", { systems: [other] })], "a", null],
  ];
  for (const [name, plugins, chosen, want] of rows) {
    test(name, () => {
      const found = pickProvider(providersOf(plugins, "notify"), chosen);
      assert.equal(found?.name ?? null, want);
    });
  }
});

describe("doctor providers", () => {
  const two = [record("a"), record("b")];
  const on = { enabled: true, command: "" };
  const rows = [
    ["no provider", [], {}, undefined, []],
    ["one", [record("a")], {}, on, [["ok", "notify: a"]]],
    [
      "the gate off",
      [record("a")],
      {},
      { enabled: false },
      [["ok", "notify: a; gates.notify.enabled is off"]],
    ],
    [
      "an own command",
      [record("a")],
      {},
      { enabled: true, command: "x" },
      [
        [
          "ok",
          "notify: a; gates.notify.command is set, so the notify gate uses that instead",
        ],
      ],
    ],
    [
      "two, none picked",
      two,
      {},
      on,
      [["warn", "notify: more than one provider (a, b); run mca plugins"]],
    ],
    [
      "a pick that is gone",
      two,
      { notify: "z" },
      on,
      [
        [
          "warn",
          "plugins.providers.notify names z, which is not an installed notify provider",
        ],
      ],
    ],
  ];
  for (const [name, plugins, providers, gate, want] of rows) {
    test(name, () => {
      const seen = [];
      const add = (id, status, message) => seen.push([id, status, message]);
      const kit = { plugins: { providers }, gates: { notify: gate } };
      checkProviders(add, { kit, lock: { plugins } });
      assert.deepEqual(
        seen,
        want.map(([status, message]) => ["providers", status, message]),
      );
    });
  }
});
