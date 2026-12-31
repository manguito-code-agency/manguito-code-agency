import { execFileSync } from "node:child_process";
import { mkdirSync, rmSync } from "node:fs";
import { join } from "node:path";
import { runAskedCommand } from "../../payload/core/lib/state/cli.mjs";
import { gitIn } from "./git-world.mjs";
import { makeHookWorld } from "./hooks-fixture.mjs";

export const SESSION = "11111111-2222-3333-4444-555555555555";
export const OTHER_SESSION = "99999999-8888-7777-6666-555555555555";

export function askedWorld(kit) {
  const made = makeHookWorld({ kit });
  made.say = (message, { harness = "claude", session = SESSION, env } = {}) => {
    if (harness === "claude") {
      const stdin = made.fixture("claude", "prompt", {
        prompt: message,
        session_id: session,
      });
      return made.run("claude", "prompt", stdin, env);
    }
    const stdin = made.fixture("antigravity", "pre-invocation", {
      lastUserInput: message,
      conversationId: session,
    });
    return made.run("antigravity", "prompt", stdin, env);
  };
  made.ask = (
    intent,
    { session = SESSION, extraEnv = {}, args = [], now } = {},
  ) => {
    const out = [];
    const err = [];
    const code = runAskedCommand(
      [intent, ...args, "--workspace", made.workspace],
      {
        cwd: made.workspace,
        env: { ...made.env, CLAUDE_CODE_SESSION_ID: session, ...extraEnv },
        now,
        write: (text) => out.push(text),
        writeErr: (text) => err.push(text),
      },
    );
    return { code, out: out.join(""), err: err.join("") };
  };
  made.repo = (name) => makeRepo(made.workspace, name);
  return made;
}

const HOUR_AGO_SECONDS = () => Math.floor(Date.now() / 1000) - 3600;

function makeRepo(workspace, name) {
  const repo = join(workspace, name);
  const remote = join(workspace, `${name}.remote`);
  rmSync(join(repo, ".git"), { recursive: true, force: true });
  mkdirSync(repo, { recursive: true });
  execFileSync("git", ["init", "-q", "--bare", remote]);
  execFileSync("git", ["init", "-q", "-b", "main", repo]);
  gitIn(repo, "remote", "add", "origin", remote);
  const before = process.env.GIT_COMMITTER_DATE;
  process.env.GIT_COMMITTER_DATE = `${HOUR_AGO_SECONDS()} +0000`;
  gitIn(repo, "commit", "-q", "--allow-empty", "-m", "chore: init");
  gitIn(repo, "push", "-q", "-u", "origin", "main");
  if (before === undefined) delete process.env.GIT_COMMITTER_DATE;
  else process.env.GIT_COMMITTER_DATE = before;
  const commit = () =>
    gitIn(repo, "commit", "-q", "--allow-empty", "-m", "feat: x");
  return {
    commit,
    push() {
      commit();
      gitIn(repo, "push", "-q", "origin", "main");
    },
  };
}
