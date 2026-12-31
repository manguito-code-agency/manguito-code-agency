import { setTimeout, clearTimeout } from "node:timers";
import { ReadStream } from "node:tty";
import { SIGNALS } from "./key-loop.mjs";

const CTRL_C = String.fromCharCode(3);
const SETTLE_MS = 100;

function drop(input, stop) {
  const wasRaw = input.isRaw === true;
  const wasFlowing = input.readableFlowing === true;
  return new Promise((resolve, reject) => {
    let timer = null;
    const restore = () => {
      clearTimeout(timer);
      input.off("data", onData);
      input.off("end", done);
      input.off("error", fail);
      input.setRawMode(wasRaw);
      if (!wasFlowing) input.pause();
    };
    const done = () => {
      restore();
      resolve();
    };
    const fail = (error) => {
      restore();
      reject(error);
    };
    function onData(chunk) {
      if (!String(chunk).includes(CTRL_C)) return;
      restore();
      stop("SIGINT");
      reject(new Error("Stopped"));
    }
    input.setRawMode(true);
    input.on("data", onData);
    input.on("end", done);
    input.on("error", fail);
    input.resume();
    timer = setTimeout(done, SETTLE_MS);
  });
}

function restoringOnSignal(input, signals, work) {
  const wasRaw = input.isRaw === true;
  const handlers = SIGNALS.map((signal) => [signal, () => stop(signal)]);
  const release = () => {
    for (const [signal, handler] of handlers) signals.off(signal, handler);
  };
  const stop = (signal) => {
    release();
    input.setRawMode(wasRaw);
    signals.kill(signals.pid, signal);
  };
  for (const [signal, handler] of handlers) signals.on(signal, handler);
  return work(stop, release).finally(release);
}

export function afterTypedAhead(input, signals, open) {
  const held = input instanceof ReadStream && !input.readableEnded;
  if (!held) return open(() => {});
  return restoringOnSignal(input, signals ?? process, (stop, release) =>
    drop(input, stop).then(() => open(release)),
  );
}
