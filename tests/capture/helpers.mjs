import { spawn } from "node:child_process";
import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { runCaptureCommand } from "../../payload/core/lib/capture/cli.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import {
  capture,
  makeReportWorkspace,
  page,
  REPORTS,
  writeAt,
} from "../report/helpers.mjs";

export const REFERENCES = ".agents/state/references";
export const ROUND = `${REFERENCES}/t/rounds/1`;
export const PAGE = `${REPORTS}/t/plan.html`;
export const APP = "http://127.0.0.1:3000/home";

const FAKE = fileURLToPath(
  new URL("../report/fixtures/fake-browser.mjs", import.meta.url),
);
const FAST = {
  runMs: 30_000,
  quietMs: 20,
  idleMs: 150,
  settleMs: 20,
  exitMs: 2000,
};

export const BASE_FLAGS = {
  sizes: "390",
  screen: "home",
  state: "default",
  phase: "before",
  topic: "t",
  round: "1",
};

const toArgs = (flags) =>
  Object.entries(flags)
    .filter(([, value]) => value !== undefined)
    .flatMap(([name, value]) =>
      value === true ? [`--${name}`] : [`--${name}`, value],
    );

const listed = (folder) =>
  statSync(folder, { throwIfNoEntry: false })?.isDirectory()
    ? readdirSync(folder).sort()
    : [];

export async function shoot({
  target = APP,
  mode = "ok",
  flags = {},
  html = page(),
  prepare = () => {},
  ...deps
} = {}) {
  const root = makeReportWorkspace();
  const tempRoot = makeTempDir("mca-capture-test-");
  const log = join(makeTempDir("mca-capture-log-"), "log");
  writeAt(root, PAGE, html);
  prepare(root);
  const io = capture();
  const calls = [];
  const code = await runCaptureCommand(
    [
      "--workspace",
      root,
      target,
      ...toArgs({ ...BASE_FLAGS, browser: process.execPath, ...flags }),
    ],
    {
      cwd: root,
      tempRoot,
      getuid: () => 501,
      timings: FAST,
      spawn: (file, args, options) => {
        calls.push({ file, args, options });
        return spawn(process.execPath, [FAKE, mode, log, ...args], options);
      },
      ...io,
      ...deps,
    },
  );
  const entries = existsSync(log)
    ? readFileSync(log, "utf8").trim().split("\n").map(JSON.parse)
    : [];
  const sent = entries.filter((entry) => entry.method !== undefined);
  return {
    code,
    root,
    calls,
    out: io.out.join(""),
    err: io.err.join(""),
    args: calls[0]?.args ?? [],
    copy: entries.find((entry) => entry.copy !== undefined)?.copy,
    sent,
    paramsOf: (method) =>
      sent
        .filter((entry) => entry.method === method)
        .map((entry) => entry.params),
    left: readdirSync(tempRoot),
    files: listed(join(root, ...ROUND.split("/"))),
  };
}
