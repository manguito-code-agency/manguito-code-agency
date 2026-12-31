const ZERO_WIDTH = /[\p{Mn}\p{Me}\p{Cf}]/u;
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}\p{Emoji_Presentation}]/u;
const PICTOGRAPH = /^\p{Extended_Pictographic}|^[#*0-9]/u;
const EMOJI_STYLE = "\ufe0f";
const UNITS = /.\ufe0f?/gsu;

const units = (text) => text.match(UNITS) ?? [];

function charWidth(char) {
  if (char.endsWith(EMOJI_STYLE) && PICTOGRAPH.test(char)) return 2;
  if (ZERO_WIDTH.test(char)) return 0;
  return WIDE.test(char) ? 2 : 1;
}

export function textWidth(text) {
  return units(text).reduce((sum, char) => sum + charWidth(char), 0);
}

function sliceToWidth(text, room) {
  let used = 0;
  let out = "";
  for (const char of units(text)) {
    used += charWidth(char);
    if (used > room) break;
    out += char;
  }
  return out;
}

export const counted = (count, noun) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export function cut(text, room, ellipsis) {
  if (textWidth(text) <= room) return text;
  if (room <= ellipsis.length) return sliceToWidth(text, room);
  return sliceToWidth(text, room - ellipsis.length) + ellipsis;
}

export function chunks(text, room) {
  const out = [];
  let rest = text;
  while (rest) {
    const part = sliceToWidth(rest, room) || units(rest)[0];
    out.push(part);
    rest = rest.slice(part.length);
  }
  return out;
}

export function pack(pieces, room, style = (piece) => piece.text) {
  const lines = [];
  let used = 0;
  for (const piece of pieces) {
    for (const text of chunks(piece.text, room)) {
      const width = textWidth(text);
      const shown = style({ ...piece, text });
      if (lines.length && used + 2 + width <= room) {
        lines[lines.length - 1] += `  ${shown}`;
        used += 2 + width;
      } else {
        lines.push(shown);
        used = width;
      }
    }
  }
  return lines;
}

export function wrapped(text, room) {
  const lines = [];
  for (const word of text.split(" ").flatMap((part) => chunks(part, room))) {
    const joined = lines.length ? `${lines.at(-1)} ${word}` : word;
    if (lines.length && textWidth(joined) <= room) {
      lines[lines.length - 1] = joined;
    } else {
      lines.push(word);
    }
  }
  return lines;
}

export function windowOf(blocks, height, { top, cursor }) {
  const fits = (from, to) => blocks.slice(from, to + 1).flat().length <= height;
  let from = Math.min(top, cursor);
  while (from < cursor && !fits(from, cursor)) from += 1;
  while (from > 0 && fits(from - 1, blocks.length - 1)) from -= 1;
  let to = from;
  while (to + 1 < blocks.length && fits(from, to + 1)) to += 1;
  return [from, to];
}
