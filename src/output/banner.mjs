import { LOGO_UNICODE, LOGO_ASCII, LOGO_COLORS } from "./logo.mjs";
import { paletteOf } from "./palette.mjs";
import { chunks, textWidth } from "./text-width.mjs";

const WIDE_FROM = 72;
const GAP = "   ";

export const APP_NAMES = { claude: "Claude Code", antigravity: "Antigravity" };

function paintRow(term, row, colors) {
  return [...row].map((cell, i) => term.paint(colors[i], cell)).join("");
}

export function homeRelative(term, path, home) {
  const clean = term.printable(path);
  const root = term.printable(home ?? "");
  if (root && ["/", "\\"].includes(clean[root.length])) {
    if (clean.startsWith(root)) return `~${clean.slice(root.length)}`;
  }
  return clean;
}

function infoLines(term, info, style) {
  const sep = term.unicode ? " · " : " / ";
  const joinWith = (glue, values) =>
    values.map((v) => term.printable(v)).join(glue);
  const join = (values) => joinWith(sep, values);
  const row = (label, value) => `${style(label)} ${value}`;
  const apps = info.harnesses.map((id) => APP_NAMES[id] ?? id);
  const extra = info.extra > 0 ? ` (${Number(info.extra)} extra)` : "";
  const lines = [
    term.bold(`manguito-code-agency ${term.printable(info.version)}`),
    row("kit folder", homeRelative(term, info.enginePath, info.home)),
    row("apps", joinWith(", ", apps)),
    row(
      "roles",
      `${Number(info.roles)}${sep}skills ${Number(info.skills)}${extra}`,
    ),
  ];
  for (const model of info.models ?? []) {
    lines.push(row(term.printable(model.harness), join(model.values)));
  }
  return lines;
}

function stackedInfo(term, lines) {
  const room = Math.max(8, term.columns - 1);
  return lines.flatMap((line) => {
    const text = term.printable(line);
    return textWidth(text) <= room ? [line] : chunks(text, room);
  });
}

export function renderBanner(term, info, { fit = false } = {}) {
  if (!term.tty) return [];
  const art = term.unicode ? LOGO_UNICODE : LOGO_ASCII;
  const painted = art.map((row, i) =>
    term.color ? paintRow(term, row, LOGO_COLORS[i]) : row,
  );
  const style = fit ? paletteOf(term).label : term.dim;
  const lines = infoLines(term, info, style);
  if (term.plain) return ["", ...stackedInfo(term, lines), ""];
  const widest = Math.max(
    ...lines.map((line) => textWidth(term.printable(line))),
  );
  const artWidth = textWidth(art[0]);
  const tooWide = fit && artWidth + GAP.length + widest >= term.columns;
  if (term.columns < WIDE_FROM || tooWide) {
    const drawing = fit && artWidth >= term.columns ? [] : painted;
    const under = fit ? ["", ...stackedInfo(term, lines)] : lines;
    return ["", ...drawing, ...under, ""];
  }
  const offset = Math.max(0, Math.floor((art.length - lines.length) / 2));
  const blank = " ".repeat(art[0].length);
  const height = Math.max(art.length, offset + lines.length);
  const rows = Array.from({ length: height }, (_, i) => {
    const left = painted[i] ?? blank;
    const right = lines[i - offset];
    return right === undefined ? left : `${left}${GAP}${right}`;
  });
  return ["", ...rows, ""];
}
