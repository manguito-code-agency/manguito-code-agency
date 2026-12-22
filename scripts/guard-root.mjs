import { spawn } from "node:child_process";
import { mkdtempSync, readdirSync, realpathSync } from "node:fs";
import { tmpdir } from "node:os";
import { isAbsolute, join, relative, sep } from "node:path";
import { removeFolder } from "./remove-folder.mjs";

const SIGNALS = ["SIGINT", "SIGTERM", "SIGHUP"];

const [program, ...args] = process.argv.slice(2);
const root = process.cwd();
const before = new Set(readdirSync(root));

function outsideRoot(path) {
  const rel = relative(realpathSync(root), realpathSync(path));
  return rel === ".." || rel.startsWith(`..${sep}`) || isAbsolute(rel);
}

const temp = outsideRoot(tmpdir())
  ? mkdtempSync(join(tmpdir(), "mca-run-"))
  : null;
const env =
  temp === null
    ? process.env
    : { ...process.env, TMPDIR: temp, TMP: temp, TEMP: temp };

let received = null;
const child = spawn(program, args, { cwd: root, env, stdio: "inherit" });
const forward = (signal) => {
  received = signal;
  child.kill(signal);
};
for (const signal of SIGNALS) process.on(signal, forward);

const status = await new Promise((settle) => {
  child.on("error", (error) => {
    process.stderr.write(`guard-root: ${error.message}\n`);
    settle(1);
  });
  child.on("close", (code) => settle(code ?? 1));
});

if (temp !== null) removeFolder(temp);
const stray = readdirSync(root).filter((name) => !before.has(name));
if (stray.length > 0) {
  process.stderr.write(
    `guard-root: the run left new entries in ${root}: ${stray.join(", ")}\n`,
  );
}
for (const signal of SIGNALS) process.off(signal, forward);
if (received !== null) process.kill(process.pid, received);
else process.exit(stray.length > 0 ? 1 : status);
