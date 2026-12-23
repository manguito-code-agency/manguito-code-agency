import { test } from "node:test";
import assert from "node:assert/strict";
import { readIn, withLaneWorld } from "../helpers/git-repo.mjs";
import { putFile } from "../helpers/git-world.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const LF = "\n";
const CRLF = "\r\n";
const text = (ending, ...lines) => lines.map((line) => line + ending).join("");

function commitEnding(world, autocrlf, ending) {
  world.git("config", "core.autocrlf", autocrlf);
  world.commit(
    "win.txt",
    text(ending, "one", "two", "three"),
    "chore: endings",
  );
}

function editLine(lane, rel) {
  lane.put(rel, lane.read(rel).replace("two", "lane"));
}

for (const [autocrlf, ending] of [
  ["true", LF],
  ["true", CRLF],
  ["input", LF],
  ["input", CRLF],
  ["false", LF],
  ["false", CRLF],
]) {
  test(
    `land keeps ${JSON.stringify(ending)} line endings with core.autocrlf=${autocrlf}`,
    withLaneWorld((world) => {
      commitEnding(world, autocrlf, ending);
      const lane = world.open();
      editLine(lane, "win.txt");
      const result = world.land();
      assert.equal(result.code, 0, result.err);
      assert.equal(
        readIn(world.repo, "win.txt"),
        text(ending, "one", "lane", "three"),
      );
      const dropped = world.drop();
      assert.equal(dropped.code, 0, dropped.err);
    }),
  );
}

for (const [from, to] of [
  [LF, CRLF],
  [CRLF, LF],
]) {
  test(
    `a lane that rewrites ${JSON.stringify(from)} as ${JSON.stringify(to)} lands that way`,
    withLaneWorld((world) => {
      commitEnding(world, "false", from);
      const lane = world.open();
      lane.put("win.txt", text(to, "one", "two", "three"));
      const result = world.land();
      assert.equal(result.code, 0, result.err);
      assert.equal(
        readIn(world.repo, "win.txt"),
        text(to, "one", "two", "three"),
      );
    }),
  );
}

for (const [name, local, inLane] of [
  ["the machine's setting", null, CRLF],
  ["the repository's own setting", "false", LF],
]) {
  test(
    `a lane checks files out by ${name}`,
    withLaneWorld((world) => {
      world.git("config", "--unset", "core.autocrlf");
      if (local !== null) world.git("config", "core.autocrlf", local);
      const home = makeTempDir("mca-home-");
      putFile(home, ".gitconfig", "[core]\n\tautocrlf = true\n");
      const env = { HOME: home, XDG_CONFIG_HOME: home };
      const lane = world.open("one", { env });
      assert.equal(
        lane.read("src/app.txt"),
        text(inLane, "one", "two", "three"),
      );
    }),
  );
}
