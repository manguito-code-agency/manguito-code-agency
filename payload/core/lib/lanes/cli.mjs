import { parseArgs } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { noteLanded } from "../hooks/gates/checklist-session.mjs";
import { stripUnprintable } from "../printable.mjs";
import { dropLane } from "./drop.mjs";
import { landLane, leftBackups, listed } from "./land.mjs";
import { listLanes } from "./list.mjs";
import { openLane } from "./open.mjs";
import { sweepViews } from "./view.mjs";

export const usage = [
  "mca.mjs lane open <repo> <lane> [--no-install] [--workspace <dir>]",
  "mca.mjs lane land <repo> <lane> [--touches <glob>...] [--workspace <dir>]",
  "mca.mjs lane drop <repo> <lane> [--force] [--discard-ignored] [--workspace <dir>]",
  "mca.mjs lane list [--workspace <dir>]",
].join("\n");

const OPTIONS = {
  workspace: { type: "string" },
  touches: { type: "string", multiple: true },
  force: { type: "boolean" },
  "discard-ignored": { type: "boolean" },
  "no-install": { type: "boolean" },
};

const ACTIONS = {
  open: {
    flags: ["no-install"],
    run(request, deps) {
      const { dir } = openLane(request, deps);
      return [dir];
    },
  },
  land: {
    flags: ["touches"],
    run(request, deps) {
      const { main, changed, links } = landLane(request, deps);
      const from = `${request.repo}-${request.lane}`;
      noteLanded(deps.env, main, changed);
      if (changed.length === 0) return [`nothing to land from ${from}`];
      return [
        `landed ${changed.length} file(s) from ${from} into ${main}:`,
        listed(changed, links),
      ];
    },
  },
  drop: {
    flags: ["force", "discard-ignored"],
    run(request, deps) {
      return [`dropped ${dropLane(request, deps).dir}`];
    },
  },
  list: {
    flags: [],
    bare: true,
    run(request, deps) {
      const rows = listLanes(request, deps).map((row) =>
        stripUnprintable(
          `${row.repo}  lane=${row.lane}  base=${row.base}  branch=${row.branch}  changed=${row.changed}  ${row.dir}`,
        ),
      );
      return rows.length === 0 ? ["no lanes"] : rows;
    },
  },
};

function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: OPTIONS,
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS")) throw error;
    return { problem: error.message };
  }
  const { positionals, values } = parsed;
  const [name, repo, lane, ...rest] = positionals;
  const action = Object.hasOwn(ACTIONS, name) ? ACTIONS[name] : null;
  if (action === null) return null;
  const allowed = ["workspace", ...action.flags];
  if (Object.keys(values).some((flag) => !allowed.includes(flag))) return null;
  if (action.bare ? repo !== undefined : lane === undefined) return null;
  if (rest.length > 0 && values.touches === undefined) return null;
  const touches = values.touches ? [...values.touches, ...rest] : [];
  return { action, values, repo, lane, touches };
}

export function runLaneCommand(
  argv,
  {
    env = process.env,
    cwd = process.cwd(),
    write = (text) => process.stdout.write(text),
    writeErr = (text) => process.stderr.write(text),
    spawn,
    timeoutMs,
  } = {},
) {
  const parsed = parse(argv);
  if (parsed?.problem !== undefined) {
    writeErr(`lane: ${stripUnprintable(parsed.problem)}\n`);
  }
  if (parsed === null || parsed.problem !== undefined) {
    writeErr(`Usage: ${usage.split("\n").join("\n       ")}\n`);
    return 2;
  }
  const { action, values, repo, lane, touches } = parsed;
  const note = (text) => writeErr(`lane: ${stripUnprintable(text)}\n`);
  try {
    const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
    const request = {
      workspace,
      repo,
      lane,
      touches,
      force: values.force,
      noInstall: values["no-install"],
      discardIgnored: values["discard-ignored"],
    };
    const deps = { env, note, spawn, timeoutMs };
    sweepViews();
    for (const folder of leftBackups()) {
      note(
        `an earlier land did not finish; ${folder} holds the originals it saved (paths.json names them). Check that checkout, then delete the folder`,
      );
    }
    write(`${action.run(request, deps).join("\n")}\n`);
    return 0;
  } catch (error) {
    const lines = String(error.message).split("\n").map(stripUnprintable);
    writeErr(`lane: ${lines.join("\n")}\n`);
    return 1;
  }
}
