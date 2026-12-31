import { isUnprintable } from "../../payload/core/lib/printable.mjs";

const ESC = String.fromCharCode(27);
const RESET = `${ESC}[0m`;
const ESCAPE_SEQUENCES = new RegExp(
  `${ESC}\\][^\\u0007${ESC}]*(?:\\u0007|${ESC}\\\\)|${ESC}\\[[0-?]*[ -/]*[@-~]`,
  "g",
);

const GREY_BELOW = 0.15;
const RED_BELOW = 30;
const GREEN_FROM = 75;
const BACKGROUNDS = { 7: "light", 15: "light" };

const CUBE_LEVELS = [0, 95, 135, 175, 215, 255];
const GREY_RAMP = Array.from({ length: 24 }, (_, i) => 8 + 10 * i);
const DIM = 2;

function parseHex(hex) {
  const value = Number.parseInt(hex.slice(1), 16);
  return [(value >> 16) & 255, (value >> 8) & 255, value & 255];
}

function hue([r, g, b]) {
  const max = Math.max(r, g, b);
  const span = max - Math.min(r, g, b);
  if (span === 0) return 0;
  if (max === r) return (60 * (((g - b) / span) % 6) + 360) % 360;
  if (max === g) return 60 * ((b - r) / span + 2);
  return 60 * ((r - g) / span + 4);
}

function backgroundOf(value) {
  const code = String(value ?? "")
    .split(";")
    .at(-1);
  if (!/^\d+$/.test(code) || Number(code) > 15) return null;
  return BACKGROUNDS[Number(code)] ?? "dark";
}

function nearestBasic(rgb) {
  const max = Math.max(...rgb);
  if (max - Math.min(...rgb) < max * GREY_BELOW) return DIM;
  const angle = hue(rgb);
  if (angle < RED_BELOW) return 31;
  if (angle < GREEN_FROM) return 33;
  return 32;
}

function closestIndex(levels, value) {
  const gaps = levels.map((level) => Math.abs(level - value));
  return gaps.indexOf(Math.min(...gaps));
}

const distance = (from, to) =>
  from.reduce((sum, value, i) => sum + (value - to[i]) ** 2, 0);

function nearest256(rgb) {
  const [r, g, b] = rgb.map((value) => closestIndex(CUBE_LEVELS, value));
  const cube = [r, g, b].map((at) => CUBE_LEVELS[at]);
  const mean = (rgb[0] + rgb[1] + rgb[2]) / 3;
  const step = closestIndex(GREY_RAMP, mean);
  const grey = Array(3).fill(GREY_RAMP[step]);
  if (distance(rgb, grey) < distance(rgb, cube)) return 232 + step;
  return 16 + 36 * r + 6 * g + b;
}

export function createTerminal({
  stream,
  input,
  env = {},
  platform = process.platform,
} = {}) {
  const tty = stream?.isTTY === true && env.TERM !== "dumb";
  const noColor = env.NO_COLOR !== undefined && env.NO_COLOR !== "";
  const colorCapable = stream?.hasColors?.(env) === true;
  const color = tty && !noColor && colorCapable;
  const depth = color ? (stream.getColorDepth?.(env) ?? 1) : 1;
  const unicode =
    env.TERM !== "linux" &&
    (platform !== "win32" ||
      Boolean(env.WT_SESSION) ||
      env.TERM_PROGRAM === "vscode" ||
      env.ConEmuANSI === "ON");
  const plain =
    env.MCA_PLAIN === "1" ||
    env.TERM === "dumb" ||
    (input?.isTTY === true && typeof input.setRawMode !== "function");
  const columns = stream?.columns || 80;

  const wrap = (code, text) =>
    color ? `${ESC}[${code}m${text}${RESET}` : text;

  const paint = (hex, text) => {
    if (!color || !hex || depth < 4) return text;
    const rgb = parseHex(hex);
    if (depth >= 24) return wrap(`38;2;${rgb.join(";")}`, text);
    if (depth >= 8) return wrap(`38;5;${nearest256(rgb)}`, text);
    return wrap(nearestBasic(rgb), text);
  };

  const printable = (text) =>
    [...String(text ?? "").replace(ESCAPE_SEQUENCES, "")]
      .filter((char) => !isUnprintable(char))
      .join("");

  return {
    tty,
    color,
    depth,
    unicode,
    plain,
    background: backgroundOf(env.COLORFGBG),
    columns,
    env,
    printable,
    clean: (value) => printable(String(value ?? "").replace(/\s+/g, " ")),
    bold: (text) => wrap(1, text),
    dim: (text) => wrap(2, text),
    green: (text) => wrap(32, text),
    red: (text) => wrap(31, text),
    cyan: (text) => wrap(36, text),
    paint,
  };
}
