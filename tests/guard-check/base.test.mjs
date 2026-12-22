import { after, describe, test } from "node:test";
import assert from "node:assert/strict";
import {
  mkdirSync,
  rmSync,
  symlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import {
  GuardCheckError,
  latestReleaseTag,
  resolveBase,
  tagAvailable,
} from "../../payload/core/lib/guard-check/base.mjs";
import { ENGINE_KIT } from "../../payload/core/lib/workspace-trust.mjs";
import { makeTempDir } from "../helpers/temp-dir.mjs";

const engines = [];

function plantEngine(ids, current) {
  const engine = makeTempDir("mca-guard-engine-");
  engines.push(engine);
  writeFileSync(
    join(engine, "engine.json"),
    JSON.stringify({ kit: ENGINE_KIT }),
  );
  ids.forEach((id, index) => {
    const core = join(engine, "versions", id, "payload", "core");
    mkdirSync(core, { recursive: true });
    const at = new Date(Date.now() - (ids.length - index) * 60_000);
    utimesSync(join(engine, "versions", id), at, at);
  });
  symlinkSync(join("versions", current), join(engine, "current"));
  return engine;
}

function coreOf(engine, id) {
  return join(engine, "versions", id, "payload", "core");
}

after(() => {
  for (const engine of engines) {
    rmSync(engine, { recursive: true, force: true });
  }
});

describe("engine copies", () => {
  test("default to the version before the current one", () => {
    const engine = plantEngine(["0.1.0", "0.2.0", "0.3.0"], "0.3.0");
    const base = resolveBase({ core: coreOf(engine, "0.3.0") });
    assert.equal(base.root, join(engine, "versions", "0.2.0"));
    assert.match(
      base.label,
      /^0\.2\.0 \(the copy mca upgrade --rollback keeps\)$/,
    );
  });

  test("take a named version, with or without a v", () => {
    const engine = plantEngine(["0.1.0", "0.2.0", "0.3.0"], "0.3.0");
    for (const spec of ["0.1.0", "v0.1.0"]) {
      const base = resolveBase({ spec, core: coreOf(engine, "0.3.0") });
      assert.equal(base.root, join(engine, "versions", "0.1.0"));
    }
  });

  test("say how to get a copy when none is older", () => {
    const engine = plantEngine(["0.3.0"], "0.3.0");
    assert.throws(
      () => resolveBase({ core: coreOf(engine, "0.3.0") }),
      (error) =>
        error instanceof GuardCheckError &&
        /no older engine version is on disk/.test(error.message) &&
        /mca upgrade/.test(error.message),
    );
  });

  test("refuse a version that is not on disk and list what is", () => {
    const engine = plantEngine(["0.2.0", "0.3.0"], "0.3.0");
    assert.throws(
      () => resolveBase({ spec: "9.9.9", core: coreOf(engine, "0.3.0") }),
      /9\.9\.9 is not on disk \(installed: 0\.2\.0, 0\.3\.0\)/,
    );
  });
});

describe("repository tags", () => {
  test("the latest release tag is a plain vX.Y.Z tag", () => {
    const tag = latestReleaseTag();
    assert.ok(tag === null || /^v\d+\.\d+\.\d+$/.test(tag));
  });

  test("an unknown tag is refused", () => {
    assert.equal(tagAvailable("v99.99.99"), false);
    assert.throws(
      () => resolveBase({ spec: "v99.99.99" }),
      /base tag v99\.99\.99 is not available/,
    );
  });
});
