import { UsageError } from "../report/pdf.mjs";

const URL_LIKE = /^[a-z][a-z0-9+.-]+:/i;
const LOOPBACK_V4 = /^127(?:\.\d{1,3}){3}$/;
const INLINE_SCHEMES = new Set(["data:", "blob:", "about:"]);
const NETWORK_SCHEMES = new Set(["http:", "https:", "ws:", "wss:"]);

export const isUrl = (target) => URL_LIKE.test(target);

export const isLoopbackHost = (hostname) =>
  hostname === "localhost" ||
  hostname === "[::1]" ||
  LOOPBACK_V4.test(hostname);

export function allowsRequest(address) {
  if (!URL.canParse(address)) return false;
  const { protocol, hostname } = new URL(address);
  if (INLINE_SCHEMES.has(protocol)) return true;
  return NETWORK_SCHEMES.has(protocol) && isLoopbackHost(hostname);
}

export const allowsOrigin = (origin) => (address) => {
  if (!URL.canParse(address)) return false;
  const parsed = new URL(address);
  return INLINE_SCHEMES.has(parsed.protocol) || parsed.origin === origin;
};

export function loopbackUrl(target) {
  const refuse = (reason) => {
    throw new UsageError(`URL refused: ${reason}`);
  };
  if (!URL.canParse(target)) refuse("not a readable URL");
  const url = new URL(target);
  if (url.protocol !== "http:") refuse("only http:// loads");
  if (url.username !== "" || url.password !== "") {
    refuse("no user name or password");
  }
  if (!isLoopbackHost(url.hostname)) {
    refuse("only localhost, 127.0.0.0/8 and [::1] load");
  }
  return url;
}
