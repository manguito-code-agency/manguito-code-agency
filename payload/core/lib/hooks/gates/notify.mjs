import { spawn as nodeSpawn } from "node:child_process";
import { basename, dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { readVerifiedLock } from "../../lock-verify.mjs";
import { spawnCommand } from "../../spawn-command.mjs";
import { trustedEngineDirs } from "../../workspace-trust.mjs";
import { tokenize } from "../shell.mjs";
import {
  firstLine,
  lastAssistantText,
  lastHumanEntry,
  readEntries,
} from "../transcript.mjs";

const MAX_TITLE = 60;
const MAX_LINE = 200;
const coreDir = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const CLI = join(coreDir, "bin", "mca.mjs");

function cut(text, max) {
  return text.length > max ? `${text.slice(0, max - 1).trimEnd()}...` : text;
}

function launch(command, title, line) {
  const [program, ...args] = tokenize(command);
  if (!program) return;
  try {
    const child = spawnCommand(program, [...args, title, line], {
      detached: true,
      stdio: "ignore",
      env: {
        ...process.env,
        MCA_NOTIFY_TITLE: title,
        MCA_NOTIFY_MESSAGE: line,
      },
    });
    child.on("error", () => {});
    child.unref();
  } catch {
    return;
  }
}

function hasProvider({ workspace, env, homedir }) {
  const engineDirs = trustedEngineDirs({ env, homedir, coreDir });
  const { state, lock } = readVerifiedLock(workspace, engineDirs);
  return (
    state === "verified" &&
    (lock.plugins ?? []).some(
      (record) => record.contributions?.provides?.notify !== undefined,
    )
  );
}

function provide({ workspace, env, spawn = nodeSpawn }, title, message) {
  try {
    const child = spawn(
      process.execPath,
      [CLI, "provide", "notify", "send", "--in", "-"],
      {
        cwd: workspace,
        env,
        detached: true,
        stdio: ["pipe", "ignore", "ignore"],
        windowsHide: true,
      },
    );
    child.on("error", () => {});
    child.stdin.on("error", () => {});
    child.stdin.end(JSON.stringify({ title, message }));
    child.unref();
  } catch {
    return;
  }
}

function sender(ctx) {
  const { command } = ctx.config;
  if (command) return (title, line) => launch(command, title, line);
  if (!hasProvider(ctx)) return null;
  return (title, line) => provide(ctx, title, line);
}

function stopPing(event, ctx, send) {
  if (event.continuation || event.subagent) return;
  const entries = readEntries(event.transcriptPath);
  const line = firstLine(event.lastMessage || lastAssistantText(entries));
  if (line === "") return;
  const started = lastHumanEntry(entries)?.timestampMs;
  const seconds = started ? (Date.now() - started) / 1000 : 0;
  const minSeconds = Number(ctx.config.minSeconds ?? 120);
  if (!line.startsWith("Blocked:") && seconds < minSeconds) return;
  send(cut(basename(ctx.workspace), MAX_TITLE), cut(line, MAX_LINE));
}

function questionPing(event, ctx, send) {
  const subject = firstLine(event.content);
  send(
    cut(basename(ctx.workspace), MAX_TITLE),
    cut(`Question waiting: ${subject || "an answer is needed"}`, MAX_LINE),
  );
}

export const notify = {
  key: "notify",
  events: ["stop", "pre-tool"],
  run(event, ctx) {
    const stopped = event.event === "stop";
    if (!stopped && event.tool !== "ask") return null;
    const send = sender(ctx);
    if (send === null) return null;
    if (stopped) stopPing(event, ctx, send);
    else questionPing(event, ctx, send);
    return null;
  },
};
