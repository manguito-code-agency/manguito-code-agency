import { readdirSync } from "node:fs";
import { confinedDir } from "./checklist.mjs";

const PENDING = ".agents/state/tracker/pending";
const ENTRY = /^\d{4}-\d{2}-\d{2}-[A-Za-z0-9._-]{1,120}\.md$/;

function waiting(workspace) {
  const dir = confinedDir(workspace, PENDING);
  if (dir === null) return 0;
  try {
    return readdirSync(dir, { withFileTypes: true }).filter(
      (entry) => entry.isFile() && ENTRY.test(entry.name),
    ).length;
  } catch {
    return 0;
  }
}

export const tracker = {
  key: "tracker",
  events: ["session-start"],
  run(event, ctx) {
    const count = waiting(ctx.workspace);
    if (count === 0) return null;
    const subject = count === 1 ? "1 update is" : `${count} updates are`;
    return {
      action: "warn",
      message: `Tracker: ${subject} waiting to be sent. Tell the owner: /mca-issues pending lists them and /mca-issues send sends them.`,
    };
  },
};
