import { UsageError } from "../report/pdf.mjs";

export const HEIGHTS = { 390: 844, 768: 1024, 1280: 800, 1440: 900 };

const MOBILE_BELOW = 768;

export function parseSizes(text = "") {
  const names = [...new Set(text.split(","))];
  if (!names.every((name) => Object.hasOwn(HEIGHTS, name))) {
    throw new UsageError(
      `--sizes takes a comma list of ${Object.keys(HEIGHTS).join(", ")}`,
    );
  }
  return names.map(Number);
}

export const metrics = (width) => ({
  width,
  height: HEIGHTS[width],
  deviceScaleFactor: 1,
  mobile: width < MOBILE_BELOW,
});
