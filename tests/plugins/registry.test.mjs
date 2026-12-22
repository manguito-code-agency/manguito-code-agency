import { afterEach, beforeEach, describe, test } from "node:test";
import assert from "node:assert/strict";
import { readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import {
  CACHE_MS,
  createRegistry,
  parsePluginSpec,
  pickRevision,
} from "../../payload/core/lib/plugins/registry.mjs";
import { repoRoot } from "../helpers/mca-fixture.mjs";
import { ORG, manifestOf, manifestText } from "../helpers/plugin-fixture.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const fixture = (name) =>
  JSON.parse(
    readFileSync(
      join(repoRoot, "tests", "fixtures", "github-api", `${name}.json`),
      "utf8",
    ),
  );

const API = "https://api.github.com";
const PAGE_TWO = `${API}/organizations/1/repos?page=2`;
const SHA_OLD = "1".repeat(40);
const SHA_NEW = "2".repeat(40);
const tag = (name, sha) => ({ name, commit: { sha } });

const MANIFESTS = {
  "mca-plugin-notify": manifestText(
    manifestOf("notify", { version: "0.10.0", description: "Pings" }),
  ),
  "mca-plugin-broken": "{",
};

function fakeGithub({ link = PAGE_TWO } = {}) {
  const calls = [];
  const request = async (url, options) => {
    calls.push({ url, options });
    if (url === PAGE_TWO)
      return globalThis.Response.json(fixture("org-repos-page2"));
    const { pathname } = new URL(url);
    if (pathname === `/orgs/${ORG}/repos`) {
      return globalThis.Response.json(fixture("org-repos-page1"), {
        headers: { link: `<${link}>; rel="next"` },
      });
    }
    const repo = pathname.split("/")[3];
    if (pathname.endsWith("/tags")) {
      return globalThis.Response.json(
        repo === "mca-plugin-untagged"
          ? [tag("latest", SHA_OLD)]
          : [tag("v0.9.0", SHA_OLD), tag("v0.10.0", SHA_NEW)],
      );
    }
    return new globalThis.Response(MANIFESTS[repo]);
  };
  return { calls, request };
}

const answering = (status, headers) => async () =>
  new globalThis.Response("", { status, headers });

describe("plugin search", () => {
  let cacheDir;
  let clock;

  beforeEach(() => {
    cacheDir = makeTempDir("mca-plugin-cache-");
    clock = 1_000_000;
  });

  afterEach(() => rmSync(cacheDir, { recursive: true, force: true }));

  const registryOver = (request) =>
    createRegistry({
      fetch: request,
      org: ORG,
      topic: "mca-plugin",
      cacheDir,
      now: () => clock,
    });

  test("follows pages, filters and reads each manifest at the newest tag", async () => {
    const github = fakeGithub();
    const found = await registryOver(github.request).search();
    assert.deepEqual(
      found.candidates.map((item) => [item.name, item.tag, item.commit]),
      [["notify", "v0.10.0", SHA_NEW]],
    );
    assert.equal(found.candidates[0].description, "Pings[31m the owner");
    assert.equal(found.candidates[0].license, "MIT");
    assert.deepEqual(
      found.skipped.map((item) => item.repo),
      [`${ORG}/mca-plugin-untagged`, `${ORG}/mca-plugin-broken`],
    );
    for (const { url, options } of github.calls) {
      assert.ok(url.startsWith(`${API}/`), url);
      assert.equal(options.headers.authorization, undefined);
      assert.equal(options.redirect, "error");
      assert.ok(options.signal);
    }
    assert.ok(github.calls.some(({ url }) => url.endsWith(`?ref=${SHA_NEW}`)));
  });

  test("does not follow a next link to another host", async () => {
    const github = fakeGithub({ link: "https://example.com/steal" });
    await registryOver(github.request).search();
    assert.ok(github.calls.every(({ url }) => url.startsWith(`${API}/`)));
  });

  test("answers from the cache for ten minutes", async () => {
    const github = fakeGithub();
    const first = await registryOver(github.request).search();
    const after = github.calls.length;
    clock += CACHE_MS - 1;
    const second = await registryOver(github.request).search();
    assert.equal(github.calls.length, after);
    assert.deepEqual(second, first);
    clock += 1;
    await registryOver(github.request).search();
    assert.ok(github.calls.length > after);
  });

  test("checks cached entries again", async () => {
    const github = fakeGithub();
    await registryOver(github.request).search();
    const file = join(cacheDir, readdirSync(cacheDir)[0]);
    const cached = JSON.parse(readFileSync(file, "utf8"));
    cached.items.push({ ...cached.items[0], repo: "someone/else" });
    cached.items[0].source = "{}";
    writeFileSync(file, JSON.stringify(cached));
    const found = await registryOver(github.request).search();
    assert.deepEqual(found.candidates, []);
  });

  const failures = [
    [
      "no network",
      async () => {
        throw new TypeError("fetch failed", { cause: { code: "ENOTFOUND" } });
      },
      /Could not reach GitHub \(ENOTFOUND\).*try again/,
    ],
    [
      "a used-up limit",
      answering(403, {
        "x-ratelimit-remaining": "0",
        "x-ratelimit-reset": "3600",
      }),
      /limit for unsigned requests is used up until \d\d:\d\d\. Try again then/,
    ],
    [
      "a missing organization",
      answering(404),
      /No GitHub organization named manguito-code-agency\. Check plugins\.registry\.org/,
    ],
    ["another status", answering(500), /GitHub answered 500/],
    [
      "a page that is not JSON",
      async () => new globalThis.Response("<"),
      /not JSON/,
    ],
  ];
  for (const [name, request, message] of failures) {
    test(`says plainly: ${name}`, async () => {
      await assert.rejects(registryOver(request).search(), message);
      assert.deepEqual(readdirSync(cacheDir), []);
    });
  }

  test("refuses a manifest over the size cap", async () => {
    const github = fakeGithub();
    const big = async (url, options) =>
      url.includes("/contents/")
        ? new globalThis.Response("x".repeat(70_000))
        : github.request(url, options);
    const found = await registryOver(big).search();
    assert.ok(found.skipped.some((item) => /too large/.test(item.reason)));
  });

  const serving = (source) => {
    const github = fakeGithub();
    return async (url, options) =>
      url.includes("mca-plugin-broken/contents/")
        ? new globalThis.Response(source)
        : github.request(url, options);
  };
  const future = (extra) =>
    manifestText(
      manifestOf("broken", { version: "0.10.0", minKit: "9.0.0", ...extra }),
    );

  const newer = [
    ["a manifest it can read", {}],
    ["unknown keys", { later: true }],
  ];
  for (const [name, extra] of newer) {
    test(`lists a plugin for a newer kit apart: ${name}`, async () => {
      const source = future(extra);
      const registry = () =>
        createRegistry({
          fetch: serving(source),
          org: ORG,
          topic: "mca-plugin",
          cacheDir,
          now: () => clock,
          kitVersion: "0.2.4+abc",
        });
      const found = await registry().search();
      assert.deepEqual(found.needsKit, [
        {
          repo: `${ORG}/mca-plugin-broken`,
          description: found.needsKit[0].description,
          license: null,
          tag: "v0.10.0",
          commit: SHA_NEW,
          name: "broken",
          minKit: "9.0.0",
          source,
        },
      ]);
      assert.deepEqual(
        found.candidates.map((item) => item.name),
        ["notify"],
      );
      assert.ok(found.skipped.every((item) => !item.repo.endsWith("broken")));
      assert.deepEqual(await registry().search(), found);
    });
  }

  test("skips a broken manifest that claims no newer kit", async () => {
    const source = future({ later: true, minKit: "0.2.0" });
    const found = await createRegistry({
      fetch: serving(source),
      org: ORG,
      topic: "mca-plugin",
      kitVersion: "0.2.4",
    }).search();
    assert.deepEqual(found.needsKit, []);
    assert.ok(found.skipped.some((item) => /unknown key/.test(item.reason)));
  });

  const owners = [
    [`${ORG}/a`, true],
    ["Manguito-Code-Agency/a", true],
    ["other/a", false],
    [`${ORG}-x/a`, false],
  ];
  for (const [fullName, inOrg] of owners) {
    test(`in-org follows full_name: ${fullName}`, async () => {
      const request = async () =>
        globalThis.Response.json({ full_name: fullName });
      const found = await registryOver(request).repository(`${ORG}/a`);
      assert.deepEqual(found, { fullName, inOrg });
    });
  }

  test("refuses an organization name that is not one", () => {
    assert.throws(
      () => createRegistry({ org: "a/../b", topic: "mca-plugin" }),
      /plugins\.registry/,
    );
  });
});

const specs = [
  ["tracker", { kind: "name", target: "tracker", ref: null }],
  ["tracker@v1.0.0", { kind: "name", target: "tracker", ref: "v1.0.0" }],
  ["a/b@main", { kind: "repo", target: "a/b", ref: "main" }],
  ["./x", { kind: "local", path: "./x", ref: null }],
  ["../x@v1.0.0", { kind: "local", path: "../x", ref: "v1.0.0" }],
  ["/tmp/x@home", { kind: "local", path: "/tmp/x@home", ref: null }],
];
for (const [spec, expected] of specs) {
  test(`reads the spec ${spec}`, () => {
    assert.deepEqual(parsePluginSpec(spec), expected);
  });
}

const TAGS = [
  { tag: "v1.2.0", commit: SHA_OLD },
  { tag: "v1.10.0", commit: SHA_NEW },
];

test("picks the newest tag, a named tag or a full commit", () => {
  assert.equal(pickRevision(TAGS, null).ref, "v1.10.0");
  assert.equal(pickRevision(TAGS, "v1.2.0").commit, SHA_OLD);
  assert.deepEqual(pickRevision([], SHA_OLD), {
    ref: SHA_OLD,
    commit: SHA_OLD,
    tag: null,
  });
  assert.throws(() => pickRevision(TAGS, "main"), /pin a tag or a full commit/);
  assert.throws(() => pickRevision([], null), /No release tag/);
});
