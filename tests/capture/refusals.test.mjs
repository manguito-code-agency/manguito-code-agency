import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdirSync, readdirSync, readFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import {
  allowsRequest,
  isUrl,
  loopbackUrl,
} from "../../payload/core/lib/capture/target.mjs";
import { onWindows } from "../helpers/platform.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";
import { writeAt } from "../report/helpers.mjs";
import { REFERENCES, ROUND, shoot } from "./helpers.mjs";

const accepted = [
  ["http://localhost:3000/a?b=1#c", "localhost"],
  ["HTTP://LOCALHOST/", "localhost"],
  ["http://127.0.0.1", "127.0.0.1"],
  ["http://127.9.8.7:80/", "127.9.8.7"],
  ["http://2130706433/", "127.0.0.1"],
  ["http://0x7f.1/", "127.0.0.1"],
  ["http://[0:0:0:0:0:0:0:1]:8080/", "[::1]"],
];

for (const [target, host] of accepted) {
  test(`${target} is loopback`, () => {
    assert.equal(loopbackUrl(target).hostname, host);
  });
}

const refused = [
  "http://example.com/",
  "http://localhost.example.com/",
  "http://127.0.0.1.example.com/",
  "http://localhost./",
  "http://a.localhost/",
  "http://0.0.0.0:3000/",
  "http://128.0.0.1/",
  "http://10.0.0.1/",
  "http://169.254.169.254/",
  "http://[::]/",
  "http://[::ffff:127.0.0.1]/",
  "http://[fe80::1]/",
  "http://user@localhost/",
  "http://:secret@127.0.0.1/",
  "http://localhost@example.com/",
  "http://example.com\\@localhost/",
  "http://example.com#@localhost",
  "http://999.0.0.1/",
  "https://localhost/",
  "file:///etc/hosts",
  "data:text/html,x",
  "javascript:alert(1)",
  "chrome://version",
  "ws://localhost/",
  "localhost:3000",
];

for (const target of refused) {
  test(`${target} is refused before any browser`, async () => {
    assert.equal(isUrl(target), true);
    for (const allow of [undefined, true]) {
      const result = await shoot({ target, flags: { "allow-network": allow } });
      assert.equal(result.code, 2);
      assert.match(result.err, /URL refused: /);
      assert.equal(result.calls.length, 0);
    }
  });
}

const requests = [
  ["http://localhost:9/a", true],
  ["https://127.0.0.1/a", true],
  ["ws://[::1]:9/", true],
  ["blob:http://localhost/x", true],
  ["http://example.com/", false],
  ["ftp://localhost/", false],
  ["file:///etc/hosts", false],
  ["nonsense", false],
];

for (const [address, allowed] of requests) {
  test(`request ${address} allowed: ${allowed}`, () => {
    assert.equal(allowsRequest(address), allowed);
  });
}

const usage = [
  [{ sizes: undefined }, /--sizes takes/],
  [{ sizes: "400" }, /--sizes takes/],
  [{ sizes: "toString" }, /--sizes takes/],
  [{ screen: "../x" }, /--screen takes/],
  [{ screen: "con.a" }, /--screen takes/],
  [{ state: undefined }, /--state takes/],
  [{ phase: "during" }, /--phase takes/],
  [{ scheme: "sepia" }, /--scheme takes/],
  [{ topic: undefined, round: undefined }, /--topic with --round, or --out/],
  [{ out: `${REFERENCES}/x` }, /--topic with --round, or --out/],
  [{ round: undefined }, /--topic takes a plain name and --round/],
  [{ round: "0" }, /--round 1 to 999/],
  [{ topic: "a/b" }, /--topic takes a plain name/],
  [{ browser: "chrome" }, /--browser refused: not an absolute path/],
  [{ depth: "2" }, /Unknown option/],
];

for (const [flags, message] of usage) {
  test(`usage error for ${JSON.stringify(flags)}`, async () => {
    const result = await shoot({ flags });
    assert.equal(result.code, 2);
    assert.match(result.err, message);
    assert.match(result.err, /^Usage: mca\.mjs capture/m);
    assert.equal(result.calls.length, 0);
  });
}

const useOut = (out) => ({ topic: undefined, round: undefined, out });

test("--out under references is used", async () => {
  const result = await shoot({ flags: useOut(`${REFERENCES}/x/y`) });
  assert.equal(result.code, 0, result.err);
  assert.deepEqual(readdirSync(join(result.root, REFERENCES, "x", "y")), [
    "home-default-390-before.webp",
  ]);
});

const outside = [
  [REFERENCES, "outside-references"],
  [".agents/state/reports/x", "outside-references"],
  [`${REFERENCES}/../x`, "outside-references"],
  [`${REFERENCES}-x/y`, "outside-references"],
  [makeTempDir("mca-capture-out-"), "outside-references"],
  [`${REFERENCES}/a b`, "bad-name"],
];

for (const [out, rule] of outside) {
  test(`--out ${rule}: ${out.slice(0, 40)}`, async () => {
    const result = await shoot({ flags: useOut(out) });
    assert.equal(result.code, 1);
    assert.match(result.err, new RegExp(`:0 ${rule}$`, "m"));
    assert.equal(result.calls.length, 0);
  });
}

const links = [
  ["the references folder", REFERENCES, "folder"],
  ["a round folder", ROUND, "folder"],
  ["an image", `${ROUND}/home-default-390-before.webp`, "file"],
];

for (const [name, at, kind] of links) {
  test(`a link at ${name} is refused`, { skip: onWindows }, async () => {
    const away = makeTempDir("mca-capture-away-");
    writeAt(away, "keep", "keep");
    const result = await shoot({
      prepare: (root) => {
        mkdirSync(join(root, at, ".."), { recursive: true });
        symlinkSync(
          kind === "file" ? join(away, "keep") : away,
          join(root, at),
        );
      },
    });
    assert.equal(result.code, 1);
    assert.match(result.err, /symbolic link/);
    assert.deepEqual(readdirSync(away), ["keep"]);
    assert.equal(readFileSync(join(away, "keep"), "utf8"), "keep");
  });
}

test("a file where the folder should be is refused", async () => {
  const result = await shoot({ prepare: (root) => writeAt(root, ROUND, "x") });
  assert.equal(result.code, 1);
  assert.match(result.err, /:0 not-a-folder$/m);
});

test("a report page outside reports is refused", async () => {
  const result = await shoot({
    target: "notes.html",
    prepare: (root) => writeAt(root, "notes.html", "x"),
  });
  assert.equal(result.code, 1);
  assert.match(result.err, /notes\.html:0 outside-reports$/m);
  assert.equal(result.calls.length, 0);
});
