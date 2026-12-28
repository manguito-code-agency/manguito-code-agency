import { LOGO_UNICODE, LOGO_ASCII, LOGO_COLORS } from "./logo.mjs";

const WIDE_FROM = 72;
const GAP = "   ";

function paintRow(term, row, colors) {
  return [...row].map((cell, i) => term.paint(colors[i], cell)).join("");
}

function homeRelative(term, path, home) {
  const clean = term.printable(path);
  const root = term.printable(home ?? "");
  if (root && clean.startsWith(root)) return `~${clean.slice(root.length)}`;
  return clean;
}

function infoLines(term, info) {
  const sep = term.unicode ? " · " : " / ";
  const joinWith = (glue, values) =>
    values.map((v) => term.printable(v)).join(glue);
  const join = (values) => joinWith(sep, values);
  const row = (label, value) => `${term.dim(label)} ${value}`;
  const lines = [
    term.bold(`manguito-code-agency ${term.printable(info.version)}`),
    row("engine", homeRelative(term, info.enginePath, info.home)),
    row("harnesses", joinWith(", ", info.harnesses)),
    row("roles", `${Number(info.roles)}${sep}skills ${Number(info.skills)}`),
  ];
  for (const model of info.models ?? []) {
    lines.push(row(term.printable(model.harness), join(model.values)));
  }
  return lines;
}

export function renderBanner(term, info) {
  if (!term.tty) return [];
  const art = term.unicode ? LOGO_UNICODE : LOGO_ASCII;
  const painted = art.map((row, i) =>
    term.color ? paintRow(term, row, LOGO_COLORS[i]) : row,
  );
  const lines = infoLines(term, info);
  if (term.columns < WIDE_FROM) {
    return ["", ...painted, ...lines, ""];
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
