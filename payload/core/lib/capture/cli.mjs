import { existsSync, readFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { parseArgs, TextDecoder } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { stripUnprintable } from "../printable.mjs";
import { chooseBrowser } from "../report/browsers.mjs";
import { BrowserError } from "../report/cdp.mjs";
import { checkHtml, checkTarget } from "../report/check.mjs";
import { locate, REPORTS_REL, ReportPathError } from "../report/paths.mjs";
import { UsageError } from "../report/pdf.mjs";
import { printCopy } from "../report/print-copy.mjs";
import { SafePathError } from "../safe-path.mjs";
import { captureSizes } from "./capture.mjs";
import { localPage, onDisk } from "./local.mjs";
import { fileNames, outputFolder, writeImage } from "./output.mjs";
import { parseSizes } from "./sizes.mjs";
import { isUrl, loopbackUrl } from "./target.mjs";

export const usage =
  "mca.mjs capture <url|file> --sizes 390,768,1280,1440,<w>x<h> --screen <name> --state <name> --phase before|after (--topic <topic> --round <n> | --out <dir>) [--hover <css>] [--focus <css>] [--scheme light|dark] [--allow-network] [--workspace <dir>] [--browser <absolute path>]";

const NETWORK_OPEN = "network: open (--allow-network)";

const SCHEMES = ["light", "dark"];

const OPTIONS = {
  sizes: { type: "string" },
  screen: { type: "string" },
  state: { type: "string" },
  hover: { type: "string" },
  focus: { type: "string" },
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

function splitFragment(cwd, target) {
  const at = target.indexOf("#");
  if (at === -1 || existsSync(resolve(cwd, target))) {
    return { path: target, hash: "" };
  }
  return { path: target.slice(0, at), hash: target.slice(at) };
}

function realName(found) {
  try {
    return onDisk(found);
  } catch {
    return found.rel;
  }
}

function fileTarget({ workspace, cwd, target, allowNetwork }) {
  const { path, hash } = splitFragment(cwd, target);
  const found = locate(workspace, cwd, path);
  if (found === null) throw new ReportPathError("outside-workspace", path);
  const real = realName(found);
  const report = [found.rel, real].find((rel) =>
    rel.toLowerCase().startsWith(`${REPORTS_REL}/`),
  );
  if (report !== undefined) {
    const abs = join(found.root, ...report.split("/"));
    const source = reportSource({ workspace, cwd, target: abs });
    return { url: null, source, hash, allowNetwork };
  }
  if (allowNetwork) {
    throw new UsageError("--allow-network is not for a local file");
  }
  return { local: localPage(found), hash };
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
  const allowNetwork = values["allow-network"] === true;
  const page = isUrl(target)
    ? { url: loopbackUrl(target), allowNetwork }
    : fileTarget({ workspace, cwd, target, allowNetwork });
  const folder = outputFolder({ ...values, workspace, cwd });
  const { path, refused } = chooseBrowser(values.browser, {
    ...deps,
    workspace,
  });
  if (refused !== null) throw new UsageError(`--browser refused: ${refused}`);
  const shots = await captureSizes(page, {
    ...deps,
    browser: path,
    sizes,
    scheme,
    states: { hover: values.hover, focus: values.focus },
    warn: (text) => io.writeErr(text),
  });
  for (const { size, extension, bytes, idle } of shots) {
    const name = nameOf(size.name, extension);
    writeImage(folder, name, bytes);
    io.write(`${folder.rel}/${name}: ${bytes.length} bytes`);
    if (!idle) {
      io.writeErr(
        `${name}: page did not go idle in 8 s; captured after a 2 s settle`,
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
  if (error.kind === "timeout") {
    io.writeErr(
      `${error.message}: the page did not finish loading, or the sizes need more than one run; no picture was written`,
    );
    return 3;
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
      throw new UsageError("capture takes one URL or HTML file");
    }
    await run(values, target, io, deps);
    return 0;
  } catch (error) {
    return failure(error, io);
  }
}
