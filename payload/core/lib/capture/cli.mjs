import { readFileSync } from "node:fs";
import { parseArgs, TextDecoder } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { stripUnprintable } from "../printable.mjs";
import { chooseBrowser } from "../report/browsers.mjs";
import { BrowserError } from "../report/cdp.mjs";
import { checkHtml, checkTarget } from "../report/check.mjs";
import { ReportPathError } from "../report/paths.mjs";
import { UsageError } from "../report/pdf.mjs";
import { printCopy } from "../report/print-copy.mjs";
import { SafePathError } from "../safe-path.mjs";
import { captureSizes } from "./capture.mjs";
import { fileNames, outputFolder, writeImage } from "./output.mjs";
import { parseSizes } from "./sizes.mjs";
import { isUrl, loopbackUrl } from "./target.mjs";

export const usage =
  "mca.mjs capture <url|file> --sizes 390,768,1280,1440 --screen <name> --state <name> --phase before|after (--topic <topic> --round <n> | --out <dir>) [--scheme light|dark] [--allow-network] [--workspace <dir>] [--browser <absolute path>]";

const NETWORK_OPEN = "network: open (--allow-network)";

const SCHEMES = ["light", "dark"];

const OPTIONS = {
  sizes: { type: "string" },
  screen: { type: "string" },
  state: { type: "string" },
  phase: { type: "string" },
  scheme: { type: "string" },
  "allow-network": { type: "boolean" },
  topic: { type: "string" },
  round: { type: "string" },
  out: { type: "string" },
  browser: { type: "string" },
  workspace: { type: "string" },
};

class PageProblems extends Error {
  constructor(problems) {
    super("the page fails report check");
    this.problems = problems;
  }
}

function reportSource(context) {
  const { location, results } = checkTarget({ ...context, kind: "file" });
  const bytes = readFileSync(location.abs);
  const listed = results.flatMap((result) => result.problems);
  const problems =
    listed.length > 0
      ? listed
      : checkHtml(bytes).map((found) => ({ path: location.rel, ...found }));
  if (problems.length > 0) throw new PageProblems(problems);
  return printCopy(new TextDecoder().decode(bytes));
}

function parse(argv) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: OPTIONS,
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS")) throw error;
    throw new UsageError(error.message);
  }
}

async function run(values, target, io, deps) {
  const cwd = deps.cwd ?? process.cwd();
  const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
  const sizes = parseSizes(values.sizes);
  const { scheme = "light" } = values;
  if (!SCHEMES.includes(scheme)) {
    throw new UsageError("--scheme takes light or dark");
  }
  const nameOf = fileNames(values);
  const url = isUrl(target) ? loopbackUrl(target) : null;
  const source =
    url === null ? reportSource({ workspace, cwd, target }) : undefined;
  const folder = outputFolder({ ...values, workspace, cwd });
  const { path, refused } = chooseBrowser(values.browser, {
    ...deps,
    workspace,
  });
  if (refused !== null) throw new UsageError(`--browser refused: ${refused}`);
  const allowNetwork = values["allow-network"] === true;
  const shots = await captureSizes(
    { url, source, allowNetwork },
    {
      ...deps,
      browser: path,
      sizes,
      scheme,
      warn: (text) => io.writeErr(text),
    },
  );
  for (const { size, extension, bytes, idle } of shots) {
    const name = nameOf(size, extension);
    writeImage(folder, name, bytes);
    io.write(`${folder.rel}/${name}: ${bytes.length} bytes`);
    if (!idle) {
      io.writeErr(
        `${name}: page did not go idle in 15 s; captured after a 4 s settle`,
      );
    }
  }
  const blocked = shots.reduce((total, shot) => total + shot.blocked, 0);
  if (blocked > 0) io.writeErr(`blocked ${blocked} request(s)`);
}

function failure(error, io) {
  if (error instanceof UsageError) {
    io.writeErr(error.message);
    io.writeErr(`Usage: ${usage}`);
    return 2;
  }
  if (error instanceof PageProblems) {
    for (const { path, line, rule } of error.problems) {
      io.writeErr(`${path}:${line} ${rule}`);
    }
    return 1;
  }
  if (error instanceof ReportPathError) {
    io.writeErr(`${error.rel}:0 ${error.rule}`);
    return 1;
  }
  if (error instanceof BrowserError || error instanceof SafePathError) {
    io.writeErr(error.message);
    return 1;
  }
  throw error;
}

export async function runCaptureCommand(argv, deps = {}) {
  const open = argv.includes("--allow-network") ? `${NETWORK_OPEN} ` : "";
  const printer = (sink) => (text) =>
    sink(`${open}${stripUnprintable(text)}\n`);
  const io = {
    write: printer(deps.write ?? ((text) => process.stdout.write(text))),
    writeErr: printer(deps.writeErr ?? ((text) => process.stderr.write(text))),
  };
  try {
    const { positionals, values } = parse(argv);
    const [target, ...extra] = positionals;
    if (target === undefined || extra.length > 0) {
      throw new UsageError("capture takes one URL or report page");
    }
    await run(values, target, io, deps);
    return 0;
  } catch (error) {
    return failure(error, io);
  }
}
