import { paletteOf } from "./palette.mjs";
import { textWidth, wrapped } from "./text-width.mjs";

const WIDEST = 68;
const FRAMED_FROM = 60;

const FRAMES = {
  info: (palette) => (at, total, text) => palette.grey(text),
  ready: (palette) => (at, total, text) => palette.leaf(text),
  question: (palette) => palette.fade,
};

export const boxWidth = (columns) => Math.min(columns - 2, WIDEST);

export const isBoxed = (term, columns) =>
  term.unicode && !term.plain && columns >= FRAMED_FROM;

function leadOf(term) {
  if (term.plain) return "";
  return term.unicode ? "──" : "*";
}

export function heading(term, columns, { title, part, tone = "info" }) {
  const paint = FRAMES[tone](paletteOf(term));
  const lead = leadOf(term);
  const text = [part, title].filter(Boolean).join(" ");
  const room = Math.max(1, columns - 1 - (lead ? lead.length + 1 : 0));
  return wrapped(text, room).map((line, index) => {
    if (!lead) return term.bold(line);
    const mark = index === 0 ? paint(0, 1, lead) : " ".repeat(lead.length);
    return `${mark} ${term.bold(line)}`;
  });
}

export function box(
  term,
  width,
  { title, part, tone = "info", pad = true },
  lines,
) {
  const palette = paletteOf(term);
  const paint = FRAMES[tone](palette);
  const head = [part, title].filter(Boolean).join(" ");
  const fits = textWidth(head) <= width - 6;
  const named = (text) => {
    if (part && text.startsWith(`${part} `)) {
      return `${palette.label(part)} ${term.bold(text.slice(part.length + 1))}`;
    }
    return term.bold(text);
  };
  const blank = pad ? [""] : [];
  const inside = [
    ...blank,
    ...(fits || !head ? [] : wrapped(head, width - 6).map(named)),
    ...lines,
    ...blank,
  ];
  const total = inside.length + 2;
  const top =
    fits && head
      ? `${paint(0, total, "╭─")} ${named(head)} ${paint(0, total, `${"─".repeat(width - textWidth(head) - 5)}╮`)}`
      : paint(0, total, `╭${"─".repeat(width - 2)}╮`);
  return [
    top,
    ...inside.map((line, index) => {
      const side = paint(index + 1, total, "│");
      const shown = textWidth(term.printable(line));
      return `${side}  ${line}${" ".repeat(Math.max(0, width - 4 - shown))}${side}`;
    }),
    paint(total - 1, total, `╰${"─".repeat(width - 2)}╯`),
  ];
}
