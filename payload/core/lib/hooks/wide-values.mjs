import { LITERAL, MAX_VALUE_CHARS } from "./heredoc.mjs";
import { slashedDrivePath } from "./msys-paths.mjs";
import {
  assignedValue,
  createQuoting,
  followable,
  writtenAs,
} from "./shell-values.mjs";

function homeNames(home) {
  if (!followable(home, MAX_VALUE_CHARS)) return [];
  return /^[A-Za-z]:/.test(home) ? ["HOME", "USERPROFILE"] : ["HOME"];
}

function whole(text, { env, home }) {
  const value = assignedValue(text, env, home);
  return followable(value, MAX_VALUE_CHARS) && !LITERAL.test(value)
    ? slashedDrivePath(value)
    : null;
}

function writer(text, splitting) {
  const quoteAt = createQuoting(text);
  let nested = null;
  const written = (value, quote) => writtenAs(value, quote, splitting);
  return {
    enter(from) {
      nested = createQuoting(text, from);
    },
    value(value, at) {
      return LITERAL.test(value) ? value : written(value, quoteAt(at));
    },
    nested(value, at) {
      return LITERAL.test(value)
        ? value
        : written(value, nested(at)).replaceAll("'", "'\\''");
    },
  };
}

export function createWideValues() {
  let overflowed = false;
  return {
    path: slashedDrivePath,
    whole,
    homeNames,
    writer,
    splitting: () => ({ on: false, seen: false }),
    tooLong: () => {
      overflowed = true;
      return false;
    },
    overflowed: () => overflowed,
  };
}
