import { createInterface } from "node:readline";
import { box, boxWidth, isBoxed } from "./box.mjs";
import { keyLoop, rawModeAvailable } from "./key-loop.mjs";
import { paletteOf } from "./palette.mjs";
import { clipped, divided } from "./question-box.mjs";
import { createTerminal } from "./terminal.mjs";
import { afterTypedAhead } from "./type-ahead.mjs";
import { cut, pack, textWidth, windowOf, wrapped } from "./text-width.mjs";

export { rawModeAvailable };

const INDENT = "      ";
const BOXED_FROM = 12;
const PADDED_FROM = 16;
const PROMPT =
  "Numbers to toggle (e.g. 1 3), a = all, n = none, enter = done (q = stop): ";

function createView(rows, { title, input, output, env, platform }) {
  const term = createTerminal({ stream: output, input, env, platform });
  const ellipsis = term.unicode ? "…" : "...";
  const { clean } = term;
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

  const columns = () => output.columns || 80;
  let framed = false;
  const room = () =>
    Math.max(8, framed ? boxWidth(columns()) - 6 : columns() - 1);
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
    const fits =
      textWidth(item.detail) <= room() - textWidth(head) - 3 && item.detail;
    const detail = fits ? ` - ${term.dim(item.detail)}` : "";
    const under = fits
      ? []
      : wrapped(item.detail, room() - INDENT.length).map(term.dim);
    const tags = pack(item.tags, room() - INDENT.length, tagStyle);
    return [
      `${current ? term.bold(head) : head}${detail}`,
      ...[...under, ...tags].map((line) => INDENT + line),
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
    title: clean(title),
    columns,
    frameRows(on) {
      framed = on;
    },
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
    const rows = items.flatMap((item, index) => {
      const lead = `${String(index + 1).padStart(width)}. `;
      return view.renderItem(item, lead, false);
    });
    const legend = items.some((item) => item.locked)
      ? ["[+] [-] = locked"]
      : [];
    const lines = [...view.header(), ...rows, ...legend];
    output.write(`${lines.map((line) => `${line}\n`).join("")}${PROMPT}`);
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

function rawPick(view, io) {
  const { items, term } = view;
  const { output } = io;
  const inspectable = items.some((item) => item.row.onInspect);
  const help = [
    "up/down move",
    "space toggle",
    "a all",
    "n none",
    ...(inspectable ? ["i inspect"] : []),
    "enter apply",
    "esc stop",
    ...(items.some((item) => item.locked) ? ["[+] [-] locked"] : []),
  ].join("  ");

  let cursor = 0;
  let top = 0;
  let mode = "list";

  const palette = paletteOf(term);
  const pointer = `${palette.mango(">")} `;

  const frame = () => {
    const limit = Math.max(1, (output.rows || 24) - 1);
    const boxed = isBoxed(term, view.columns()) && limit >= BOXED_FROM;
    const pad = limit >= PADDED_FROM;
    const head = { title: view.title, tone: "question", pad };
    const width = boxWidth(view.columns());
    const chrome = boxed ? box(term, width, head, []).length : 0;
    view.frameRows(boxed);
    const blocks = items.map((item, index) => {
      const current = index === cursor;
      const [first, ...rest] = view.renderItem(
        item,
        current ? "> " : "  ",
        current,
      );
      return [current ? first.replace("> ", pointer) : first, ...rest];
    });
    const header = boxed ? [] : view.header();
    const count = items.filter((item) => item.ticked).length;
    const footerOf = (range) =>
      [`${count} of ${items.length} ticked${range}`, help]
        .flatMap(view.wrapWords)
        .map((line) => palette.label(boxed ? `  ${line}` : line));
    const longest = `  rows ${items.length}-${items.length} of ${items.length}`;
    const gap = boxed && pad ? [""] : [];
    const height = Math.max(
      1,
      limit - gap.length - chrome - header.length - footerOf(longest).length,
    );
    const apart = pad
      ? divided(term, blocks, { room: view.room(), height: Infinity })
      : blocks;
    const [from, to] = windowOf(apart, height, { top, cursor });
    top = from;
    const partial = from > 0 || to < items.length - 1;
    const range = partial
      ? `  rows ${from + 1}-${to + 1} of ${items.length}`
      : "";
    const shown = [...apart.slice(from, to), blocks[to]].flat();
    const list = clipped({ ...term, width: view.room() }, shown, height);
    if (limit === 1) return list;
    const body = boxed
      ? [...gap, ...box(term, width, head, list)]
      : [...header, ...list];
    return clipped(term, [...body, ...footerOf(range)], limit);
  };

  const inspect = async (row, screen) => {
    mode = "busy";
    try {
      screen.erase();
      await row.onInspect(row);
      if (screen.done()) return;
      output.write(term.dim("Press any key to return to the list.\n"));
      mode = "inspected";
    } catch (error) {
      screen.fail(error);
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
  const confirm = (screen) => screen.finish(view.result());
  const cancel = (screen) => screen.finish(cancelled());
  const commands = {
    return: confirm,
    enter: confirm,
    escape: cancel,
    q: cancel,
    i: (screen) => {
      const { row } = items[cursor];
      if (row.onInspect) inspect(row, screen);
    },
  };

  const onKey = (key, screen) => {
    if (mode === "busy") return;
    if (mode === "inspected") {
      mode = "list";
      return screen.draw();
    }
    if (key.ctrl) return;
    if (Object.hasOwn(commands, key.name)) return commands[key.name](screen);
    if (!Object.hasOwn(actions, key.name)) return;
    actions[key.name]();
    screen.draw();
  };

  return keyLoop(io, {
    term,
    frame,
    onKey,
    cancelled,
    redraws: () => mode === "list",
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
  const view = createView(rows, { title, input, output, env, platform });
  const io = { input, output, signals };
  return afterTypedAhead(input, signals, (release) => {
    if (!rawModeAvailable({ input, output, env }))
      return numberedPick(view, io);
    release();
    return rawPick(view, io);
  });
}
