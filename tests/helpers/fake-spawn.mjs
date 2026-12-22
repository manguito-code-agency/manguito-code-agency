import { EventEmitter } from "node:events";
import { chmodSync, mkdirSync, writeFileSync } from "node:fs";
import { basename, join } from "node:path";
import { PassThrough } from "node:stream";
import { setImmediate } from "node:timers";

export function makeTools(dir, names) {
  mkdirSync(dir, { recursive: true });
  for (const file of names.flatMap((name) => [name, `${name}.exe`])) {
    writeFileSync(join(dir, file), "");
    chmodSync(join(dir, file), 0o755);
  }
  return dir;
}

export function fakeChild({
  code = 0,
  stdout = "",
  stderr = "",
  hang = false,
}) {
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.kill = () => true;
  if (hang) return child;
  setImmediate(() => {
    child.stdout.write(stdout);
    child.stderr.write(stderr);
    setImmediate(() => {
      child.emit("exit", code);
      child.emit("close", code);
    });
  });
  return child;
}

export function fakeSpawn(answers) {
  const calls = [];
  const spawn = (file, args, options) => {
    const line = [basename(file, ".exe"), ...args].join(" ");
    calls.push({ file, args, options, line });
    const answer = answers[line] ?? { code: 127 };
    return fakeChild(typeof answer === "function" ? answer() : answer);
  };
  return Object.assign(spawn, { calls });
}

export const SIGNED_IN = {
  "gh --version": { stdout: "gh version 2.50.0 (2024-01-01)\n" },
  "gh auth status": {},
};
