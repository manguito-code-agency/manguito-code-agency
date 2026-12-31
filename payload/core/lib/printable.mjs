const BIDI = new Set([
  0x061c, 0x200e, 0x200f, 0x202a, 0x202b, 0x202c, 0x202d, 0x202e, 0x2066,
  0x2067, 0x2068, 0x2069,
]);

export const counted = (count, noun) =>
  `${count} ${noun}${count === 1 ? "" : "s"}`;

export function isUnprintable(char, { keepTab = true } = {}) {
  const code = char.charCodeAt(0);
  if (code === 9) return !keepTab;
  return code <= 0x1f || (code >= 0x7f && code <= 0x9f) || BIDI.has(code);
}

export function stripUnprintable(text) {
  return [...String(text ?? "")]
    .filter((char) => !isUnprintable(char, { keepTab: false }))
    .join("");
}

export const HIDDEN =
  /[\p{Cc}\p{Cf}\p{Cs}\p{Zl}\p{Zp}\p{Variation_Selector}\u115F\u1160\u2800\u3164\uFFA0]|\u{34F}/u;
