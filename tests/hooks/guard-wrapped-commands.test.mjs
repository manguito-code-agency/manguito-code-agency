import { after, describe } from "node:test";
import { guardDriver, makeHookWorld } from "../helpers/hooks-fixture.mjs";
import { defineRows, harnessesFor } from "../helpers/guard-tables.mjs";

const world = makeHookWorld();
after(() => world.cleanup());
const ws = world.workspace;
const harnesses = harnessesFor(guardDriver(world));

const sameEverywhere = (expected, commands) =>
  commands.map((command) => [command, command, expected]);

const scripted = [
  ...sameEverywhere("deny", [
    "script -q /dev/null rm -rf ~",
    "script -q /dev/null git push -f origin main",
    "script /dev/null touch .agents/kit.json",
    "script -a .agents/kit.json echo hi",
    "script -qc 'rm -rf ~' /dev/null",
    "script -q /dev/null bash -c 'rm -rf ~'",
    "sudo script -q /dev/null rm -rf ~",
    "script -t 0 /dev/null rm -rf ~",
    "script -q -F /tmp/p /dev/null rm -rf ~",
  ]),
  ...sameEverywhere("pass", [
    "script -q /dev/null",
    "script session.log",
    "script -q /dev/null ls -la",
  ]),
];

const fed = [
  ...sameEverywhere("ask", [
    `xargs sh -c 'rm -rf "$@"' _`,
    `find . -name x | xargs sh -c 'rm "$0"'`,
    "xargs -I{} sh -c 'rm -rf {}'",
    "xargs -I% bash -c 'mv % /tmp'",
    `xargs -0 sh -c 'for f; do rm "$f"; done' _`,
    "xargs sh",
    "xargs -0 sh -c",
    "xargs -I{} sh {}",
    `xargs sh -c '"$@"' _`,
    "xargs -I{} sh -c 'echo x > {}'",
    `xargs -n1 env sh -c 'sudo rm "$1"' _`,
  ]),
  ...sameEverywhere("pass", [
    "ls | xargs -n1 bash -n",
    "xargs sh deploy.sh",
    "find . | xargs -I{} sh -c 'echo {}; wc -l {}'",
    `xargs sh -c 'wc -l "$@"' _`,
    `xargs sh -c 'grep foo "$0" > /tmp/out'`,
    "ls | xargs -I{} sh -c 'basename {}'",
  ]),
];

describe("the command behind script is judged", () => {
  defineRows(harnesses, scripted, ws);
});

describe("a shell fed by xargs", () => {
  defineRows(harnesses, fed, ws);
});
