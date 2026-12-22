import { test } from "node:test";
import assert from "node:assert/strict";
import { PassThrough } from "node:stream";
import {
  BrowserError,
  createClient,
  MAX_MESSAGE_BYTES,
} from "../../payload/core/lib/report/cdp.mjs";

function wire(options = {}) {
  const writer = new PassThrough();
  const reader = new PassThrough();
  const sent = [];
  writer.on("data", (chunk) => sent.push(String(chunk)));
  const client = createClient({ writer, reader, ...options });
  return { client, reader, sent };
}

const frame = (message) => `${JSON.stringify(message)}\u0000`;

const kindIs = (kind, message) => (error) => {
  assert.ok(error instanceof BrowserError);
  assert.equal(error.kind, kind);
  if (message !== undefined) assert.match(error.message, message);
  return true;
};

test("messages are written with ids and a terminating zero byte", async () => {
  const { client, reader, sent } = wire();
  const reply = client.send("Page.enable", { a: 1 }, "s1");
  assert.equal(
    sent.join(""),
    frame({ id: 1, method: "Page.enable", params: { a: 1 }, sessionId: "s1" }),
  );
  reader.write(frame({ id: 1, result: { ok: true } }));
  assert.deepEqual(await reply, { ok: true });
});

test("replies match by id, split over chunks or packed in one", async () => {
  const { client, reader } = wire();
  const replies = [client.send("A.a"), client.send("B.b")];
  const second = frame({ id: 2, result: { n: "ñandú" } });
  const bytes = Buffer.from(second + frame({ id: 1, result: { n: 1 } }));
  reader.write(frame({ id: 77, result: {} }));
  for (const byte of bytes) reader.write(Buffer.from([byte]));
  assert.deepEqual(await Promise.all(replies), [{ n: 1 }, { n: "ñandú" }]);
  const third = client.send("C.c");
  const fourth = client.send("D.d");
  reader.write(frame({ id: 4, result: {} }) + frame({ id: 3 }));
  assert.deepEqual(await Promise.all([third, fourth]), [{}, {}]);
});

test("events reach subscribers with their session", async () => {
  const { client, reader } = wire();
  const seen = [];
  client.subscribe((message) => seen.push(message));
  const reply = client.send("A.a");
  const event = { method: "Page.loadEventFired", params: {}, sessionId: "s1" };
  reader.write(frame(event) + frame({ id: 1, result: {} }));
  await reply;
  assert.deepEqual(seen, [event]);
});

test("an error reply names the method", async () => {
  const { client, reader } = wire();
  const reply = client.send("Page.enable");
  reader.write(frame({ id: 1, error: { message: "nope" } }));
  await assert.rejects(
    reply,
    kindIs("refused", /^browser refused Page\.enable: nope$/),
  );
});

const fatal = [
  ["non-JSON", "not json\u0000", "protocol", /unreadable/],
  ["a bare number", "4\u0000", "protocol", /unreadable/],
  ["a huge message", "x".repeat(40), "protocol", /over 0 MiB/],
  ["a closed pipe", null, "closed", /closed the pipe/],
];

for (const [name, bytes, kind, message] of fatal) {
  test(`${name} rejects every pending call and later ones`, async () => {
    const { client, reader } = wire({ maxMessageBytes: 32 });
    const waiting = [client.send("A.a"), client.send("B.b"), client.delay(5e4)];
    if (bytes === null) reader.end();
    else reader.write(bytes);
    for (const call of [...waiting, client.send("C.c")]) {
      await assert.rejects(call, kindIs(kind, message));
    }
  });
}

test("the message cap is 64 MiB", () => {
  assert.equal(MAX_MESSAGE_BYTES, 64 * 1024 * 1024);
});
