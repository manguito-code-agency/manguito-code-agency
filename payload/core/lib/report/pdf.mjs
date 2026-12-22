import { lstatSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join, posix } from "node:path";
import { pathToFileURL } from "node:url";
import { TextDecoder } from "node:util";
import { writeThroughTemp } from "../fs-retry.mjs";
import { assertPlain } from "../safe-path.mjs";
import { TIMINGS, withBrowser } from "./browsers.mjs";
import { openPage } from "./cdp.mjs";
import { checkHtml, MAX_BYTES } from "./check.mjs";
import { ReportPathError } from "./paths.mjs";
import { printCopy } from "./print-copy.mjs";

export const PAPERS = {
  a4: [8.27, 11.69],
  a3: [11.69, 16.54],
  letter: [8.5, 11],
};

export const MAX_PDF_BYTES = 50 * 1024 * 1024;

const MAX_MARGIN_MM = 50;
const MARGIN = /^\d{1,2}(?:\.\d)?$/;
const MM_PER_INCH = 25.4;
const CHUNK_BYTES = 1024 * 1024;
const PAGE_OBJECT = /\/Type\s*\/Page[^s]/g;
const LOCAL_LINK = /\/URI\s*\(file:/i;

export class UsageError extends Error {}

export function printOptions({
  paper = "letter",
  landscape = false,
  margin = "0",
}) {
  if (!Object.hasOwn(PAPERS, paper)) {
    throw new UsageError("--paper takes a4, a3 or letter");
  }
  if (!MARGIN.test(margin) || Number(margin) > MAX_MARGIN_MM) {
    throw new UsageError(
      `--margin takes 0 to ${MAX_MARGIN_MM} mm, at most one decimal`,
    );
  }
  return { paper, landscape, margin: Number(margin) };
}

function printParameters({ paper, landscape, margin }) {
  const [paperWidth, paperHeight] = PAPERS[paper];
  const inches = margin / MM_PER_INCH;
  return {
    paperWidth,
    paperHeight,
    landscape,
    marginTop: inches,
    marginBottom: inches,
    marginLeft: inches,
    marginRight: inches,
    printBackground: true,
    displayHeaderFooter: false,
    preferCSSPageSize: false,
    transferMode: "ReturnAsStream",
  };
}

async function readStream(page, handle, fail, maxBytes) {
  const chunks = [];
  let size = 0;
  for (;;) {
    const part = await page.send("IO.read", { handle, size: CHUNK_BYTES });
    const bytes = Buffer.from(
      part.data ?? "",
      part.base64Encoded ? "base64" : "utf8",
    );
    size += bytes.length;
    if (size > maxBytes) fail("bad-pdf");
    chunks.push(bytes);
    if (part.eof) return Buffer.concat(chunks);
  }
}

function checkedText({ root, rel, abs }) {
  assertPlain(root, rel);
  const bytes = readFileSync(abs);
  if (bytes.length > MAX_BYTES || checkHtml(bytes).length > 0) {
    throw new ReportPathError("changed-after-check", rel);
  }
  return new TextDecoder().decode(bytes);
}

function assertTarget(root, rel, abs) {
  assertPlain(root, posix.dirname(rel), { kind: "folder" });
  const stat = lstatSync(abs, { throwIfNoEntry: false });
  if (stat !== undefined && !stat.isFile()) {
    throw new ReportPathError("pdf-target", rel);
  }
}

function writeBeside({ root, rel, abs }, bytes) {
  assertTarget(root, rel, abs);
  writeThroughTemp(abs, bytes);
}

export async function printReport(
  location,
  options,
  { maxPdfBytes = MAX_PDF_BYTES, timings = TIMINGS, ...browser },
) {
  const rel = location.rel.replace(/\.html$/i, ".pdf");
  const target = {
    root: location.root,
    rel,
    abs: join(dirname(location.abs), posix.basename(rel)),
  };
  assertTarget(target.root, target.rel, target.abs);
  const source = printCopy(checkedText(location), {
    ...options,
    rel: location.rel,
  });
  const fail = (rule) => {
    throw new ReportPathError(rule, rel);
  };
  const printed = await withBrowser(
    { ...browser, timings, prefix: "mca-pdf-", label: "report-pdf" },
    async ({ client, folder }) => {
      const copy = join(folder, "page.html");
      writeFileSync(copy, source);
      const page = await openPage(client);
      const idle = await page.load(pathToFileURL(copy).href, timings);
      const { stream } = await page.send(
        "Page.printToPDF",
        printParameters(options),
      );
      const bytes = await readStream(page, stream, fail, maxPdfBytes);
      await page.send("IO.close", { handle: stream });
      return { bytes, idle, blocked: page.blocked() };
    },
  );
  const text = printed.bytes.toString("latin1");
  if (!text.startsWith("%PDF-") || LOCAL_LINK.test(text)) fail("bad-pdf");
  writeBeside(target, printed.bytes);
  return {
    rel,
    pages: (text.match(PAGE_OBJECT) ?? []).length,
    idle: printed.idle,
    blocked: printed.blocked,
  };
}
