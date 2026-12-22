const BREAKS = /[\r\n\u2028\u2029]+/;
const INVISIBLE = /[\p{Cc}\p{Cf}\p{Zl}\p{Zp}\p{Variation_Selector}]/gu;

export function visible(text) {
  return String(text).replace(INVISIBLE, "");
}

export function oneLine(message) {
  return String(message)
    .replaceAll("\t", " ")
    .split(BREAKS)
    .map((part) => visible(part).trim())
    .filter((part) => part !== "")
    .reduce((joined, part) => {
      if (joined === "") return part;
      return `${joined}${/[:;,.]$/.test(joined) ? " " : "; "}${part}`;
    }, "");
}
