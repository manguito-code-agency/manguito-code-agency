import { writeFileSync } from "node:fs";
import { join } from "node:path";
import { pathToFileURL } from "node:url";
import {
  OFFLINE_ARGUMENTS,
  SCRIPTS_OFF_ARGUMENT,
  TIMINGS,
  withBrowser,
} from "../report/browsers.mjs";
import { BrowserError, openPage } from "../report/cdp.mjs";
import { serveLocalPage } from "./local.mjs";
import { metrics } from "./sizes.mjs";
import { applyStates } from "./states.mjs";
import { allowsRequest } from "./target.mjs";

const FORMATS = [
  {
    format: "webp",
    quality: 80,
    extension: "webp",
    matches: (bytes) =>
      bytes.toString("latin1", 0, 4) === "RIFF" &&
      bytes.toString("latin1", 8, 12) === "WEBP",
  },
  {
    format: "jpeg",
    quality: 85,
    extension: "jpg",
    matches: (bytes) => bytes.readUInt16BE(0) === 0xffd8,
  },
];

export const CAPTURE_TIMINGS = {
  ...TIMINGS,
  runMs: 60_000,
  idleMs: 8000,
  settleMs: 2000,
  stateMs: 500,
};

const LOOPBACK_BYPASS = "localhost;127.0.0.0/8;[::1]";

const [, DEAD_PROXY] = OFFLINE_ARGUMENTS;
const HIDE_SCROLLBARS = "--hide-scrollbars";
const BLOCKED_NAVIGATION = /Page\.navigate: net::ERR_BLOCKED_BY_CLIENT/;

export function loopbackArguments(hostname, bypass = LOOPBACK_BYPASS) {
  const bare = hostname.replace(/^\[|\]$/g, "");
  const names = [...new Set(["localhost", "127.0.0.1", "::1", bare])];
  const excluded = names.map((name) => `EXCLUDE ${name}`).join(", ");
  return [
    `--host-resolver-rules=MAP * ~NOTFOUND, ${excluded}`,
    DEAD_PROXY,
    `--proxy-bypass-list=<-loopback>;${bypass}`,
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--disable-quic",
  ];
}

function browserFlags({ url, allowNetwork, bypass }) {
  if (url === null) {
    const offline = allowNetwork ? [] : OFFLINE_ARGUMENTS;
    return [...offline, SCRIPTS_OFF_ARGUMENT, HIDE_SCROLLBARS];
  }
  const closed = allowNetwork ? [] : loopbackArguments(url.hostname, bypass);
  return [...closed, HIDE_SCROLLBARS];
}

function pageOptions({ url, allowNetwork }) {
  const scripts = url !== null;
  if (scripts || allowNetwork) return { scripts, blockedUrls: [] };
  return { scripts };
}

function watch(client, { guarded, allows }) {
  const reply = (method, params, sessionId) => {
    client.send(method, params, sessionId).catch(() => {});
  };
  const events = {
    "Fetch.requestPaused": ({ requestId, request }, sessionId) => {
      if (!guarded || allows(request.url)) {
        reply("Fetch.continueRequest", { requestId }, sessionId);
        return;
      }
      const errorReason = "BlockedByClient";
      reply("Fetch.failRequest", { requestId, errorReason }, sessionId);
    },
    "Page.javascriptDialogOpening": (params, sessionId) =>
      reply("Page.handleJavaScriptDialog", { accept: false }, sessionId),
  };
  client.subscribe(({ method, params, sessionId }) => {
    if (Object.hasOwn(events, method)) events[method](params, sessionId);
  });
}

async function navigate(page, address, timings) {
  try {
    return await page.load(address, timings);
  } catch (error) {
    if (!BLOCKED_NAVIGATION.test(error.message)) throw error;
    throw new BrowserError(
      "blocked",
      "capture blocked: the page redirected outside loopback",
    );
  }
}

async function assertStayed(page, allows) {
  const { frameTree } = await page.send("Page.getFrameTree");
  const { url, unreachableUrl } = frameTree.frame;
  if (unreachableUrl === undefined && allows(url)) return;
  throw new BrowserError(
    "blocked",
    "capture blocked: the page left loopback or failed to load",
  );
}

async function screenshot(page) {
  for (const { format, quality, extension, matches } of FORMATS) {
    try {
      const { data = "" } = await page.send("Page.captureScreenshot", {
        format,
        quality,
        captureBeyondViewport: false,
      });
      const bytes = Buffer.from(data, "base64");
      if (bytes.length > 12 && matches(bytes)) return { bytes, extension };
    } catch (error) {
      if (error.kind !== "refused") throw error;
    }
  }
  throw new BrowserError("bad-image", "browser returned no WebP or JPEG image");
}

async function shoot(client, options) {
  const { target, address, size, scheme, states, timings } = options;
  const { url, headers, allows = allowsRequest } = target;
  const page = await openPage(client, pageOptions(target));
  if (url !== null) {
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  }
  if (headers !== undefined) {
    await page.send("Network.setExtraHTTPHeaders", { headers });
  }
  await page.send("Emulation.setDeviceMetricsOverride", metrics(size));
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: scheme }],
  });
  const idle = await navigate(page, address, timings);
  await applyStates(client, page, states, timings.stateMs);
  if (url !== null) await assertStayed(page, allows);
  const image = await screenshot(page);
  return { size, idle, blocked: page.blocked(), ...image };
}

async function shootSizes(
  target,
  { sizes, scheme, states = {}, timings = CAPTURE_TIMINGS, ...browser },
) {
  const flags = browserFlags(target);
  return withBrowser(
    { ...browser, timings, flags, prefix: "mca-capture-", label: "capture" },
    async ({ client, folder }) => {
      let address = target.url?.href;
      if (target.url === null) {
        const copy = join(folder, "page.html");
        writeFileSync(copy, target.source);
        address = `${pathToFileURL(copy).href}${target.hash ?? ""}`;
      } else {
        const { allows = allowsRequest, allowNetwork } = target;
        await client.send("Browser.setDownloadBehavior", { behavior: "deny" });
        watch(client, { guarded: !allowNetwork, allows });
      }
      const shots = [];
      for (const size of sizes) {
        const options = { target, address, size, scheme, states, timings };
        shots.push(await shoot(client, options));
      }
      return shots;
    },
  );
}

export async function captureSizes(target, options) {
  if (target.local === undefined) return shootSizes(target, options);
  const { close, url, missing, ...server } = await serveLocalPage(target.local);
  url.hash = target.hash;
  try {
    return await shootSizes({ ...server, url, allowNetwork: false }, options);
  } finally {
    close();
    if (missing.size > 0) {
      options.warn?.(
        `${missing.size} style file(s) not found or not served, so the page may be unstyled: ${[...missing].join(", ")}`,
      );
    }
  }
}
