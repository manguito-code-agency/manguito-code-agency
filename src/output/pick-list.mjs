import { createInterface, emitKeypressEvents } from "node:readline";
import { PassThrough } from "node:stream";
import { createTerminal } from "./terminal.mjs";

const ESC = String.fromCharCode(27);
const HIDE_CURSOR = `${ESC}[?25l`;
const SHOW_CURSOR = `${ESC}[?25h`;
const ERASE_BELOW = `${ESC}[J`;
const SIGNALS = ["SIGINT", "SIGTERM"];
const INDENT = "      ";
const PROMPT =
  "Numbers to toggle (e.g. 1 3), a = all, n = none, enter = done (q = cancel): ";

const ZERO_WIDTH = /[\p{Mn}\p{Me}\p{Cf}]/u;
const WIDE =
  /[\u1100-\u115f\u2e80-\u303e\u3041-\u33ff\u3400-\u4dbf\u4e00-\u9fff\ua000-\ua4cf\uac00-\ud7a3\uf900-\ufaff\ufe30-\ufe4f\uff00-\uff60\uffe0-\uffe6\u{20000}-\u{3fffd}\p{Extended_Pictographic}\p{Regional_Indicator}]/u;

export function rawModeAvailable({
  input = process.stdin,
  output = process.stdout,
  env = process.env,
} = {}) {
  return (
    input?.isTTY === true &&
    typeof input.setRawMode === "function" &&
    createTerminal({ stream: output, env }).tty
  );
}

function charWidth(char) {
  if (ZERO_WIDTH.test(char)) return 0;
  return WIDE.test(char) ? 2 : 1;
}

function textWidth(text) {
  return [...text].reduce((sum, char) => sum + charWidth(char), 0);
}

function sliceToWidth(text, room) {
  let used = 0;
  let out = "";
  for (const char of text) {
    used += charWidth(char);
    if (used > room) break;
    out += char;
  }
  return out;
}

function cut(text, room, ellipsis) {
  if (textWidth(text) <= room) return text;
  if (room <= ellipsis.length) return sliceToWidth(text, room);
  return sliceToWidth(text, room - ellipsis.length) + ellipsis;
}

function chunks(text, room) {
  const out = [];
  let rest = text;
  while (rest) {
    const part = sliceToWidth(rest, room) || [...rest][0];
    out.push(part);
    rest = rest.slice(part.length);
  }
  return out;
}

function pack(pieces, room, style = (piece) => piece.text) {
  const lines = [];
  let used = 0;
  for (const piece of pieces) {
    for (const text of chunks(piece.text, room)) {
      const width = textWidth(text);
      const shown = style({ ...piece, text });
      if (lines.length && used + 2 + width <= room) {
        lines[lines.length - 1] += `  ${shown}`;
        used += 2 + width;
      } else {
        lines.push(shown);
        used = width;
      }
    }
  }
  return lines;
}

function createView(rows, { title, output, env, platform }) {
  const term = createTerminal({ stream: output, env, platform });
  const ellipsis = term.unicode ? "…" : "...";
  const clean = (value) =>
    term.printable(String(value ?? "").replace(/\s+/g, " "));
  const items = rows.map((row) => ({
    row,
    label: clean(row.label),
    detail: clean(row.detail),
    tags: (row.tags ?? []).map((tag) => {
      const flagged = tag?.flagged === true;
      const text = clean(typeof tag === "string" ? tag : tag?.text);
      return { flagged, text: flagged ? `! ${text}` : text };
    }),
    locked: row.locked === true,
    ticked: row.ticked === true,
  }));

  const room = () => Math.max(8, (output.columns || 80) - 1);
  const boxOf = ({ locked, ticked }) => {
    if (locked) return ticked ? "[+]" : "[-]";
    return ticked ? "[x]" : "[ ]";
  };
  const tagStyle = ({ flagged, text }) => (flagged ? term.red(text) : text);
  const wrapWords = (text) =>
    pack(
      text.split("  ").map((part) => ({ text: part })),
      room(),
    );

  const renderItem = (item, lead, current) => {
    const head = cut(`${lead}${boxOf(item)} ${item.label}`, room(), ellipsis);
    const left = room() - textWidth(head) - 3;
    const detail =
      item.detail && left > ellipsis.length
        ? ` - ${term.dim(cut(item.detail, left, ellipsis))}`
        : "";
    const tags = pack(item.tags, room() - INDENT.length, tagStyle);
    return [
      `${current ? term.bold(head) : head}${detail}`,
      ...tags.map((line) => INDENT + line),
    ];
  };

  return {
    items,
    term,
    ellipsis,
    clean,
    room,
    renderItem,
    wrapWords,
    header: () => (title ? wrapWords(clean(title)) : []),
    setAll(ticked) {
      for (const item of items) if (!item.locked) item.ticked = ticked;
    },
    result: () => ({
      cancelled: false,
      picked: items.filter((item) => item.ticked).map((item) => item.row),
    }),
  };
}

const cancelled = () => ({ cancelled: true, picked: [] });

async function numberedPick(view, { input, output }) {
  if (input.readableEnded) return cancelled();
  const { items } = view;
  const write = (line) => output.write(`${line}\n`);
  const width = String(items.length).length;
  const print = () => {
    for (const line of view.header()) write(line);
    items.forEach((item, index) => {
      const lead = `${String(index + 1).padStart(width)}. `;
      for (const line of view.renderItem(item, lead, false)) write(line);
    });
    if (items.some((item) => item.locked)) write("[+] [-] = locked");
    output.write(PROMPT);
  };
  const toggle = (answer) => {
    const tokens = [...new Set(answer.split(/[\s,]+/).filter(Boolean))];
    const known = (token) =>
      /^\d+$/.test(token) &&
      Number(token) >= 1 &&
      Number(token) <= items.length;
    if (!tokens.every(known)) {
      const shown = cut(view.clean(answer), 30, view.ellipsis);
      return `Not understood: ${shown}. Type row numbers from 1 to ${items.length}, a, n, q, or just enter.`;
    }
    const locked = tokens.find((token) => items[Number(token) - 1].locked);
    if (locked) return `Row ${locked} is locked and cannot be changed.`;
    for (const token of tokens) {
      const item = items[Number(token) - 1];
      item.ticked = !item.ticked;
    }
    return "";
  };

  const wasFlowing = input.readableFlowing === true;
  const lines = createInterface({
    input,
    terminal: false,
    crlfDelay: Infinity,
  });
  try {
    print();
    for await (const line of lines) {
      const answer = line.trim().toLowerCase();
      if (answer === "") return view.result();
      if (answer === "q") return cancelled();
      if (answer === "a" || answer === "n") view.setAll(answer === "a");
      else {
        const problem = toggle(answer);
        if (problem) write(problem);
      }
      print();
    }
    write("");
    return cancelled();
  } finally {
    lines.close();
    if (wasFlowing) input.resume();
  }
}

function rawPick(view, { input, output, signals }) {
  if (input.readableEnded) return Promise.resolve(cancelled());
  const { items, term } = view;
  const inspectable = items.some((item) => item.row.onInspect);
  const help = [
    "up/down move",
    "space toggle",
    "a all",
    "n none",
    ...(inspectable ? ["i inspect"] : []),
    "enter confirm",
    "q cancel",
    ...(items.some((item) => item.locked) ? ["[+] [-] locked"] : []),
  ].join("  ");

  let cursor = 0;
  let top = 0;
  let drawn = [];
  let mode = "list";

  const windowOf = (blocks, height) => {
    const fits = (from, to) =>
      blocks.slice(from, to + 1).flat().length <= height;
    top = Math.min(top, cursor);
    while (top < cursor && !fits(top, cursor)) top += 1;
    while (top > 0 && fits(top - 1, blocks.length - 1)) top -= 1;
    let end = top;
    while (end + 1 < blocks.length && fits(top, end + 1)) end += 1;
    return [top, end];
  };

  const frame = () => {
    const limit = Math.max(1, (output.rows || 24) - 1);
    const blocks = items.map((item, index) => {
      const current = index === cursor;
      return view.renderItem(item, current ? "> " : "  ", current);
    });
    const header = view.header();
    const count = items.filter((item) => item.ticked).length;
    const footerOf = (range) =>
      [`${count} of ${items.length} ticked${range}`, help]
        .flatMap(view.wrapWords)
        .map(term.dim);
    const longest = `  rows ${items.length}-${items.length} of ${items.length}`;
    const height = Math.max(
      1,
      limit - header.length - footerOf(longest).length,
    );
    const [from, to] = windowOf(blocks, height);
    const partial = from > 0 || to < items.length - 1;
    const range = partial
      ? `  rows ${from + 1}-${to + 1} of ${items.length}`
      : "";
    const list = blocks
      .slice(from, to + 1)
      .flat()
      .slice(0, height);
    return [...header, ...list, ...footerOf(range)].slice(0, limit);
  };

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
    const onResize = () => guard(() => mode === "list" && draw());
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

    const inspect = async (row) => {
      mode = "busy";
      try {
        erase();
        await row.onInspect(row);
        if (done) return;
        output.write(term.dim("Press any key to return to the list.\n"));
        mode = "inspected";
      } catch (error) {
        fail(error);
      }
    };

    const move = (step) => {
      cursor = (cursor + step + items.length) % items.length;
    };
    const actions = {
      up: () => move(-1),
      down: () => move(1),
      space: () => {
        const item = items[cursor];
        if (!item.locked) item.ticked = !item.ticked;
      },
      a: () => view.setAll(true),
      n: () => view.setAll(false),
    };
    const confirm = () => finish(view.result());
    const cancel = () => finish(cancelled());
    const commands = {
      return: confirm,
      enter: confirm,
      escape: cancel,
      q: cancel,
      i: () => {
        const { row } = items[cursor];
        if (row.onInspect) inspect(row);
      },
    };

    const onKey = (text, key = {}) =>
      guard(() => {
        if (done) return;
        if (key.ctrl && key.name === "c") return onSignal("SIGINT");
        if (mode === "busy") return;
        if (mode === "inspected") {
          mode = "list";
          return draw();
        }
        if (key.ctrl) return;
        if (Object.hasOwn(commands, key.name)) return commands[key.name]();
        if (!Object.hasOwn(actions, key.name)) return;
        actions[key.name]();
        draw();
      });

    guard(() => {
      for (const [signal, handler] of signalHandlers) {
        signals.on(signal, handler);
      }
      signals.on("exit", restore);
      emitKeypressEvents(keys);
      keys.on("keypress", onKey);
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

export async function pickList(
  rows,
  {
    title,
    input = process.stdin,
    output = process.stdout,
    env = process.env,
    platform = process.platform,
    signals = process,
  } = {},
) {
  if (!rows.length) return { cancelled: false, picked: [] };
  const view = createView(rows, { title, output, env, platform });
  const io = { input, output, signals };
  return rawModeAvailable({ input, output, env })
    ? rawPick(view, io)
    : numberedPick(view, io);
}
