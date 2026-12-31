import { appendFileSync, readFileSync } from "node:fs";
import { Socket } from "node:net";
import { fileURLToPath } from "node:url";

const [mode, log, ...args] = process.argv.slice(2);
const input = new Socket({ fd: 3, readable: true, writable: false });
const output = new Socket({ fd: 4, readable: false, writable: true });
const session = "session-1";
const record = (entry) => appendFileSync(log, `${JSON.stringify(entry)}\n`);
const write = (text) => output.write(`${text}\u0000`);
const send = (message) => write(JSON.stringify(message));
const event = (method, params = {}) =>
  send({ method, params, sessionId: session });

const pdfByMode = {
  "not-pdf": "<html>not a pdf</html>",
  "local-link": "%PDF-1.4\n<< /S /URI /URI (file:///x) >>\n%%EOF",
};
const pdf =
  pdfByMode[mode] ??
  "%PDF-1.4\n<< /Type /Pages >>\n<< /Type /Page >>\n<< /Type/Page >>\n%%EOF";
const chunks = [pdf.slice(0, 10), pdf.slice(10)];

const images = {
  webp: Buffer.from("RIFF\u0004\u0000\u0000\u0000WEBPVP8 sample"),
  jpeg: Buffer.from("\u00ff\u00d8\u00ff\u00e0 sample jpeg", "latin1"),
  png: Buffer.from("\u0089PNG\r\n\u001a\n sample png", "latin1"),
};
const imageByMode = {
  "no-webp": { jpeg: images.jpeg },
  "png-for-webp": { webp: images.png, jpeg: images.jpeg },
  "no-image": { webp: images.png, jpeg: images.png },
};
const paused = [
  "http://127.0.0.1:3000/app.js",
  "https://example.com/pixel",
  "http://169.254.169.254/",
  "data:text/plain,x",
];
let address = "about:blank";

function navigate(id, { url }) {
  address = url;
  if (url.startsWith("file:")) {
    record({ copy: readFileSync(fileURLToPath(url), "utf8") });
  }
  if (mode === "crash") {
    process.stderr.write("\u001b[31mboom\u001b[0m happened\nsecond\n", () =>
      process.exit(7),
    );
    return;
  }
  const errorText = {
    "load-error": "net::ERR_FAILED",
    "blocked-nav": "net::ERR_BLOCKED_BY_CLIENT",
  }[mode];
  if (errorText !== undefined) {
    send({ id, result: { errorText } });
    return;
  }
  if (mode === "traffic") {
    paused.forEach((target, index) =>
      event("Fetch.requestPaused", {
        requestId: `f${index}`,
        request: { url: target },
      }),
    );
    event("Page.javascriptDialogOpening", { type: "alert" });
  }
  send({ id, result: { frameId: "frame-1", loaderId: "loader-1" } });
  send({ id: 9999, result: {} });
  event("Network.requestWillBeSent", { requestId: "1" });
  if (mode !== "busy") event("Network.loadingFinished", { requestId: "1" });
  if (mode === "blocked") {
    event("Network.requestWillBeSent", { requestId: "2" });
    event("Network.loadingFailed", { requestId: "2", blockedReason: "csp" });
    event("Network.requestWillBeSent", { requestId: "3" });
    event("Network.loadingFailed", {
      requestId: "3",
      errorText: "net::ERR_BLOCKED_BY_CLIENT",
    });
  }
  if (mode !== "no-load") event("Page.loadEventFired");
}

const replies = {
  "Target.createTarget": () => ({ targetId: "target-1" }),
  "Target.attachToTarget": () => ({ sessionId: session }),
  "Page.printToPDF": () => ({ stream: "stream-1" }),
  "Page.captureScreenshot": ({ format }) => ({
    data: (imageByMode[mode] ?? images)[format]?.toString("base64"),
  }),
  "Page.getFrameTree": () => ({
    frameTree: {
      frame: {
        url: mode === "left" ? "http://example.com/" : address,
        ...(mode === "unreachable" && { unreachableUrl: address }),
      },
    },
  }),
  "DOM.getDocument": () => ({ root: { nodeId: 1 } }),
  "DOM.querySelector": ({ selector }) => ({
    nodeId: selector === "#missing" ? 0 : 2,
  }),
  "DOM.getContentQuads": () => ({ quads: [[10, 20, 30, 20, 30, 60, 10, 60]] }),
  "IO.read": () => {
    const data = Buffer.from(chunks.shift() ?? "").toString("base64");
    return { data, base64Encoded: true, eof: chunks.length === 0 };
  },
};

function answer({ id, method, params, sessionId }) {
  record({ method, params, sessionId });
  if (method === "Page.navigate") {
    navigate(id, params);
    return;
  }
  if (mode === "refuse" && method === "Page.enable") {
    send({ id, error: { code: -32000, message: "not today" } });
    return;
  }
  if (mode === "garbage") {
    write("this is not json");
    return;
  }
  if (mode === "flood") {
    output.write("x".repeat(4096));
    return;
  }
  if (method === "Browser.close" && mode === "ignore-close") return;
  if (mode === "unfocusable" && method === "DOM.focus") {
    send({ id, error: { code: -32000, message: "Element is not focusable" } });
    return;
  }
  if (method === "Page.captureScreenshot" && mode === "no-webp") {
    if (params.format === "webp") {
      send({ id, error: { code: -32000, message: "no webp" } });
      return;
    }
  }
  send({ id, result: replies[method]?.(params) ?? {} });
  if (method === "Browser.close") output.end(() => process.exit(0));
}

record({ pid: process.pid, args, env: Object.keys(process.env) });
let buffered = "";
input.setEncoding("utf8");
input.on("data", (chunk) => {
  const parts = (buffered + chunk).split("\u0000");
  buffered = parts.pop();
  for (const part of parts) answer(JSON.parse(part));
});
input.on("end", () => process.exit(0));
