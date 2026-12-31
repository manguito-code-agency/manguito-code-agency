import { setImmediate } from "node:timers";
import { EventEmitter } from "node:events";
import { PassThrough } from "node:stream";
import { ESC, makeStream } from "./fake-terminal.mjs";

export const DOWN = `${ESC}[B`;
export const ENTER = "\r";

const HIDE_CURSOR = `${ESC}[?25l`;
const CONTROLS = new RegExp(`${ESC}\\[(?:\\?25[lh]|\\d*[AGJK]|[0-9;]*m)`, "g");

const clean = (text) => text.replace(CONTROLS, "");

export function screenTerminal({
  keys = [ENTER],
  lists = [],
  replies = [],
  pick,
  reply,
  columns = 100,
  rows = 40,
  raw = true,
} = {}) {
  const input = new PassThrough();
  input.isTTY = true;
  input.isRaw = false;
  if (raw) {
    input.setRawMode = (value) => {
      input.isRaw = value;
    };
  }
  const output = Object.assign(new EventEmitter(), makeStream({ columns }));
  output.rows = rows;
  const screens = [];
  const questions = [];
  const log = [];
  let opening = false;
  const send = (text) => setImmediate(() => input.write(text));
  const answer = (question) =>
    reply?.(question) ?? replies[questions.length] ?? "";
  output.write = (text) => {
    if (opening) {
      opening = false;
      const screen = clean(text);
      const listed = lists[screens.length] ?? keys;
      if (pick) send((pick(screen) ?? listed).join(""));
      screens.push(screen);
      log.push("screen");
    }
    const shown = clean(text);
    if (shown.startsWith("Press any key")) send("xq");
    if (text === HIDE_CURSOR) {
      opening = true;
      if (!pick) send((lists[screens.length] ?? keys).join(""));
    } else if (shown.length > 2 && shown.endsWith(" ")) {
      const question = shown.trimEnd();
      send(`${answer(question)}\r`);
      questions.push(question);
      log.push(question);
    }
    return true;
  };
  const signals = Object.assign(new EventEmitter(), { pid: 7, kills: [] });
  signals.kill = (pid, signal) => signals.kills.push(signal);
  return {
    screens,
    questions,
    log,
    signals,
    input,
    extra: {
      confirm: undefined,
      interactive: true,
      prompt: { input, output },
      signals,
    },
  };
}
