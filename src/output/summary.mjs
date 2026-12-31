import { box, boxWidth, heading, isBoxed } from "./box.mjs";
import { paletteOf } from "./palette.mjs";
import { textWidth, wrapped } from "./text-width.mjs";
import { HIDDEN } from "../../payload/core/lib/printable.mjs";

const WIDEST = 76;
const STACKED_BELOW = 60;
const INDENT = "    ";
const GAP = 3;
const MARKED_LABEL = 16;

const UNSEEN = new RegExp(HIDDEN.source, "gu");

const MARKS = {
  done: {
    unicode: "✓",
    ascii: "ok",
    plain: "done",
    color: "leaf",
  },
  note: { unicode: "!", ascii: "!", plain: "", color: "amber" },
  warn: { unicode: "!", ascii: "!", plain: "warning", color: "amber" },
  fail: { unicode: "✗", ascii: "x", plain: "failed", color: "red" },
};

const cleaned = (term, value) => term.clean(value).replace(UNSEEN, "");

const glyphSet = (term) => {
  if (term.plain) return "plain";
  return term.unicode ? "unicode" : "ascii";
};

function labelOf(term, row, palette) {
  const name = cleaned(term, row.label);
  const mark = MARKS[row.mark];
  const glyph = mark?.[glyphSet(term)];
  if (!glyph) {
    const style = mark ? palette[mark.color] : palette.label;
    return { text: name, shown: style(name), paint: style };
  }
  const style = palette[mark.color];
  return {
    text: `${glyph} ${name}`,
    shown: `${style(glyph)} ${name}`,
    paint: (line) =>
      line.startsWith(glyph)
        ? `${style(glyph)}${line.slice(glyph.length)}`
        : line,
  };
}

function headLines(label, room) {
  if (textWidth(label.text) <= room) return [label.shown];
  return wrapped(label.text, room).map(label.paint);
}

function rowLines(term, row, { label, column, room, stacked, indent }) {
  const values = row.values.flatMap((value) => {
    const text = cleaned(term, value);
    return row.whole ? [text] : wrapped(text, room);
  });
  if (stacked) {
    return [
      ...headLines(label, room + 2).map((line) => `${indent}${line}`),
      ...values.map((value) => `${indent}  ${value}`),
    ];
  }
  const pad = " ".repeat(column - textWidth(label.text));
  const blank = " ".repeat(column);
  return values.map((value, index) =>
    index === 0
      ? `${indent}${label.shown}${pad}${value}`
      : `${indent}${blank}${value}`,
  );
}

function spokenLines(term, columns, row, label) {
  const [first, ...rest] = row.values.map((value) => cleaned(term, value));
  const room = Math.max(8, columns - 1 - INDENT.length);
  if (row.whole) {
    return [`${label.text}:`, ...[first, ...rest].map((text) => INDENT + text)];
  }
  const [head, ...tail] = wrapped(`${label.text}: ${first}`, columns - 1);
  return [
    head,
    ...[...tail, ...rest.flatMap((value) => wrapped(value, room))].map(
      (line) => `${INDENT}${line}`,
    ),
  ];
}

function bodyLines(term, columns, rows, boxed) {
  const palette = paletteOf(term);
  const labelled = rows.map((row) => ({
    row,
    label: labelOf(term, row, palette),
  }));
  if (term.plain) {
    return labelled.flatMap(({ row, label }) =>
      spokenLines(term, columns, row, label),
    );
  }
  const widest = Math.max(
    ...labelled.map(({ label }) => textWidth(label.text)),
  );
  const marked = rows.some((row) => row.mark);
  const column = Math.max(widest + GAP, marked ? MARKED_LABEL : 0);
  const indent = boxed ? "" : INDENT;
  const inner = boxed
    ? boxWidth(columns) - 6
    : Math.min(columns - 1, WIDEST) - INDENT.length;
  const stacked = columns < STACKED_BELOW || column > inner / 2;
  const room = Math.max(8, inner - (stacked ? 2 : column));
  return labelled.flatMap(({ row, label }) =>
    rowLines(term, row, {
      label,
      column,
      room,
      stacked,
      indent: stacked && !boxed ? "  " : indent,
    }),
  );
}

export function summaryBlock(term, columns, { title, part, tone, rows }) {
  const boxed = isBoxed(term, columns);
  const head = {
    title: cleaned(term, title),
    part: part && cleaned(term, part),
    tone,
  };
  const lines = bodyLines(term, columns, rows, boxed);
  if (boxed) return ["", ...box(term, boxWidth(columns), head, lines)];
  return ["", ...heading(term, columns, head), "", ...lines];
}
