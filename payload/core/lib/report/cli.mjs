import { dirname } from "node:path";
import { pathToFileURL } from "node:url";
import { parseArgs } from "node:util";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { checkTarget } from "./check.mjs";
import { embedImage, EmbedError, InlineError, inlineEmbeds } from "./embed.mjs";
import { openFile } from "./open.mjs";
import { chooseBrowser } from "./browsers.mjs";
import { BrowserError } from "./cdp.mjs";
import { printOptions, printReport, UsageError } from "./pdf.mjs";
import { stripUnprintable } from "../printable.mjs";
import { ReportPathError } from "./paths.mjs";
import { SafePathError } from "../safe-path.mjs";

export const usage = [
  "mca.mjs report check <file|folder> [--workspace <dir>]",
  "mca.mjs report open <file> [--workspace <dir>]",
  "mca.mjs report embed <image> [--workspace <dir>]",
  "mca.mjs report inline <file> [--workspace <dir>]",
  "mca.mjs report pdf <page.html> [--paper a4|a3|letter] [--landscape] [--margin <mm>] [--workspace <dir>] [--browser <absolute path>]",
].join("\n");

const COMMANDS = ["check", "open", "embed", "inline", "pdf"];

const PDF_OPTIONS = {
  paper: { type: "string" },
  landscape: { type: "boolean" },
  margin: { type: "string" },
  browser: { type: "string" },
};

const line = (path, number, rule) =>
  `${stripUnprintable(path)}:${number} ${rule}\n`;

function verdict({ workspace, cwd, target, kind }) {
  try {
    const checked = checkTarget({ workspace, cwd, target, kind });
    const failed = checked.results.filter((r) => r.problems.length > 0);
    return { checked, failed, error: null };
  } catch (error) {
    if (error instanceof ReportPathError) {
      return { checked: null, failed: [], error };
    }
    throw error;
  }
}

function report(result, io) {
  if (result.error !== null) {
    io.writeErr(line(result.error.rel, 0, result.error.rule));
    return 1;
  }
  const { results } = result.checked;
  if (results.length === 0) {
    io.writeErr(line(result.checked.location.rel, 0, "no-html-files"));
    return 1;
  }
  for (const entry of results) {
    if (entry.problems.length === 0)
      io.write(`ok ${stripUnprintable(entry.rel)}\n`);
    for (const problem of entry.problems) {
      io.writeErr(line(problem.path, problem.line, problem.rule));
    }
  }
  return result.failed.length === 0 ? 0 : 1;
}

function checkedPage(context) {
  const page = verdict({ ...context, kind: "file" });
  if (page.error !== null || page.failed.length > 0) {
    return { failure: page, location: null };
  }
  const { location } = page.checked;
  const target = dirname(location.abs);
  const folder = verdict({ ...context, target, kind: "folder" });
  if (folder.error !== null || folder.failed.length > 0) {
    return { failure: folder, location: null };
  }
  return { failure: null, location };
}

async function runOpen(context, io, deps) {
  const { failure, location } = checkedPage(context);
  if (failure !== null) return report(failure, io);
  const { abs } = location;
  io.write(`${pathToFileURL(abs).href}\n`);
  const opened = await openFile(abs, deps);
  if (opened.error === null) return 0;
  if (opened.error.code === "ENOENT") {
    io.writeErr(
      `${stripUnprintable(opened.program)} not found; open the link above yourself\n`,
    );
    return 0;
  }
  io.writeErr(
    `${stripUnprintable(opened.program)} failed: ${stripUnprintable(opened.error.message)}\n`,
  );
  return 1;
}

function runEmbed(context, io) {
  try {
    io.write(`${embedImage(context)}\n`);
    return 0;
  } catch (error) {
    if (!(error instanceof EmbedError)) throw error;
    io.writeErr(line(error.rel, 0, error.rule));
    return 1;
  }
}

function runInline(context, io) {
  try {
    const { rel, count } = inlineEmbeds(context);
    io.write(`inlined ${count} placeholder(s) in ${stripUnprintable(rel)}\n`);
    return 0;
  } catch (error) {
    if (error instanceof ReportPathError) {
      io.writeErr(line(error.rel, 0, error.rule));
      return 1;
    }
    if (!(error instanceof InlineError)) throw error;
    for (const problem of error.problems) {
      io.writeErr(line(problem.rel, 0, problem.rule));
    }
    return 1;
  }
}

function pdfFailure(error, io) {
  if (error instanceof ReportPathError) {
    io.writeErr(line(error.rel, 0, error.rule));
    return 1;
  }
  if (error instanceof UsageError) {
    io.writeErr(`${stripUnprintable(error.message)}\n`);
    return usageError(io);
  }
  if (error instanceof BrowserError || error instanceof SafePathError) {
    io.writeErr(`${stripUnprintable(error.message)}\n`);
    return 1;
  }
  throw error;
}

async function runPdf(context, values, io, deps) {
  try {
    const options = printOptions(values);
    const { failure, location } = checkedPage(context);
    if (failure !== null) return report(failure, io);
    const { path, refused } = chooseBrowser(values.browser, {
      ...deps,
      workspace: context.workspace,
    });
    if (refused !== null) {
      throw new UsageError(`--browser refused: ${refused}`);
    }
    const done = await printReport(location, options, {
      ...deps,
      browser: path,
      warn: (text) => io.writeErr(`${text}\n`),
    });
    io.write(`${stripUnprintable(done.rel)}: ${done.pages} page(s)\n`);
    if (done.blocked > 0) {
      io.writeErr(`blocked ${done.blocked} request(s)\n`);
    }
    if (!done.idle) {
      io.writeErr("page did not go idle in 15 s; printed after a 4 s settle\n");
    }
    return 0;
  } catch (error) {
    return pdfFailure(error, io);
  }
}

function usageError(io) {
  io.writeErr(`Usage: ${usage.split("\n").join("\n       ")}\n`);
  return 2;
}

function parse(argv) {
  try {
    return parseArgs({
      args: argv,
      allowPositionals: true,
      options: { workspace: { type: "string" }, ...PDF_OPTIONS },
    });
  } catch (error) {
    if (!error.code?.startsWith("ERR_PARSE_ARGS")) throw error;
    return { problem: error.message };
  }
}

export async function runReportCommand(argv, deps = {}) {
  const io = {
    write: deps.write ?? ((text) => process.stdout.write(text)),
    writeErr: deps.writeErr ?? ((text) => process.stderr.write(text)),
  };
  const cwd = deps.cwd ?? process.cwd();
  const parsed = parse(argv);
  if (parsed.problem !== undefined) {
    io.writeErr(`${stripUnprintable(parsed.problem)}\n`);
    return usageError(io);
  }
  const { positionals, values } = parsed;
  const [command, target, ...extra] = positionals;
  if (
    !COMMANDS.includes(command) ||
    target === undefined ||
    extra.length > 0 ||
    (command !== "pdf" && Object.keys(PDF_OPTIONS).some((key) => key in values))
  ) {
    return usageError(io);
  }
  const workspace = resolveWorkspace({ workspace: values.workspace, cwd });
  const context = { workspace, cwd, target };
  if (command === "embed") return runEmbed(context, io);
  if (command === "inline") return runInline(context, io);
  if (command === "pdf") return runPdf(context, values, io, deps);
  if (command === "check") {
    return report(verdict({ ...context, kind: "any" }), io);
  }
  return runOpen(context, io, {
    platform: deps.platform ?? process.platform,
    env: deps.env ?? process.env,
    workspace,
    spawn: deps.spawn,
    exists: deps.exists,
    realpath: deps.realpath,
  });
}
