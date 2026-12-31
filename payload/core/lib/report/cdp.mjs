export const MAX_MESSAGE_BYTES = 64 * 1024 * 1024;

export const BLOCKED_URLS = [
  "http://*",
  "https://*",
  "ws://*",
  "wss://*",
  "ftp://*",
];

export class BrowserError extends Error {
  constructor(kind, message) {
    super(message);
    this.name = "BrowserError";
    this.kind = kind;
  }
}

const closed = () => new BrowserError("closed", "browser closed the pipe");

const unreadable = () =>
  new BrowserError("protocol", "browser sent an unreadable reply");

function parseMessage(bytes) {
  try {
    const message = JSON.parse(bytes.toString("utf8"));
    if (typeof message === "object" && message !== null) return message;
    return null;
  } catch {
    return null;
  }
}

export function createClient({
  writer,
  reader,
  maxMessageBytes = MAX_MESSAGE_BYTES,
}) {
  const pending = new Map();
  const listeners = new Set();
  const waiting = new Set();
  let failure = null;
  let lastId = 0;
  let parts = [];
  let size = 0;

  function fail(error) {
    if (failure !== null) return;
    failure = error;
    for (const entry of waiting) {
      entry.cancel?.();
      entry.reject(error);
    }
    waiting.clear();
    pending.clear();
    parts = [];
  }

  function guarded(start) {
    return new Promise((resolve, reject) => {
      if (failure !== null) {
        reject(failure);
        return;
      }
      const entry = { reject };
      waiting.add(entry);
      entry.cancel = start((value) => {
        waiting.delete(entry);
        resolve(value);
      });
    });
  }

  function delay(ms) {
    return guarded((done) => {
      const timer = setTimeout(done, ms);
      return () => clearTimeout(timer);
    });
  }

  function receive(bytes) {
    const message = parseMessage(bytes);
    if (message === null) {
      fail(unreadable());
      return;
    }
    if (message.id === undefined) {
      for (const listener of listeners) listener(message);
      return;
    }
    const settle = pending.get(message.id);
    pending.delete(message.id);
    settle?.(message);
  }

  function collect(part) {
    size += part.length;
    if (size > maxMessageBytes) {
      const limit = Math.round(maxMessageBytes / (1024 * 1024));
      fail(
        new BrowserError(
          "protocol",
          `browser sent a message over ${limit} MiB`,
        ),
      );
      return;
    }
    parts.push(part);
  }

  reader.on("data", (chunk) => {
    let from = 0;
    while (failure === null) {
      const end = chunk.indexOf(0, from);
      collect(chunk.subarray(from, end === -1 ? chunk.length : end));
      if (end === -1 || failure !== null) return;
      const message = Buffer.concat(parts);
      parts = [];
      size = 0;
      from = end + 1;
      receive(message);
    }
  });
  for (const event of ["end", "close", "error"]) {
    reader.on(event, () => fail(closed()));
  }
  writer.on("error", () => fail(closed()));

  async function send(method, params = {}, sessionId = undefined) {
    lastId += 1;
    const id = lastId;
    const reply = await guarded((done) => {
      pending.set(id, done);
      writer.write(
        `${JSON.stringify({ id, method, params, sessionId })}\u0000`,
      );
    });
    if (reply.error === undefined) return reply.result ?? {};
    throw new BrowserError(
      "refused",
      `browser refused ${method}: ${reply.error.message}`,
    );
  }

  return {
    send,
    delay,
    guarded,
    fail,
    subscribe: (listener) => listeners.add(listener),
  };
}

function isBlocked({ blockedReason, errorText = "" }) {
  return blockedReason !== undefined || errorText.includes("BLOCKED");
}

export async function openPage(
  client,
  { scripts = false, blockedUrls = BLOCKED_URLS } = {},
) {
  const { targetId } = await client.send("Target.createTarget", {
    url: "about:blank",
  });
  const { sessionId } = await client.send("Target.attachToTarget", {
    targetId,
    flatten: true,
  });
  const send = (method, params) => client.send(method, params, sessionId);
  const inflight = new Set();
  let blocked = 0;
  let onLoad = () => {};
  let onTraffic = () => {};

  const events = {
    "Page.loadEventFired": () => onLoad(),
    "Network.requestWillBeSent": ({ requestId }) => inflight.add(requestId),
    "Network.loadingFinished": ({ requestId }) => inflight.delete(requestId),
    "Network.loadingFailed": (params) => {
      inflight.delete(params.requestId);
      if (isBlocked(params)) blocked += 1;
    },
  };
  client.subscribe((message) => {
    if (message.sessionId !== sessionId) return;
    if (!Object.hasOwn(events, message.method)) return;
    events[message.method](message.params ?? {});
    onTraffic();
  });

  await send("Page.enable");
  await send("Network.enable");
  if (!scripts) {
    await send("Emulation.setScriptExecutionDisabled", { value: true });
  }
  if (blockedUrls.length > 0) {
    await send("Network.setBlockedURLs", { urls: blockedUrls });
  }

  function idle({ quietMs, idleMs }) {
    return client.guarded((done) => {
      let quiet;
      const finish = (value) => {
        cancel();
        onTraffic = () => {};
        done(value);
      };
      const bound = setTimeout(() => finish(false), idleMs);
      const cancel = () => {
        clearTimeout(bound);
        clearTimeout(quiet);
      };
      onTraffic = () => {
        clearTimeout(quiet);
        if (inflight.size === 0)
          quiet = setTimeout(() => finish(true), quietMs);
      };
      onTraffic();
      return cancel;
    });
  }

  async function load(url, timings) {
    const loaded = client.guarded((done) => {
      onLoad = done;
    });
    loaded.catch(() => {});
    const { errorText, loaderId } = await send("Page.navigate", { url });
    if (errorText) {
      throw new BrowserError(
        "refused",
        `browser refused Page.navigate: ${errorText}`,
      );
    }
    if (loaderId !== undefined) await loaded;
    if (await idle(timings)) return true;
    await send("Page.stopLoading");
    await client.delay(timings.settleMs);
    return false;
  }

  return { send, load, blocked: () => blocked };
}
