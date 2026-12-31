import { parseArgs } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { loadKitSafe } from "../hooks/config.mjs";
import { stripUnprintable } from "../printable.mjs";
import { agentLimit } from "./max.mjs";
import { checkRound, startRound } from "./round.mjs";

export const usage = "mca.mjs swarm start|check <topic> [--workspace <dir>]";

const TOPIC = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;
const UNSEEN =
  "Not checked: git-ignored files and anything outside these repos.";

const counted = (count, word) => `${count} ${word}${count === 1 ? "" : "s"}`;

const unseen = (repos) => [
  ...(repos.length === 0
    ? []
    : [
        `Not checked, repos of their own: ${repos.join(", ")}. To check one, name it as a part's "repo".`,
      ]),
  UNSEEN,
];

function start(workspace, topic) {
  const { max: said, parts, unchecked } = startRound(workspace, topic);
  const { max, note } = agentLimit(loadKitSafe(workspace), said);
  return {
    code: 0,
    lines: [
      ...(note === null ? [] : [`note: ${note}`]),
      `ok: ${counted(parts.length, "part")}, at most ${max} agents at once`,
      ...parts.map(
        (part) =>
          `  ${part.name} (${part.repo}): ${part.touches.map((touch) => touch.text).join(", ")}`,
      ),
      ...unseen(unchecked),
    ],
  };
}

function check(workspace, topic) {
  const { byPart, outside, moved, unchecked } = checkRound(workspace, topic);
  const failed = outside.length > 0 || moved.length > 0;
  const lines = [
    failed
      ? "refused: look before going on"
      : "ok: every changed file is on a list, branch and last commit unchanged",
    ...[...byPart].flatMap(([part, paths]) => [
      `  ${part.name} (${part.repo}): ${counted(paths.length, "changed file")}`,
      ...paths.map((path) => `    ${path}`),
    ]),
  ];
  if (outside.length > 0) {
    lines.push(
      "On nobody's list:",
      ...outside.map(({ repo, path }) => `  ${repo}: ${path}`),
    );
  }
  lines.push(...moved);
  if (failed) {
    lines.push(
      "Nothing was undone. A change may be the owner's or another chat's: ask when it is not clear.",
    );
  }
  lines.push(...unseen(unchecked));
  return { code: failed ? 1 : 0, lines };
}

const ACTIONS = { start, check };

function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { workspace: { type: "string" } },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS")) throw error;
    return null;
  }
  const [name, topic, ...rest] = parsed.positionals;
  if (!Object.hasOwn(ACTIONS, name) || rest.length > 0) return null;
  if (!TOPIC.test(topic ?? "")) return null;
  return { run: ACTIONS[name], topic, workspace: parsed.values.workspace };
}

export function runSwarmCommand(
  argv,
  {
    cwd = process.cwd(),
    write = (text) => process.stdout.write(text),
    writeErr = (text) => process.stderr.write(text),
  } = {},
) {
  const parsed = parse(argv);
  if (parsed === null) {
    writeErr(`Usage: ${usage}\n`);
    return 2;
  }
  try {
    const workspace = resolveWorkspace({ workspace: parsed.workspace, cwd });
    const { code, lines } = parsed.run(workspace, parsed.topic);
    write(`${lines.map(stripUnprintable).join("\n")}\n`);
    return code;
  } catch (error) {
    writeErr(`swarm: ${stripUnprintable(error.message)}\n`);
    return 1;
  }
}
