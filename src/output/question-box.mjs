import { box, boxWidth, heading, isBoxed } from "./box.mjs";
import { paletteOf } from "./palette.mjs";
import { chunks, cut, textWidth, windowOf, wrapped } from "./text-width.mjs";

const PADDED_FROM = 12;
const LABEL_ROOM = 24;

const MARKS = {
  unicode: { on: "●", off: "○", done: "◇" },
  ascii: { on: ">", off: " ", done: "*" },
};

export const marksOf = (term) => MARKS[term.unicode ? "unicode" : "ascii"];

const HANGING_ROOM = 20;
const UNDER = 4;

function rowBlock(term, row, { column, current, room }) {
  const marks = marksOf(term);
  const palette = paletteOf(term);
  const mark = current ? palette.mango(marks.on) : palette.grey(marks.off);
  const [first, ...rest] = chunks(row.label, room - 2);
  const head = `${mark} ${current ? term.bold(first) : first}`;
  const tail = rest.map((part) => `  ${part}`);
  if (!row.detail) return [head, ...tail];
  const gap = Math.max(0, column - textWidth(first)) + 2;
  const at = 2 + textWidth(first) + gap;
  const fits = textWidth(row.detail) <= room - at;
  if (fits || room - at >= HANGING_ROOM) {
    const [beside, ...below] = wrapped(row.detail, room - at);
    return [
      `${head}${" ".repeat(gap)}${palette.label(beside)}`,
      ...tail,
      ...below.map((part) => `${" ".repeat(at)}${palette.label(part)}`),
    ];
  }
  const under = wrapped(row.detail, room - UNDER);
  return [
    head,
    ...tail,
    ...under.map((part) => `${" ".repeat(UNDER)}${palette.label(part)}`),
  ];
}

function rowBlocks(term, rows, cursor, room) {
  const explained = rows.filter((row) => row.detail);
  const widest = Math.max(0, ...explained.map((row) => textWidth(row.label)));
  const column = Math.min(widest, LABEL_ROOM);
  return rows.map((row, index) =>
    rowBlock(term, row, { column, current: index === cursor, room }),
  );
}

export const divider = (term, room) =>
  term.plain
    ? ""
    : paletteOf(term).rule((term.unicode ? "─" : "-").repeat(room));

export function divided(term, blocks, { room, height }) {
  const line = divider(term, room);
  const apart = blocks.map((block, index) =>
    index < blocks.length - 1 ? [...block, line] : block,
  );
  return apart.flat().length <= height ? apart : blocks;
}

export function clipped(term, lines, height) {
  if (lines.length <= height) return lines;
  const kept = lines.slice(0, Math.max(1, height));
  const mark = term.unicode ? "…" : "...";
  const room = Math.max(8, (term.width ?? term.columns) - 1);
  const last = term.printable(kept.at(-1));
  kept[kept.length - 1] =
    textWidth(last) + mark.length <= room
      ? `${kept.at(-1)}${mark}`
      : cut(last, room - mark.length, "") + mark;
  return kept;
}

function scrolled(term, blocks, { height, top, cursor, room }) {
  const all = blocks.flat();
  if (all.length <= height) return { lines: all, top: 0 };
  const inside = Math.max(1, height - 1);
  const [from, to] = windowOf(blocks, inside, { top, cursor });
  const range = `rows ${from + 1}-${to + 1} of ${blocks.length}`;
  const shown = blocks.slice(from, to + 1).flat();
  return {
    lines: [
      ...clipped({ ...term, width: room }, shown, inside),
      paletteOf(term).label(range),
    ],
    top: from,
  };
}

export function questionBox(
  term,
  columns,
  { title, part, note = [], rows, cursor, top = 0, height = Infinity },
) {
  const boxed = isBoxed(term, columns);
  const width = boxWidth(columns);
  const room = Math.max(8, boxed ? width - 6 : columns - 3);
  const pad = height >= PADDED_FROM;
  const head = { title, part, tone: "question", pad };
  const above = boxed ? [] : heading(term, columns, head);
  const around = boxed ? box(term, width, head, []).length : above.length;
  const told = note.flatMap((line) => wrapped(line, room));
  const blocks = rowBlocks(term, rows, cursor, room);
  const least = blocks.flat().length;
  const shown =
    told.length > 0 && around + told.length + 1 + least <= height
      ? [...told.map(paletteOf(term).label), ""]
      : [];
  const left = Math.max(1, height - around - shown.length);
  const list = scrolled(term, divided(term, blocks, { room, height: left }), {
    height: left,
    top,
    cursor,
    room,
  });
  const lines = boxed
    ? box(term, width, head, [...shown, ...list.lines])
    : [...above, ...[...shown, ...list.lines].map((line) => `  ${line}`)];
  return {
    lines: clipped(term, lines, height),
    top: list.top,
    noteLeftOut: note.length > 0 && shown.length === 0,
  };
}
