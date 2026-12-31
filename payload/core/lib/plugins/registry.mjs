import { createHash } from "node:crypto";
import { lstatSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { HIDDEN } from "../printable.mjs";
import {
  MANIFEST_FILE,
  MANIFEST_LIMITS,
  manifestHead,
  parseManifest,
} from "./manifest.mjs";

const API_ORIGIN = "https://api.github.com";
export const CACHE_MS = 10 * 60 * 1000;

const TIMEOUT_MS = 10_000;
const LIST_BYTES = 4 * 1024 * 1024;
const CACHE_BYTES = 8 * 1024 * 1024;
const MAX_PAGES = 10;
const ORG = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}$/;
const TOPIC = /^[a-z0-9][a-z0-9-]{0,49}$/;
const FULL_NAME = /^[A-Za-z0-9][A-Za-z0-9-]{0,38}\/[A-Za-z0-9_.-]{1,100}$/;
const RELEASE_TAG = /^v(\d{1,6})\.(\d{1,6})\.(\d{1,6})$/;
const COMMIT = /^[0-9a-f]{40}$/;
const UNPRINTABLE = new RegExp(HIDDEN.source, "gu");

export class RegistryError extends Error {
  constructor(code, message) {
    super(message);
    this.name = "RegistryError";
    this.code = code;
  }
}

export function cleanText(value, max = 200) {
  if (typeof value !== "string") return "";
  return value.replace(/\s+/gu, " ").replace(UNPRINTABLE, "").slice(0, max);
}

export function compareVersions(a, b) {
  const left = a.split(".").map(Number);
  const right = b.split(".").map(Number);
  const at = left.findIndex((part, index) => part !== right[index]);
  return at === -1 ? 0 : Math.sign(left[at] - right[at]);
}

export function needsNewerKit(minKit, kitVersion) {
  return compareVersions(minKit, kitVersion.split("+")[0]) > 0;
}

export function newestRelease(tags) {
  const releases = tags.filter(
    (item) => RELEASE_TAG.test(item?.tag) && COMMIT.test(item.commit),
  );
  releases.sort((a, b) => compareVersions(b.tag.slice(1), a.tag.slice(1)));
  return releases[0] ?? null;
}

export function onRelease(tags, commit) {
  return tags.some(
    (item) => RELEASE_TAG.test(item.tag) && item.commit === commit,
  );
}

export function ownedBy(fullName, org) {
  return (
    typeof fullName === "string" &&
    FULL_NAME.test(fullName) &&
    fullName.split("/")[0].toLowerCase() === org.toLowerCase()
  );
}

export function parsePluginSpec(spec) {
  const at = spec.lastIndexOf("@");
  const head = at > 0 ? spec.slice(0, at) : spec;
  const ref = at > 0 ? spec.slice(at + 1) : null;
  const local = /^(\.{1,2}($|[\\/])|[\\/]|[A-Za-z]:[\\/])/.test(spec);
  if (local) {
    const pinned = ref !== null && (RELEASE_TAG.test(ref) || COMMIT.test(ref));
    return pinned
      ? { kind: "local", path: head, ref }
      : { kind: "local", path: spec, ref: null };
  }
  return { kind: head.includes("/") ? "repo" : "name", target: head, ref };
}

export function pickRevision(tags, ref) {
  if (ref === null) {
    const newest = newestRelease(tags);
    if (newest === null) {
      throw new RegistryError(
        "PLUGIN_NO_RELEASE",
        "No release tag (vX.Y.Z) there; pin a full commit instead",
      );
    }
    return { ref: newest.tag, commit: newest.commit, tag: newest.tag };
  }
  if (COMMIT.test(ref)) return { ref, commit: ref, tag: null };
  const found = tags.find((item) => item.tag === ref);
  if (found === undefined) {
    throw new RegistryError(
      "PLUGIN_REF",
      `${cleanText(ref, 60)} is not a release tag there; pin a tag or a full commit`,
    );
  }
  return { ref, commit: found.commit, tag: ref };
}

async function readCapped(response, max) {
  const chunks = [];
  let total = 0;
  for await (const chunk of response.body ?? []) {
    total += chunk.length;
    if (total > max) {
      throw new RegistryError("REGISTRY_TOO_LARGE", "is too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks).toString("utf8");
}

function clock(date) {
  const two = (value) => String(value).padStart(2, "0");
  return `${two(date.getHours())}:${two(date.getMinutes())}`;
}

function statusError(response) {
  const { status, headers } = response;
  const limited =
    (status === 403 || status === 429) &&
    headers.get("x-ratelimit-remaining") === "0";
  if (limited) {
    const reset = Number(headers.get("x-ratelimit-reset")) * 1000;
    const at = reset > 0 ? clock(new Date(reset)) : null;
    const error = new RegistryError(
      "REGISTRY_RATE_LIMIT",
      `GitHub's limit for unsigned requests is used up${at ? ` until ${at}` : ""}. Try again ${at ? "then" : "later"}`,
    );
    return Object.assign(error, { until: at });
  }
  return new RegistryError(
    status === 404 ? "REGISTRY_NOT_FOUND" : "REGISTRY_STATUS",
    `GitHub answered ${status}. Try again later`,
  );
}

function networkError(error) {
  const reason = cleanText(
    error.name === "TimeoutError"
      ? "timed out"
      : (error.cause?.code ?? error.message),
    80,
  );
  return new RegistryError(
    "REGISTRY_OFFLINE",
    `Could not reach GitHub (${reason}). Check your connection and try again`,
  );
}

function nextPage(link) {
  const found = /<([^>]+)>;\s*rel="next"/.exec(link ?? "")?.[1];
  return found?.startsWith(`${API_ORIGIN}/`) ? found : null;
}

function licenseOf(repo) {
  const id = cleanText(repo.license?.spdx_id, 64);
  return id === "" || id === "NOASSERTION" ? null : id;
}

function newerKit(listed, head, source) {
  return { newer: { ...listed, ...head, source } };
}

function entryFrom(listed, source, kitVersion) {
  const tooNew = (minKit) =>
    kitVersion !== null && needsNewerKit(minKit, kitVersion);
  const parsed = parseManifest(source);
  if (!parsed.ok) {
    const head = manifestHead(source);
    return head !== null && tooNew(head.minKit)
      ? newerKit(listed, head, source)
      : { skipped: parsed.reason };
  }
  const { manifest } = parsed;
  if (`v${manifest.version}` !== listed.tag) {
    return { skipped: `manifest version differs from the tag ${listed.tag}` };
  }
  const { name, version, minKit } = manifest;
  if (tooNew(minKit)) return newerKit(listed, { name, minKit }, source);
  return {
    candidate: { ...listed, name, version, minKit, manifest, source },
  };
}

function emptyResult() {
  return { candidates: [], needsKit: [], skipped: [] };
}

function collect(result, repo, { candidate, newer, skipped }) {
  if (candidate !== undefined) result.candidates.push(candidate);
  else if (newer !== undefined) result.needsKit.push(newer);
  else result.skipped.push({ repo, reason: cleanText(skipped) });
}

function isListed(item, org) {
  return (
    ownedBy(item?.repo, org) &&
    RELEASE_TAG.test(item.tag) &&
    COMMIT.test(item.commit) &&
    typeof item.source === "string"
  );
}

function listedFields(item) {
  return {
    repo: item.repo,
    description: cleanText(item.description),
    license: item.license === null ? null : cleanText(item.license, 64),
    tag: item.tag,
    commit: item.commit,
  };
}

function cacheFile(dir, org, topic) {
  const key = createHash("sha256").update(`${org}\0${topic}`).digest("hex");
  return join(dir, `plugin-search-${key.slice(0, 16)}.json`);
}

function readCache(file, org, now, kitVersion) {
  try {
    const stat = lstatSync(file);
    if (!stat.isFile() || stat.size > CACHE_BYTES) return null;
    const { at, items, skipped } = JSON.parse(readFileSync(file, "utf8"));
    if (!(at <= now && now - at < CACHE_MS)) return null;
    const result = emptyResult();
    result.skipped = skipped.map((item) => ({
      repo: cleanText(item.repo),
      reason: cleanText(item.reason),
    }));
    for (const item of items.filter((each) => isListed(each, org))) {
      const listed = listedFields(item);
      collect(result, listed.repo, entryFrom(listed, item.source, kitVersion));
    }
    return result;
  } catch {
    return null;
  }
}

function writeCache(file, result, now) {
  const items = [...result.candidates, ...result.needsKit].map((entry) => ({
    ...listedFields(entry),
    source: entry.source,
  }));
  const temp = `${file}.${process.pid}.${now}.tmp`;
  try {
    writeFileSync(
      temp,
      JSON.stringify({ at: now, items, skipped: result.skipped }),
      { flag: "wx", mode: 0o600 },
    );
    renameSync(temp, file);
  } catch {
    return false;
  }
  return true;
}

export function createRegistry({
  fetch: request = globalThis.fetch,
  org,
  topic,
  cacheDir = null,
  now = Date.now,
  kitVersion = null,
  signal = null,
}) {
  if (!ORG.test(org) || !TOPIC.test(topic)) {
    throw new RegistryError(
      "REGISTRY_CONFIG",
      "plugins.registry in .agents/kit.json needs a GitHub organization name and a topic",
    );
  }

  async function get(url, { accept = "application/vnd.github+json", max }) {
    let response;
    try {
      response = await request(url, {
        headers: { accept, "user-agent": "mca" },
        redirect: "error",
        signal: globalThis.AbortSignal.any(
          [globalThis.AbortSignal.timeout(TIMEOUT_MS), signal].filter(Boolean),
        ),
      });
      if (!response.ok) throw statusError(response);
      return {
        text: await readCapped(response, max),
        next: nextPage(response.headers.get("link")),
      };
    } catch (error) {
      if (error instanceof RegistryError) throw error;
      throw networkError(error);
    }
  }

  async function json(url) {
    const { text, next } = await get(url, { max: LIST_BYTES });
    try {
      return { data: JSON.parse(text), next };
    } catch {
      throw new RegistryError(
        "REGISTRY_INVALID",
        "GitHub sent an answer that is not JSON",
      );
    }
  }

  async function pages(first) {
    const found = [];
    let url = first;
    for (let page = 0; url !== null && page < MAX_PAGES; page += 1) {
      const { data, next } = await json(url);
      if (!Array.isArray(data)) {
        throw new RegistryError(
          "REGISTRY_INVALID",
          "GitHub sent an unexpected answer",
        );
      }
      found.push(...data);
      url = next;
    }
    return found;
  }

  async function organizationRepos() {
    try {
      return await pages(
        `${API_ORIGIN}/orgs/${org}/repos?type=public&per_page=100`,
      );
    } catch (error) {
      if (error.code !== "REGISTRY_NOT_FOUND") throw error;
      throw new RegistryError(
        "REGISTRY_NO_ORG",
        `No GitHub organization named ${org}. Check plugins.registry.org in .agents/kit.json`,
      );
    }
  }

  async function manifestAt(repo, commit) {
    const { text } = await get(
      `${API_ORIGIN}/repos/${repo}/contents/${MANIFEST_FILE}?ref=${commit}`,
      {
        accept: "application/vnd.github.raw+json",
        max: MANIFEST_LIMITS.bytes,
      },
    );
    return text;
  }

  async function inspect(repo) {
    const fullName = repo.full_name;
    const tags = await pages(
      `${API_ORIGIN}/repos/${fullName}/tags?per_page=100`,
    );
    const newest = newestRelease(
      tags.map((item) => ({ tag: item?.name, commit: item?.commit?.sha })),
    );
    if (newest === null) return { skipped: "no release tag (vX.Y.Z) yet" };
    let source;
    try {
      source = await manifestAt(fullName, newest.commit);
    } catch (error) {
      if (error.code === "REGISTRY_NOT_FOUND") {
        return { skipped: `no ${MANIFEST_FILE} at ${newest.tag}` };
      }
      if (error.code === "REGISTRY_TOO_LARGE") {
        return { skipped: `${MANIFEST_FILE} is too large` };
      }
      throw error;
    }
    const listed = listedFields({
      repo: fullName,
      description: repo.description,
      license: licenseOf(repo),
      tag: newest.tag,
      commit: newest.commit,
    });
    return entryFrom(listed, source, kitVersion);
  }

  return {
    org,
    async repository(fullName) {
      const { data } = await json(`${API_ORIGIN}/repos/${fullName}`);
      const found = data?.full_name;
      if (typeof found !== "string" || !FULL_NAME.test(found)) {
        throw new RegistryError(
          "REGISTRY_INVALID",
          "GitHub sent an unexpected answer",
        );
      }
      return { fullName: found, inOrg: ownedBy(found, org) };
    },
    async search() {
      const file = cacheDir === null ? null : cacheFile(cacheDir, org, topic);
      const cached =
        file === null ? null : readCache(file, org, now(), kitVersion);
      if (cached !== null) return cached;
      const repos = (await organizationRepos()).filter(
        (repo) =>
          Array.isArray(repo?.topics) &&
          repo.topics.includes(topic) &&
          repo.archived !== true &&
          ownedBy(repo.full_name, org),
      );
      const result = emptyResult();
      for (const repo of repos) {
        collect(result, repo.full_name, await inspect(repo));
      }
      if (file !== null) writeCache(file, result, now());
      return result;
    },
  };
}
