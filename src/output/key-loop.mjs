import { emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { createTerminal } from "./terminal.mjs";
import { textWidth } from "./text-width.mjs";

const ESC = String.fromCharCode(27);
const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;
const ERASE_BELOW = `${ESC}[J`;
export const SIGNALS = ["SIGINT", "SIGTERM"];

export function rawModeAvailable({
  input = process.stdin,
  output = process.stdout,
  env = process.env,
} = {}) {
  return (
    env.MCA_PLAIN !== "1" &&
    input?.isTTY === true &&
    typeof input.setRawMode === "function" &&
    createTerminal({ stream: output, env }).tty
  );
}

export function keyLoop(
  { input, output, signals },
  { term, frame, onKey, cancelled, redraws = () => true },
) {
  if (input.readableEnded) return Promise.resolve(cancelled());
  let drawn = [];

  const erase = () => {
    if (!drawn.length) return;
    const columns = output.columns || 80;
    const up = drawn.reduce(
      (sum, width) => sum + Math.max(1, Math.ceil(width / columns)),
      0,
    );
    output.write(`\r${ESC}[${up}A${ERASE_BELOW}`);
    drawn = [];
  };

  const draw = () => {
    const lines = frame();
    erase();
    output.write(lines.map((line) => `${line}\n`).join(""));
    drawn = lines.map((line) => textWidth(term.printable(line)));
  };

  return new Promise((resolve, reject) => {
    const keys = new PassThrough();
    const wasRaw = input.isRaw === true;
    const wasFlowing = input.readableFlowing === true;
    let done = false;

    const forward = (chunk) => keys.write(chunk);
    const onResize = () => guard(() => redraws() && draw());
    const onEnd = () => finish(cancelled());
    const onError = (error) => fail(error);
    const onSignal = (signal) => {
      finish(cancelled());
      signals.kill(signals.pid, signal);
    };
    const signalHandlers = SIGNALS.map((signal) => [
      signal,
      () => onSignal(signal),
    ]);

    const restore = () => {
      if (done) return false;
      done = true;
      input.off("data", forward);
      input.off("end", onEnd);
      input.off("error", onError);
      output.off?.("resize", onResize);
      for (const [signal, handler] of signalHandlers) {
        signals.off(signal, handler);
      }
      signals.off("exit", restore);
      keys.removeAllListeners("keypress");
      try {
        input.setRawMode(wasRaw);
        if (!wasFlowing) input.pause();
      } finally {
        output.write(SHOW_CURSOR);
      }
      return true;
    };
    const settle = (deliver, value) => {
      try {
        if (restore()) deliver(value);
      } catch (error) {
        reject(error);
      }
    };
    const finish = (value) => settle(resolve, value);
    const fail = (error) => settle(reject, error);
    const guard = (action) => {
      try {
        action();
      } catch (error) {
        fail(error);
      }
    };
    const screen = { draw, erase, finish, fail, done: () => done };

    const onPress = (text, key = {}) =>
      guard(() => {
        if (done) return;
        if (key.ctrl && key.name === "c") return onSignal("SIGINT");
        onKey(key, screen);
      });

    guard(() => {
      for (const [signal, handler] of signalHandlers) {
        signals.on(signal, handler);
      }
      signals.on("exit", restore);
      emitKeypressEvents(keys);
      keys.on("keypress", onPress);
      input.setRawMode(true);
      input.on("data", forward);
      input.on("end", onEnd);
      input.on("error", onError);
      output.on?.("resize", onResize);
      input.resume();
      output.write(HIDE_CURSOR);
      draw();
    });
  });
}
