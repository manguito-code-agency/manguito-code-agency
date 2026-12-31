import { describe, test } from "node:test";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import { repoRoot } from "../helpers/mca-fixture.mjs";
import { needsPty } from "../helpers/pty.mjs";

const DOWN = "\u001b[B";
const CTRL_C = "\u0003";

const DRIVER = `
import json, os, pty, select, signal, sys, time
steps = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out, at, seen, end = b"", 0, 0, time.time() + 30
while time.time() < end:
    if at < len(steps):
        wanted, pause, keys = steps[at]
        found = out.find(wanted.encode(), seen)
        if found >= 0:
            seen, at = found + len(wanted), at + 1
            time.sleep(pause)
            os.write(fd, keys.encode())
            continue
    if not select.select([fd], [], [], 0.05)[0]:
        continue
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    out += data
else:
    os.kill(pid, signal.SIGKILL)
status = os.waitpid(pid, 0)[1]
sys.stdout.buffer.write(out)
if os.WIFSIGNALED(status):
    print("ENDED BY", os.WTERMSIG(status))
`;

const moduleUrl = (name) =>
  pathToFileURL(join(repoRoot, "src", "output", name)).href;

const PRELUDE = `
import { setTimeout as wait } from "node:timers/promises";
import { createInterface } from "node:readline/promises";
import { select } from ${JSON.stringify(moduleUrl("select.mjs"))};
import { pickList } from ${JSON.stringify(moduleUrl("pick-list.mjs"))};
import { afterTypedAhead } from ${JSON.stringify(moduleUrl("type-ahead.mjs"))};
const rows = [{ value: "a", label: "first" }, { value: "b", label: "second" }];
const pick = async (title) =>
  console.log("GOT", title, await select({ title, rows }));
const typed = async (question) => {
  await afterTypedAhead(process.stdin, process, () => {});
  const reader = createInterface({ input: process.stdin, output: process.stdout });
  console.log("GOT typed", JSON.stringify(await reader.question(question)));
  reader.close();
};
const slowWork = async () => {
  process.stdin.pause();
  console.log("BUSY");
  await wait(400);
};
`;

const KEEPS_MODE = `
trap ':' INT TERM
before=$(stty -g)
"$@"
[ "$(stty -g)" = "$before" ] && echo "MODE KEPT" || echo "MODE CHANGED"
`;

function inPty(body, steps, before = []) {
  const run = spawnSync(
    "python3",
    [
      "-c",
      DRIVER,
      JSON.stringify(steps),
      ...before,
      process.execPath,
      "--input-type=module",
      "-e",
      `${PRELUDE}${body}`,
    ],
    { encoding: "utf8", env: { PATH: process.env.PATH, TERM: "xterm" } },
  );
  return run.stdout.replaceAll("\r", "");
}

const got = (out) => [...out.matchAll(/GOT (.+)$/gm)].map((match) => match[1]);

describe("keys typed before a question", needsPty, () => {
  const CASES = [
    [
      "an enter typed during slow work does not answer a picker",
      `await slowWork(); await pick("one");`,
      [
        ["BUSY", 0, "\r"],
        ["esc stop", 0.2, `${DOWN}\r`],
      ],
      ["one b"],
    ],
    [
      "letters without enter do not reach a typed question",
      `await slowWork(); await typed("Name? ");`,
      [
        ["BUSY", 0, "y"],
        ["Name? ", 0.2, "ok\r"],
      ],
      ['typed "ok"'],
    ],
    [
      "a second enter does not answer the second picker",
      `await pick("one"); await pick("two");`,
      [
        ["esc stop", 0.2, "\r\r"],
        ["esc stop", 0.3, `${DOWN}\r`],
      ],
      ["one a", "two b"],
    ],
    [
      "keys typed ahead while a picker is open all work",
      `await pick("one");`,
      [["esc stop", 0.2, `${DOWN}${DOWN}${DOWN}\r`]],
      ["one b"],
    ],
  ];
  for (const [name, body, steps, wanted] of CASES) {
    test(name, () => {
      const out = inPty(body, steps);
      assert.deepEqual(got(out), wanted, out);
    });
  }

  test("a Ctrl-C while keys are being dropped still stops", () => {
    const out = inPty(`console.log("GO"); await pick("one");`, [
      ["GO", 0.02, CTRL_C],
    ]);
    assert.match(out, /ENDED BY 2/, out);
    assert.doesNotMatch(out, /GOT one [ab]/);
  });

  const TICKED = `console.log("GOT", (await pickList([{ label: "x" }], { title: "T" })).cancelled);`;
  for (const [name, body] of [
    ["a picker", `await pick("one");`],
    ["a tick list", TICKED],
  ]) {
    test(`a Ctrl-C with ${name} open ends the program`, () => {
      const out = inPty(`${body} console.log("GOT past");`, [
        ["esc stop", 0.2, CTRL_C],
      ]);
      assert.match(out, /ENDED BY 2/, out);
      assert.deepEqual(got(out), [], out);
    });
  }

  const asking = `await afterTypedAhead(process.stdin, process, async () => {
    const reader = createInterface({ input: process.stdin, output: process.stdout });
    await reader.question("Name? ");
  });`;
  const KILLED = [
    ["while keys are being dropped", 30, `await pick("two");`],
    ["at a typed question", 400, asking],
    ["in a picker", 400, `await pick("two");`],
  ];
  for (const signal of ["SIGTERM", "SIGINT"]) {
    for (const [name, pause, after] of KILLED) {
      test(`${signal} from outside ${name} gives the terminal back`, () => {
        const out = inPty(
          `await pick("one"); setTimeout(() => process.kill(process.pid, "${signal}"), ${pause}); ${after} console.log("GOT past");`,
          [["esc stop", 0.2, "\r"]],
          ["sh", "-c", KEEPS_MODE, "sh"],
        );
        assert.match(out, /MODE KEPT/, out);
        assert.deepEqual(got(out), ["one a"], out);
      });
    }
  }
});
