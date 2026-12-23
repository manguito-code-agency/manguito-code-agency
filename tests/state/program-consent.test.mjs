import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  existsSync,
  linkSync,
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  clearConsent,
  consentRel,
  consentState as readConsent,
  writeConsent as storeConsent,
} from "../../payload/core/lib/state/program-consent.mjs";
import {
  isSealedBy,
  keyIdOf,
  LOCK_KEY_FILE,
  lockMac,
} from "../../payload/core/lib/lock-verify.mjs";
import { runConsentCommand } from "../../payload/core/lib/state/cli.mjs";
import { posixOnly } from "../helpers/platform.mjs";

let root = "";
let space = "";
let engine = "";

const engines = () => ({ engineDirs: [engine] });
const consentState = (workspace, skill) =>
  readConsent(workspace, skill, engines());
const writeConsent = (workspace, answer, skill) =>
  storeConsent(workspace, answer, skill, engines());

beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "mca-consent-"));
  space = join(root, "ws");
  mkdirSync(space);
  engine = makeEngine("engine", 7);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

function makeEngine(name, fill) {
  const dir = join(root, name);
  mkdirSync(dir);
  writeFileSync(join(dir, "lock.key"), Buffer.alloc(32, fill), { mode: 0o600 });
  return dir;
}

function plant(text, base = space) {
  mkdirSync(join(base, ".agents", "state"), { recursive: true });
  const file = join(base, ".agents", "state", "impeccable-consent.md");
  writeFileSync(file, text);
  return file;
}

function stateDir(base = space) {
  mkdirSync(join(base, ".agents", "state"), { recursive: true });
  return join(base, ".agents", "state", "impeccable-consent.md");
}

const consentPath = (base = space) =>
  join(base, ".agents", "state", "impeccable-consent.md");

function sealedText(answer, base = space, keys = engines()) {
  mkdirSync(join(base, ".agents"), { recursive: true });
  storeConsent(base, answer, "impeccable", keys);
  const text = readFileSync(consentPath(base), "utf8");
  rmSync(join(base, ".agents"), { recursive: true });
  return text;
}

function lockLabelled(answer) {
  const key = readFileSync(join(engine, LOCK_KEY_FILE));
  const body = { consent: "impeccable", answer, keyId: keyIdOf(key) };
  return `program: ${answer}\nseal: ${body.keyId} ${lockMac(body, key, space)}\n`;
}

const readings = [
  ["allowed", () => sealedText("allowed"), "allowed"],
  ["refused", () => sealedText("refused"), "refused"],
  [
    "allowed with CRLF line ends",
    () => sealedText("allowed").replaceAll("\n", "\r\n"),
    "allowed",
  ],
  [
    "allowed without a newline",
    () => sealedText("allowed").trimEnd(),
    "allowed",
  ],
  ["an unsealed yes from an older kit", () => "program: allowed\n", "missing"],
  ["an unsealed no from an older kit", () => "program: refused\n", "refused"],
  [
    "a refusal edited into a yes",
    () => sealedText("refused").replace("refused", "allowed"),
    "missing",
  ],
  [
    "a yes sealed for another workspace",
    () => sealedText("allowed", join(root, "elsewhere")),
    "missing",
  ],
  [
    "a yes sealed with another key",
    () =>
      sealedText("allowed", space, { engineDirs: [makeEngine("other-e", 9)] }),
    "missing",
  ],
  [
    "an unsealed no with a line after it",
    () => "program: refused\nx",
    "refused",
  ],
  [
    "a refusal sealed for another workspace",
    () => sealedText("refused", join(root, "elsewhere")),
    "refused",
  ],
  [
    "a refusal sealed with another key",
    () =>
      sealedText("refused", space, { engineDirs: [makeEngine("other-r", 9)] }),
    "refused",
  ],
  [
    "a refusal sealed with the install record's label",
    () => lockLabelled("refused"),
    "refused",
  ],
  ["a yes before a no", () => "program: allowed\nprogram: refused", "missing"],
  [
    "a yes sealed with the install record's label",
    () => lockLabelled("allowed"),
    "missing",
  ],
  ["garbage", () => "program: maybe", "missing"],
  ["empty", () => "", "missing"],
  [
    "over 128 bytes",
    () => `${sealedText("allowed")}${" ".repeat(80)}`,
    "missing",
  ],
  [
    "a refusal over 128 bytes",
    () => `${sealedText("refused")}a note ${"x".repeat(200)}`,
    "refused",
  ],
  ["a longer word than refused", () => "program: refusedx\n", "missing"],
];

const linkedRefusals = [
  ["a symlinked refusal", symlinkSync],
  ["a hard-linked refusal", linkSync],
];

const plantAllowed = (other) => plant(sealedText("allowed"), other);

const linked = [
  ["a symlinked leaf", (other) => symlinkSync(plantAllowed(other), stateDir())],
  ["a hard-linked leaf", (other) => linkSync(plantAllowed(other), stateDir())],
  [
    "a symlinked state folder",
    (other) => {
      plantAllowed(other);
      mkdirSync(join(space, ".agents"), { recursive: true });
      symlinkSync(
        join(other, ".agents", "state"),
        join(space, ".agents", "state"),
      );
    },
  ],
  [
    "a symlinked .agents folder",
    (other) => {
      plantAllowed(other);
      symlinkSync(join(other, ".agents"), join(space, ".agents"));
    },
  ],
];

describe("consentState", () => {
  for (const [name, text, expected] of readings) {
    test(`${name} reads as ${expected}`, () => {
      plant(text());
      assert.equal(consentState(space), expected);
    });
  }

  for (const [name, build] of linked) {
    test(`${name} reads as missing`, posixOnly("links"), () => {
      build(join(root, "other"));
      assert.equal(consentState(space), "missing");
    });
  }

  for (const [name, link] of linkedRefusals) {
    test(`${name} stays refused`, posixOnly("links"), () => {
      const other = join(root, "other");
      link(plant(sealedText("refused"), other), stateDir());
      assert.equal(consentState(space), "refused");
    });
  }

  test("a consent seal never verifies as an install record", () => {
    const [, answer, , keyId, signature] = sealedText("allowed").split(/\s+/);
    const record = { consent: "impeccable", answer, keyId, signature };
    const key = readFileSync(join(engine, LOCK_KEY_FILE));
    assert.equal(isSealedBy(record, { key, workspace: space }), false);
  });

  test("no file reads as missing", () => {
    assert.equal(consentState(space), "missing");
  });

  test("a folder in place of the file reads as missing", () => {
    mkdirSync(join(space, ".agents", "state", "impeccable-consent.md"), {
      recursive: true,
    });
    assert.equal(consentState(space), "missing");
  });

  test(
    "a symlinked workspace still reads its own file",
    posixOnly("links"),
    () => {
      plant(sealedText("allowed"));
      const alias = join(root, "alias");
      symlinkSync(space, alias);
      assert.equal(consentState(alias), "allowed");
    },
  );
});

describe("mca.mjs consent impeccable", () => {
  function run(argv) {
    const out = [];
    const err = [];
    const code = runConsentCommand(argv, {
      cwd: root,
      ...engines(),
      write: (text) => out.push(text),
      writeErr: (text) => err.push(text),
    });
    return { code, out: out.join(""), err: err.join("") };
  }

  for (const [name, text, expected] of readings) {
    test(`prints ${expected} for ${name}`, () => {
      plant(text());
      assert.deepEqual(run(["impeccable", "--workspace", space]), {
        code: 0,
        out: `${expected}\n`,
        err: "",
      });
    });
  }

  test("rejects an unknown program", () => {
    const { code, err } = run(["other", "--workspace", space]);
    assert.equal(code, 2);
    assert.match(
      err,
      /Usage: mca.mjs consent <impeccable\|design-taste-frontend>/,
    );
  });
});

describe("mca.mjs consent impeccable allow|refuse|clear", () => {
  const consentFile = () =>
    join(space, ".agents", "state", "impeccable-consent.md");

  async function runWrite(action, { tty = true, reply = "yes" } = {}) {
    const out = [];
    const err = [];
    const asked = [];
    const code = await runConsentCommand(
      ["impeccable", action, "--workspace", space],
      {
        cwd: root,
        ...engines(),
        env: {},
        isTty: () => tty,
        ask: (question) => {
          asked.push(question);
          return Promise.resolve(reply);
        },
        write: (text) => out.push(text),
        writeErr: (text) => err.push(text),
      },
    );
    return { code, out: out.join(""), err: err.join(""), asked };
  }

  const answers = [
    ["allow", "allowed", /\nRun mca update to install/],
    ["refuse", "refused", /^(?![\s\S]*mca update)/],
  ];

  for (const [action, state, hint] of answers) {
    test(`${action} writes the answer after a typed yes`, async () => {
      mkdirSync(join(space, ".agents"));
      const result = await runWrite(action);
      assert.equal(result.code, 0);
      assert.match(result.out, /downloads a binary/);
      assert.match(result.out, new RegExp(`${state}\\n`));
      assert.match(result.out, hint);
      assert.match(
        readFileSync(consentFile(), "utf8"),
        new RegExp(`^program: ${state}\\nseal: [0-9a-f]{16} [0-9a-f]{64}\\n$`),
      );
      assert.equal(consentState(space), state);
      assert.deepEqual(readdirSync(join(space, ".agents", "state")), [
        "impeccable-consent.md",
      ]);
    });
  }

  test("an answer replaces the previous one", async () => {
    plant(sealedText("allowed"));
    await runWrite("refuse");
    assert.equal(consentState(space), "refused");
  });

  test("clear removes the file after a typed yes", async () => {
    plant(sealedText("allowed"));
    const result = await runWrite("clear");
    assert.equal(result.code, 0);
    assert.equal(existsSync(consentFile()), false);
    assert.equal(consentState(space), "missing");
  });

  test("without a TTY nothing is asked or written", async () => {
    mkdirSync(join(space, ".agents"));
    const result = await runWrite("allow", { tty: false });
    assert.equal(result.code, 1);
    assert.match(result.err, /your own terminal/);
    assert.deepEqual(result.asked, []);
    assert.equal(existsSync(consentFile()), false);
  });

  const notYes = ["", "y", "Yes", "yes please", "no", "YES"];

  for (const reply of notYes) {
    test(`the reply ${JSON.stringify(reply)} changes nothing`, async () => {
      mkdirSync(join(space, ".agents"));
      const result = await runWrite("allow", { reply });
      assert.equal(result.code, 1);
      assert.equal(existsSync(consentFile()), false);
    });
  }

  test("a yes with spaces around it counts", async () => {
    mkdirSync(join(space, ".agents"));
    assert.equal((await runWrite("allow", { reply: " yes \n" })).code, 0);
  });

  for (const [name, build] of linked) {
    test(`${name} is refused and left alone`, posixOnly("links"), async () => {
      build(join(root, "other"));
      const result = await runWrite("allow");
      assert.equal(result.code, 1);
      assert.match(result.err, /link/);
      assert.equal(consentState(space), "missing");
      assert.match(
        readFileSync(consentPath(join(root, "other")), "utf8"),
        /^program: allowed\n/,
      );
    });
  }

  test("a missing .agents folder is refused", async () => {
    const result = await runWrite("allow");
    assert.equal(result.code, 1);
    assert.equal(existsSync(join(space, ".agents")), false);
  });

  test("writeConsent returns null for a folder in place of the file", () => {
    mkdirSync(consentFile(), { recursive: true });
    assert.equal(writeConsent(space, "allowed"), null);
  });

  test("without a lock key nothing is recorded", async () => {
    mkdirSync(join(space, ".agents"));
    rmSync(join(engine, "lock.key"));
    const result = await runWrite("allow");
    assert.equal(result.code, 1);
    assert.match(result.err, /no engine lock key/);
    assert.equal(existsSync(consentFile()), false);
  });

  test("rejects an unknown action", async () => {
    const result = await runWrite("grant");
    assert.equal(result.code, 2);
    assert.match(
      result.err,
      /Usage: mca.mjs consent <impeccable\|design-taste-frontend>/,
    );
  });
});

describe("consent per gated skill", () => {
  const skills = ["impeccable", "design-taste-frontend"];

  for (const skill of skills) {
    test(`${skill}: the file is ${skill}-consent.md and answers stay apart`, () => {
      mkdirSync(join(space, ".agents"));
      writeConsent(space, "allowed", skill);
      const other = skills.find((name) => name !== skill);
      assert.equal(consentState(space, skill), "allowed");
      assert.equal(consentState(space, other), "missing");
      assert.deepEqual(readdirSync(join(space, ".agents", "state")), [
        `${skill}-consent.md`,
      ]);
    });

    test(`${skill}: clear removes only its own file`, () => {
      mkdirSync(join(space, ".agents"));
      for (const name of skills) writeConsent(space, "refused", name);
      assert.equal(clearConsent(space, skill), true);
      assert.equal(consentState(space, skill), "missing");
      assert.equal(
        consentState(
          space,
          skills.find((name) => name !== skill),
        ),
        "refused",
      );
    });
  }

  test("a skill outside the gated list has no consent file", () => {
    assert.throws(() => consentRel("other"), /Not a gated skill/);
    assert.throws(() => consentState(space, "../x"), /Not a gated skill/);
    assert.throws(() => writeConsent(space, "allowed", "other"));
  });

  test("the command reads, notices and writes the taste answer", async () => {
    mkdirSync(join(space, ".agents"));
    const out = [];
    const err = [];
    const deps = {
      cwd: root,
      env: {},
      isTty: () => true,
      ask: () => Promise.resolve("yes"),
      write: (text) => out.push(text),
      writeErr: (text) => err.push(text),
      ...engines(),
    };
    const args = ["design-taste-frontend", "allow", "--workspace", space];
    assert.equal(await runConsentCommand(args, deps), 0);
    const text = out.join("");
    assert.match(text, /launch Chrome/);
    assert.match(text, /install design-taste-frontend's program/);
    assert.equal(consentState(space, "design-taste-frontend"), "allowed");
    assert.equal(consentState(space), "missing");
    out.length = 0;
    const read = ["design-taste-frontend", "--workspace", space];
    assert.equal(await runConsentCommand(read, deps), 0);
    assert.equal(out.join(""), "allowed\n");
  });
});
