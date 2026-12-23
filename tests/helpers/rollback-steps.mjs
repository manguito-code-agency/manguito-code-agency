import { runUpgrade } from "../../src/installer/upgrade.mjs";

export function rollbackWith(world, packageRoot, steps) {
  return runUpgrade({
    engineHome: world.engine,
    packageRoot,
    homedir: world.home,
    rollback: true,
    steps,
    env: world.env,
  });
}

export function stopAt(match) {
  return {
    add() {},
    step(label, fn) {
      if (match(label)) throw new Error("stopped half way");
      return fn();
    },
  };
}

export function busySwitch(meanwhile = () => {}) {
  return {
    add() {},
    step(label, fn) {
      if (!label.startsWith("Switching")) return fn();
      meanwhile();
      throw new Error("engine busy");
    },
  };
}
