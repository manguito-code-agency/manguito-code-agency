import { HIDDEN } from "../../payload/core/lib/printable.mjs";

const HIDDEN_CHARS = new RegExp(HIDDEN.source, "gu");
const PLAIN_WORD = /^[\w@%+=:,./~-]+$/;
const WINDOWS_PLAIN = /^(?!@)[\w@+:./\\-]+$/;
const WINDOWS_UNSAFE = /["$`%&^\u201c-\u201e]/;
const WINDOWS_TRAILING = /(?<=[^\\:])\\+$/;

function quoted(shown, platform, always) {
  if (platform !== "win32") {
    return !always && PLAIN_WORD.test(shown)
      ? shown
      : `'${shown.replaceAll("'", `'\\''`)}'`;
  }
  if (!always && WINDOWS_PLAIN.test(shown)) return shown;
  if (WINDOWS_UNSAFE.test(shown)) return null;
  return `"${shown.replace(WINDOWS_TRAILING, "")}"`;
}

export function commandArgument(text, platform, { always = false } = {}) {
  const shown = text.replace(HIDDEN_CHARS, "");
  const word = quoted(shown, platform, always);
  if (word !== null) return { word, note: "" };
  return {
    word: "<folder>",
    note: ` (<folder> is ${shown}; type it yourself, a Windows shell would run part of that name)`,
  };
}
