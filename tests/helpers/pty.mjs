import { spawnSync } from "node:child_process";
import { join } from "node:path";
import { repoRoot } from "./mca-fixture.mjs";
import { onWindows } from "./platform.mjs";

const DRIVER = `
import json, os, pty, re, select, sys
answers = json.loads(sys.argv[1])
pid, fd = pty.fork()
if pid == 0:
    os.execvp(sys.argv[2], sys.argv[2:])
out, seen = b"", 0
while True:
    ready, _, _ = select.select([fd], [], [], 60)
    if not ready:
        os.kill(pid, 9)
        break
    try:
        data = os.read(fd, 4096)
    except OSError:
        break
    if not data:
        break
    out += data
    tail = out[seen:].decode("utf8", "replace")
    if re.search(r"(\\[y/N(/a)?\\]|\\[Y/n\\]|:) $", tail):
        reply = next((value for key, value in answers if key in tail), "n")
        os.write(fd, (reply + "\\r").encode())
        seen = len(out)
status = os.waitpid(pid, 0)[1]
sys.stdout.buffer.write(out)
sys.exit(os.waitstatus_to_exitcode(status))
`;

const hasPython =
  !onWindows && spawnSync("python3", ["-c", "import pty"]).status === 0;

export const needsPty = hasPython
  ? {}
  : { skip: "needs a POSIX pseudo terminal through python3" };

export const terminalEnv = (world, extra = {}) => ({
  PATH: process.env.PATH,
  HOME: world.home,
  TERM: "dumb",
  MCA_ENGINE_HOME: world.engine,
  MCA_HOOKS_DIR: world.box.path("hooks"),
  ...extra,
});

export function inTerminal(world, argv, { answers = [], env = {} } = {}) {
  const run = spawnSync(
    "python3",
    ["-c", DRIVER, JSON.stringify(answers), process.execPath, ...argv],
    { cwd: world.ws, encoding: "utf8", env: terminalEnv(world, env) },
  );
  return { code: run.status, out: run.stdout.replaceAll("\r", "") };
}

export const mcaInTerminal = (world, argv, options) =>
  inTerminal(
    world,
    [join(repoRoot, "tests", "helpers", "pty-mca.mjs"), ...argv],
    options,
  );
