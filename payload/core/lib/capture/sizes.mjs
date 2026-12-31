import { UsageError } from "../report/pdf.mjs";

export const HEIGHTS = { 390: 844, 768: 1024, 1280: 800, 1440: 900 };

const MOBILE_BELOW = 768;
const CUSTOM = /^([1-9]\d{2,3})x([1-9]\d{2,3})$/;
const SMALLEST = 200;
const LARGEST = 4096;

function readSize(name) {
  if (Object.hasOwn(HEIGHTS, name)) {
    return { name, width: Number(name), height: HEIGHTS[name] };
  }
  const [, width, height] = CUSTOM.exec(name)?.map(Number) ?? [];
  const inside = (side) => side >= SMALLEST && side <= LARGEST;
  return inside(width) && inside(height) ? { name, width, height } : null;
}

export function parseSizes(text = "") {
  const sizes = [...new Set(text.split(","))].map(readSize);
  if (sizes.includes(null)) {
    throw new UsageError(
      `--sizes takes a comma list of ${Object.keys(HEIGHTS).join(", ")} or <width>x<height> (${SMALLEST} to ${LARGEST})`,
    );
  }
  return sizes;
}

export const metrics = ({ width, height }) => ({
  width,
  height,
  deviceScaleFactor: 1,
  mobile: width < MOBILE_BELOW,
});
