import { lstatSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import {
  basename,
  dirname,
  isAbsolute,
  join,
  relative,
  resolve,
  sep,
} from "node:path";
import {
  EngineCurrentError,
  makeLink,
} from "../../payload/core/lib/engine-current.mjs";
import {
  assertPlain,
  isKitOwnedPath,
  resolveInWorkspace,
  SafePathError,
} from "../../payload/core/lib/safe-path.mjs";
import { canonicalPath } from "../../payload/core/lib/canonical-path.mjs";

export class InstallerError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "InstallerError";
    this.code = code;
  }
}

function linkOrRefuse(target, path) {
  try {
    makeLink(target, path, { hint: "Rerun with --copy" });
  } catch (error) {
    if (error instanceof EngineCurrentError) {
      throw new InstallerError(error.code, error.message);
    }
    throw error;
  }
}

export function requirePlain(root, rel, options) {
  try {
    assertPlain(root, rel, options);
  } catch (error) {
    if (!(error instanceof SafePathError)) throw error;
    throw new InstallerError(error.code, error.message);
  }
}

export function isInside(child, root) {
  const rel = relative(root, child);
  if (rel === "") return true;
  return rel !== ".." && !rel.startsWith(`..${sep}`) && !isAbsolute(rel);
}

function isMissing(error) {
  return error.code === "ENOENT" || error.code === "ENOTDIR";
}

export function realpathDeep(target) {
  const start = resolve(target);
  const tail = [];
  let current = start;
  for (;;) {
    try {
      return join(canonicalPath(current), ...tail.toReversed());
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    let isLink = false;
    try {
      isLink = lstatSync(current).isSymbolicLink();
    } catch (error) {
      if (!isMissing(error)) throw error;
    }
    if (isLink) {
      throw new InstallerError(
        "DANGLING_LINK",
        `Refusing to resolve through a dangling symlink: ${current}`,
      );
    }
    const parent = dirname(current);
    if (parent === current) return start;
    tail.push(basename(current));
    current = parent;
  }
}

export function assertEnginePermissions(
  dir,
  { uid = process.getuid?.() } = {},
) {
  let stat;
  try {
    stat = statSync(dir);
  } catch (error) {
    if (isMissing(error)) {
      throw new InstallerError(
        "ENGINE_MISSING",
        `Engine directory not found: ${dir}`,
      );
    }
    throw error;
  }
  if (!stat.isDirectory()) {
    throw new InstallerError(
      "ENGINE_NOT_DIRECTORY",
      `Engine path is not a directory: ${dir}`,
    );
  }
  if (uid !== undefined && stat.uid !== uid) {
    throw new InstallerError(
      "ENGINE_FOREIGN_OWNER",
      `Engine directory is not owned by the current user: ${dir}`,
    );
  }
  if (process.platform !== "win32" && (stat.mode & 0o022) !== 0) {
    throw new InstallerError(
      "ENGINE_WRITABLE",
      `Engine directory is group or world writable: ${dir}`,
    );
  }
}

export function createConfinement({ workspace, engine, childRepos }) {
  if (!Array.isArray(childRepos)) {
    throw new InstallerError(
      "CHILD_REPOS_REQUIRED",
      "childRepos must be provided as an array",
    );
  }
  const workspaceRoot = canonicalPath(workspace);
  const engineRoot = realpathDeep(engine);
  if (
    isInside(engineRoot, workspaceRoot) ||
    isInside(workspaceRoot, engineRoot)
  ) {
    throw new InstallerError(
      "ROOTS_OVERLAP",
      "The workspace and the engine directory must not contain each other",
    );
  }
  const repoRoots = [
    ...new Set(
      childRepos.flatMap((repo) => [
        resolve(workspaceRoot, repo),
        realpathDeep(resolve(workspaceRoot, repo)),
      ]),
    ),
  ];

  function resolveTarget(target, { leaf = "follow" } = {}) {
    if (typeof target !== "string" || target === "" || target.includes("\0")) {
      throw new InstallerError(
        "INVALID_PATH",
        "Path must be a non-empty string without NUL",
      );
    }
    if (target.split(/[\\/]/).includes("..")) {
      throw new InstallerError(
        "PATH_TRAVERSAL",
        `Path contains a '..' segment: ${target}`,
      );
    }
    const absolute = isAbsolute(target)
      ? target
      : resolve(workspaceRoot, target);
    if (isInside(absolute, engineRoot)) {
      throw new InstallerError(
        "ENGINE_PATH",
        `Path resolves into the shared engine: ${target}`,
      );
    }
    if (!isInside(absolute, workspaceRoot)) {
      throw new InstallerError(
        "OUTSIDE_ROOTS",
        `Path resolves outside the workspace and the engine: ${target}`,
      );
    }
    const rel = relative(workspaceRoot, absolute).split(sep).join("/");
    if (leaf === "follow" && isKitOwnedPath(rel)) {
      requirePlain(workspaceRoot, rel);
    }
    const real = walk(workspaceRoot, rel, leaf);
    if (repoRoots.some((repo) => isInside(real, repo))) {
      throw new InstallerError(
        "CHILD_REPO",
        `Path is inside a child repository: ${target}`,
      );
    }
    return real;
  }

  function walk(root, rel, leaf) {
    try {
      return resolveInWorkspace(root, rel, { leaf });
    } catch (error) {
      if (!(error instanceof SafePathError)) throw error;
      if (
        error.code === "OUTSIDE_ROOTS" &&
        isInside(error.target, engineRoot)
      ) {
        throw new InstallerError(
          "ENGINE_PATH",
          `Path resolves into the shared engine: ${rel}`,
        );
      }
      throw new InstallerError(error.code, error.message);
    }
  }

  function operations(check) {
    return {
      check,
      writeFile(target, data, options) {
        const real = check(target);
        mkdirSync(dirname(real), { recursive: true });
        try {
          writeFileSync(real, data, options);
        } catch (error) {
          if (error.code !== "EEXIST") throw error;
          throw new InstallerError(
            "PATH_TAKEN",
            `Something appeared at ${target} while installing; left alone`,
          );
        }
        return real;
      },
      mkdir(target) {
        const real = check(target);
        mkdirSync(real, { recursive: true });
        return real;
      },
      symlink(linkTarget, linkPath) {
        const real = check(linkPath, { leaf: "self" });
        mkdirSync(dirname(real), { recursive: true });
        linkOrRefuse(linkTarget, real);
        return real;
      },
      probeSymlink() {
        const probe = `.agents/.link-probe-${process.pid}`;
        const real = check(probe, { leaf: "self" });
        mkdirSync(dirname(real), { recursive: true });
        try {
          linkOrRefuse(".", real);
        } finally {
          rmSync(real, { force: true });
        }
      },
      remove(target) {
        const real = check(target, { leaf: "self" });
        rmSync(real, {
          recursive: true,
          force: true,
          maxRetries: 5,
          retryDelay: 100,
        });
        return real;
      },
    };
  }

  const check = (target, options) => resolveTarget(target, options);
  const workspaceOperations = operations(check);

  return {
    workspaceRoot,
    engineRoot,
    repoRoots,
    ...workspaceOperations,
    workspaceOnly: workspaceOperations,
  };
}
