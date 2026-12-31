const SUN_TO_EMBER = [
  "#ffe22e",
  "#ffc01e",
  "#ffa216",
  "#ff8c10",
  "#f56f0b",
  "#dd5207",
];
const DEEP_SUN_TO_EMBER = [
  "#e08a00",
  "#ec7d06",
  "#f56f0b",
  "#e8600a",
  "#dd5207",
  "#c24604",
];

const TONES = {
  dark: {
    grey: "#9e9ea8",
    rule: "#4c4e60",
    mango: "#f56f0b",
    amber: "#ffa216",
    leaf: "#7ccb30",
    red: "#ff6b6f",
    label: "#9e9ea8",
    fade: SUN_TO_EMBER,
  },
  light: {
    grey: "#6a6a74",
    rule: "#c4c4cc",
    mango: "#c24604",
    amber: "#8f5600",
    leaf: "#3d7d13",
    red: "#c4262b",
    label: "#63636d",
    fade: DEEP_SUN_TO_EMBER,
  },
  unknown: {
    grey: "#80808a",
    rule: "#6c6c76",
    mango: "#e8600a",
    amber: "#b07800",
    leaf: "#4f9a1b",
    red: "#e5484d",
    label: null,
    fade: DEEP_SUN_TO_EMBER,
  },
};

export function paletteOf(term) {
  const tones = TONES[term.background ?? "unknown"];
  const painted = (name) => (text) => term.paint(tones[name], text);
  return {
    grey: painted("grey"),
    rule: painted("rule"),
    mango: painted("mango"),
    amber: painted("amber"),
    leaf: painted("leaf"),
    red: painted("red"),
    label: tones.label ? painted("label") : term.dim,
    fade: (at, total, text) => {
      const stop = Math.floor((at / total) * tones.fade.length);
      return term.paint(tones.fade[stop], text);
    },
  };
}
