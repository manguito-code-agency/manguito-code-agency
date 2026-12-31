import { randomBytes } from "node:crypto";
import { lstatSync, readFileSync, realpathSync } from "node:fs";
import { createServer } from "node:http";
import { extname, join, relative, sep } from "node:path";
import { ReportPathError } from "../report/paths.mjs";
import { KIT_OWNED_FILES, plainProblem } from "../safe-path.mjs";
import { allowsOrigin } from "./target.mjs";

const HOST = "127.0.0.1";
const TOKEN_HEADER = "x-mca-capture";
const PAGES = new Set([".html", ".htm", ".svg"]);
const TYPES = {
  ".html": "text/html; charset=utf-8",
  ".htm": "text/html; charset=utf-8",
  ".svg": "image/svg+xml",
  ".css": "text/css; charset=utf-8",
  ".js": "text/javascript; charset=utf-8",
  ".mjs": "text/javascript; charset=utf-8",
  ".json": "application/json",
  ".png": "image/png",
  ".jpg": "image/jpeg",
  ".jpeg": "image/jpeg",
  ".gif": "image/gif",
  ".webp": "image/webp",
  ".avif": "image/avif",
  ".ico": "image/x-icon",
  ".woff": "font/woff",
  ".woff2": "font/woff2",
  ".ttf": "font/ttf",
  ".otf": "font/otf",
  ".mp4": "video/mp4",
  ".webm": "video/webm",
};
const POLICY = [
  "default-src 'self' 'unsafe-inline' data: blob:",
  "form-action 'none'",
  "object-src 'none'",
  "webrtc 'block'",
  "sandbox allow-scripts allow-same-origin",
].join("; ");

const KIT_FILES = KIT_OWNED_FILES.map((rel) => `/${rel.toLowerCase()}`);
const KIT_FOLDER = /\/\.agents\/(?!state\/)/;

const isKitOwned = (rel) => {
  const path = `/${rel.toLowerCase()}`;
  return KIT_FOLDER.test(path) || KIT_FILES.some((own) => path.endsWith(own));
};

const typeOf = (rel) => {
  const extension = extname(rel).toLowerCase();
  return Object.hasOwn(TYPES, extension) ? TYPES[extension] : null;
};

export function onDisk({ root, rel }) {
  const real = realpathSync.native(join(root, ...rel.split("/")));
  return relative(realpathSync.native(root), real).split(sep).join("/");
}

export function localPage({ root, rel }) {
  if (!PAGES.has(extname(rel).toLowerCase())) {
    throw new ReportPathError("not-a-page", rel);
  }
  const linked = plainProblem(root, rel, { kind: "folder" });
  if (linked !== null) throw new ReportPathError("symlink", rel);
  const stat = lstatSync(join(root, ...rel.split("/")), {
    throwIfNoEntry: false,
  });
  if (stat === undefined) throw new ReportPathError("missing", rel);
  if (!stat.isFile()) throw new ReportPathError("not-a-file", rel);
  return { root, rel };
}

function requestedParts(address) {
  try {
    const { pathname } = new URL(address, `http://${HOST}`);
    return pathname.slice(1).split("/").map(decodeURIComponent);
  } catch {
    return null;
  }
}

function servable(parts, ownFolder) {
  return parts.every((part, index) => {
    if (part === "" || part === "." || part === "..") return false;
    if (/[/\\:\0]/.test(part)) return false;
    if (!part.startsWith(".")) return true;
    return parts.slice(0, index + 1).every((own, at) => own === ownFolder[at]);
  });
}

export function readServed({ root, rel }, address) {
  const parts = requestedParts(address);
  const ownFolder = rel.split("/").slice(0, -1);
  if (parts === null || !servable(parts, ownFolder)) return null;
  const wanted = parts.join("/");
  const type = typeOf(wanted);
  if (type === null || isKitOwned(wanted)) return null;
  if (plainProblem(root, wanted) !== null) return null;
  try {
    const file = join(root, ...parts);
    if (isKitOwned(onDisk({ root, rel: wanted }))) return null;
    return { type, body: readFileSync(file) };
  } catch {
    return null;
  }
}

function styleName(address) {
  const name = requestedParts(address)?.join("/");
  return name?.toLowerCase().endsWith(".css") ? name : null;
}

function answer(page, token, missing) {
  return (request, response) => {
    const own = request.headers[TOKEN_HEADER] === token;
    const found = own ? readServed(page, request.url) : null;
    if (found === null) {
      const style = own ? styleName(request.url) : null;
      if (style !== null) missing.add(style);
      response.writeHead(404);
      response.end();
      return;
    }
    response.writeHead(200, {
      "content-type": found.type,
      "content-security-policy": POLICY,
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
    response.end(found.body);
  };
}

export async function serveLocalPage(page) {
  const token = randomBytes(24).toString("hex");
  const missing = new Set();
  const server = createServer(answer(page, token, missing));
  await new Promise((done, failed) => {
    server.once("error", failed);
    server.listen(0, HOST, done);
  });
  const { port } = server.address();
  const path = page.rel.split("/").map(encodeURIComponent).join("/");
  const url = new URL(`http://${HOST}:${port}/${path}`);
  return {
    url,
    bypass: `${HOST}:${port}`,
    headers: { [TOKEN_HEADER]: token },
    allows: allowsOrigin(url.origin),
    missing,
    close: () => {
      server.closeAllConnections();
      server.close();
    },
  };
}
