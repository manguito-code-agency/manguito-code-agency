import { stripUnprintable } from "../printable.mjs";
import { findBrowser } from "../report/browsers.mjs";

export function checkReportPdf(
  add,
  { ws, env, homedir, platform, isFile, realpath },
) {
  const { path } = findBrowser({
    workspace: ws,
    env,
    home: homedir,
    platform,
    isFile,
    realpath,
  });
  add(
    "report-pdf",
    "ok",
    path === null
      ? "no browser found; report pdf unavailable"
      : `browser for report pdf: ${stripUnprintable(path)}`,
  );
}
