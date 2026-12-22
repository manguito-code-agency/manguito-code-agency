import { join } from "node:path";
import { loadKit } from "../compiler/kit.mjs";
import { buildContext } from "../hooks/config.mjs";
import { guard } from "../hooks/gates/guard.mjs";
import { LaneError } from "./paths.mjs";

export function readOnlyPaths({ workspace, env, mainDir, changed }) {
  let kit;
  try {
    kit = loadKit(workspace);
  } catch (error) {
    throw new LaneError(
      `not landed: cannot read the guard's read-only list from the kit settings. ${error.message}`,
    );
  }
  const context = {
    ...buildContext({ workspace, kit, env }),
    config: kit.gates?.guard ?? {},
  };
  return changed.filter(
    (rel) =>
      guard.run(
        { tool: "write", paths: [join(mainDir, rel)], content: "" },
        context,
      ) !== null,
  );
}
