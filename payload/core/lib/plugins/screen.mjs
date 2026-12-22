export const SCREEN_WIDTH = 76;

const MIN_WIDTH = 24;
const CONTINUED = " ".repeat(8);
const WIDE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE30-\uFE4F\uFF00-\uFF60\uFFE0-\uFFE6]|\p{Extended_Pictographic}/u;
const ADDRESS = /([a-z][a-z0-9+.-]*:\/\/)([^\s/\\?#"'`<>]+)/gi;

export function screenWidth(columns = SCREEN_WIDTH + 1) {
  return Math.max(MIN_WIDTH, Math.min(columns - 1, SCREEN_WIDTH));
}

const columnsOf = (char) => (WIDE.test(char) ? 2 : 1);
const sizeOf = (word) =>
  [...word].reduce((sum, char) => sum + columnsOf(char), 0);

export function fit(line, width = SCREEN_WIDTH) {
  const out = [];
  let current = /^ */.exec(line)[0];
  let used = current.length;
  let empty = true;
  const wrap = () => {
    out.push(current);
    current = CONTINUED;
    used = CONTINUED.length;
    empty = true;
  };
  for (const word of line.split(/\s+/u).filter(Boolean)) {
    const gap = empty ? "" : " ";
    if (used + gap.length + sizeOf(word) <= width) {
      current += `${gap}${word}`;
      used += gap.length + sizeOf(word);
      empty = false;
      continue;
    }
    if (!empty) wrap();
    for (const char of word) {
      if (used + columnsOf(char) > width) wrap();
      current += char;
      used += columnsOf(char);
      empty = false;
    }
  }
  out.push(current);
  return out;
}

export function fitAll(lines, width) {
  return lines.flatMap((line) => fit(line, width));
}

export function asciiHosts(text) {
  return text.replace(ADDRESS, (found, scheme, authority) => {
    const at = authority.lastIndexOf("@") + 1;
    const address = `${scheme}${authority.slice(at)}`;
    if (!URL.canParse(address)) return found;
    return `${scheme}${authority.slice(0, at)}${new URL(address).host || authority.slice(at)}`;
  });
}
