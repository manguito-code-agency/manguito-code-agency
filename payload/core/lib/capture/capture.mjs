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
import { metrics } from "./sizes.mjs";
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

const [, DEAD_PROXY] = OFFLINE_ARGUMENTS;
const HIDE_SCROLLBARS = "--hide-scrollbars";
const BLOCKED_NAVIGATION = /Page\.navigate: net::ERR_BLOCKED_BY_CLIENT/;

export function loopbackArguments(hostname) {
  const bare = hostname.replace(/^\[|\]$/g, "");
  const names = [...new Set(["localhost", "127.0.0.1", "::1", bare])];
  const excluded = names.map((name) => `EXCLUDE ${name}`).join(", ");
  return [
    `--host-resolver-rules=MAP * ~NOTFOUND, ${excluded}`,
    DEAD_PROXY,
    "--proxy-bypass-list=<-loopback>;localhost;127.0.0.0/8;[::1]",
    "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--webrtc-ip-handling-policy=disable_non_proxied_udp",
    "--disable-quic",
  ];
}

function browserFlags({ url, allowNetwork }) {
  if (url === null) {
    const offline = allowNetwork ? [] : OFFLINE_ARGUMENTS;
    return [...offline, SCRIPTS_OFF_ARGUMENT, HIDE_SCROLLBARS];
  }
  const closed = allowNetwork ? [] : loopbackArguments(url.hostname);
  return [...closed, HIDE_SCROLLBARS];
}

function pageOptions({ url, allowNetwork }) {
  const scripts = url !== null;
  if (scripts || allowNetwork) return { scripts, blockedUrls: [] };
  return { scripts };
}

function watch(client, { guarded }) {
  const reply = (method, params, sessionId) => {
    client.send(method, params, sessionId).catch(() => {});
  };
  const events = {
    "Fetch.requestPaused": ({ requestId, request }, sessionId) => {
      if (!guarded || allowsRequest(request.url)) {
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

async function assertStayed(page) {
  const { frameTree } = await page.send("Page.getFrameTree");
  const { url, unreachableUrl } = frameTree.frame;
  if (unreachableUrl === undefined && allowsRequest(url)) return;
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

async function shoot(client, { target, address, size, scheme, timings }) {
  const { url } = target;
  const page = await openPage(client, pageOptions(target));
  if (url !== null) {
    await page.send("Fetch.enable", { patterns: [{ urlPattern: "*" }] });
  }
  await page.send("Emulation.setDeviceMetricsOverride", metrics(size));
  await page.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: scheme }],
  });
  const idle = await navigate(page, address, timings);
  if (url !== null) await assertStayed(page);
  const image = await screenshot(page);
  return { size, idle, blocked: page.blocked(), ...image };
}

export async function captureSizes(
  target,
  { sizes, scheme, timings = TIMINGS, ...browser },
) {
  const flags = browserFlags(target);
  return withBrowser(
    { ...browser, timings, flags, prefix: "mca-capture-", label: "capture" },
    async ({ client, folder }) => {
      let address = target.url?.href;
      if (target.url === null) {
        const copy = join(folder, "page.html");
        writeFileSync(copy, target.source);
        address = pathToFileURL(copy).href;
      } else {
        await client.send("Browser.setDownloadBehavior", { behavior: "deny" });
        watch(client, { guarded: !target.allowNetwork });
      }
      const shots = [];
      for (const size of sizes) {
        const options = { target, address, size, scheme, timings };
        shots.push(await shoot(client, options));
      }
      return shots;
    },
  );
}
