import { test, describe } from "node:test";
import assert from "node:assert/strict";
import { createTerminal } from "../../src/output/terminal.mjs";
import { renderBanner } from "../../src/output/banner.mjs";
import {
  LOGO_UNICODE,
  LOGO_ASCII,
  LOGO_COLORS,
} from "../../src/output/logo.mjs";
import { makeStream, SGR, sgr } from "../helpers/fake-terminal.mjs";

const info = {
  version: "9.9.9",
  enginePath: "/work/root/.mca/engine",
  home: "/work/root",
  harnesses: ["claude", "antigravity"],
  roles: 15,
  skills: 9,
  models: [
    { harness: "claude", values: ["opus", "sonnet", "haiku"] },
    { harness: "antigravity", values: ["inherit", "inherit", "flash"] },
  ],
};

const build = ({ stream = {}, env = {}, platform = "darwin" } = {}) =>
  createTerminal({ stream: makeStream(stream), env, platform });

const strip = (line) => line.replace(new RegExp(SGR, "g"), "");

const drawn = (term, data) => renderBanner(term, data).slice(1, -1);

describe("content", () => {
  const lines = drawn(build({ env: { NO_COLOR: "1" } }), info);
  const text = lines.join("\n");

  const rows = [
    "manguito-code-agency 9.9.9",
    "kit folder ~/.mca/engine",
    "apps Claude Code, Antigravity",
    "roles 15 · skills 9",
    "claude opus · sonnet · haiku",
    "antigravity inherit · inherit · flash",
  ];
  for (const row of rows) {
    test(row, () => assert.ok(text.includes(row), text));
  }

  for (const enginePath of ["/opt/engine", `${info.home}2/engine`]) {
    test(`the engine path ${enginePath} is left alone outside home`, () => {
      const out = drawn(build({ env: { NO_COLOR: "1" } }), {
        ...info,
        enginePath,
      });
      assert.ok(out.join("\n").includes(`kit folder ${enginePath}`));
    });
  }

  test("printed values lose control characters", () => {
    const out = drawn(build({ env: { NO_COLOR: "1" } }), {
      ...info,
      version: "1\u001b[2K.0",
    });
    assert.ok(!out.join("").includes("\u001b"));
  });
});

describe("layout", () => {
  test("wide: art on the left, info on the right, centred", () => {
    const lines = drawn(
      build({ stream: { columns: 100 }, env: { NO_COLOR: "1" } }),
      info,
    );
    assert.equal(lines.length, LOGO_UNICODE.length);
    lines.forEach((line, i) =>
      assert.ok(line.startsWith(LOGO_UNICODE[i]), `row ${i}`),
    );
    const first = lines.findIndex((l) => l.includes("manguito-code-agency"));
    const last = lines.findLastIndex((l) => l.includes("antigravity inherit"));
    assert.equal(first, Math.floor((LOGO_UNICODE.length - 6) / 2));
    assert.equal(last - first, 5);
  });

  test("narrow: art first, then the info below", () => {
    const lines = drawn(
      build({ stream: { columns: 50 }, env: { NO_COLOR: "1" } }),
      info,
    );
    assert.deepEqual(lines.slice(0, LOGO_UNICODE.length), LOGO_UNICODE);
    assert.ok(lines.at(-1).includes("antigravity"));
    assert.ok(lines.length > LOGO_UNICODE.length);
  });

  test("the switch is at 72 columns", () => {
    const at = (columns) =>
      drawn(build({ stream: { columns }, env: { NO_COLOR: "1" } }), info)
        .length;
    assert.equal(at(72), LOGO_UNICODE.length);
    assert.ok(at(71) > LOGO_UNICODE.length);
  });
});

describe("glyph set", () => {
  test("legacy Windows gets the ASCII art and a slash separator", () => {
    const lines = drawn(
      build({ platform: "win32", env: { NO_COLOR: "1" } }),
      info,
    );
    lines.forEach((line, i) =>
      assert.ok(line.startsWith(LOGO_ASCII[i]), `row ${i}`),
    );
    assert.match(lines.join("\n"), /\/ skills 9/);
    assert.match(lines.join("\n"), /opus \/ sonnet \/ haiku/);
    assert.match(lines.join("\n"), /^[\x20-\x7e\n]*$/);
  });

  test("Unicode terminals use the separator dot", () => {
    const text = drawn(build({ env: { NO_COLOR: "1" } }), info).join("");
    assert.ok(text.includes("·"));
  });
});

describe("colour", () => {
  const cases = [
    [24, sgr("38;2;")],
    [8, sgr("38;5;")],
    [4, sgr("33m")],
  ];
  for (const [depth, pattern] of cases) {
    test(`depth ${depth}`, () => {
      const text = drawn(build({ stream: { depth } }), info).join("\n");
      assert.match(text, pattern);
    });
  }

  test("art keeps its shape once the codes are removed", () => {
    const lines = drawn(build({ stream: { columns: 100 } }), info);
    lines.forEach((line, i) =>
      assert.ok(strip(line).startsWith(LOGO_UNICODE[i]), `row ${i}`),
    );
  });

  test("every cell carries its own exact colour at 24-bit depth", () => {
    const lines = drawn(build({ stream: { depth: 24 } }), info);
    LOGO_UNICODE.forEach((row, r) => {
      const want = [...row]
        .map((cell, c) => {
          if (cell === " ") return cell;
          const v = Number.parseInt(LOGO_COLORS[r][c].slice(1), 16);
          return `\u001b[38;2;${v >> 16};${(v >> 8) & 255};${v & 255}m${cell}\u001b[0m`;
        })
        .join("");
      assert.ok(lines[r].startsWith(want), `row ${r}`);
    });
  });

  test("only painted cells carry a code", () => {
    const lines = drawn(build(), info);
    const painted = lines.slice(0, LOGO_UNICODE.length);
    painted.forEach((line, i) => {
      const spaces = LOGO_UNICODE[i].match(/^ */)[0].length;
      assert.ok(line.startsWith(" ".repeat(spaces)));
    });
  });

  const plain = [
    [{ depth: 1 }, {}],
    [{}, { NO_COLOR: "1" }],
  ];
  for (const [stream, env] of plain) {
    test(`no SGR at ${JSON.stringify(stream)} ${JSON.stringify(env)}`, () => {
      const text = drawn(build({ stream, env }), info).join("\n");
      assert.ok(!text.includes("\u001b"));
    });
  }
});

describe("margin", () => {
  for (const columns of [50, 100]) {
    test(`one empty line above and one below at ${columns} columns`, () => {
      const lines = renderBanner(build({ stream: { columns } }), info);
      assert.deepEqual([lines[0], lines.at(-1)], ["", ""]);
      assert.notEqual(strip(lines[1]).trim(), "");
      assert.notEqual(strip(lines.at(-2)).trim(), "");
    });
  }
});

test("empty when not a terminal", () => {
  assert.deepEqual(renderBanner(build({ stream: { isTTY: false } }), info), []);
});
