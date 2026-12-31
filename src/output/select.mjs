import { createInterface } from "node:readline/promises";
import { keyLoop, rawModeAvailable } from "./key-loop.mjs";
import { paletteOf } from "./palette.mjs";
import { clipped, marksOf, questionBox } from "./question-box.mjs";
import { createTerminal } from "./terminal.mjs";
import { cut, pack, textWidth, wrapped } from "./text-width.mjs";
import { afterTypedAhead } from "./type-ahead.mjs";

const TRIES = 3;
const STOP = ["q", "quit"];
const TALLER = "Make the window taller to read what this does.";
const KEYS = ["up/down move", "enter choose", "esc stop"];
const SPACED_FROM = 12;
const BOX_FROM = 4;

const LONG_TITLE = 58;

function titleAndNote(title, note) {
  const end = title.indexOf("? ");
  if (title.length <= LONG_TITLE || end < 0) return { title, note };
  return {
    title: title.slice(0, end + 1),
    note: [title.slice(end + 2), ...note],
  };
}

function cleaned(term, question) {
  const said = (question.note ?? []).map(term.clean);
  return {
    ...titleAndNote(term.clean(question.title), said),
    part: question.part,
    rows: question.rows.map((row) => ({
      value: row.value,
      label: term.clean(row.label),
      detail: term.clean(row.detail),
      aliases: row.aliases ?? [],
    })),
  };
}

function hintLines(term, columns) {
  const paint = paletteOf(term).label;
  const whole = `  ${KEYS.join("   ")}`;
  const lines =
    textWidth(whole) < columns
      ? [whole]
      : pack(
          KEYS.map((text) => ({ text })),
          columns - 3,
        ).map((line) => `  ${line}`);
  return lines.map(paint);
}

function answerLines({ term, title, label, columns }) {
  const mark = marksOf(term).done;
  const said = `  ${mark} ${title}  ${label}`;
  if (textWidth(said) < columns) return [said];
  const room = Math.max(8, columns - 5);
  const [first, ...rest] = wrapped(title, room);
  return [
    `  ${mark} ${first}`,
    ...rest.map((line) => `    ${line}`),
    ...wrapped(label, room).map((line) => `    ${line}`),
  ];
}

function currentOnly({ term, title, label, columns, limit }) {
  const lines = [title, `${marksOf(term).on} ${label}`];
  return lines.slice(-limit).map((line) => cut(line, columns - 1, ""));
}

function rawSelect({ title, part, note, rows }, start, io, term) {
  const { output } = io;
  let cursor = start;
  let top = 0;
  const columns = () => output.columns || 80;
  const limitNow = () => Math.max(1, (output.rows || 24) - 1);
  const boxIn = (limit, told) => {
    const hint = hintLines(term, columns());
    const gap = limit >= SPACED_FROM ? [""] : [];
    const box = questionBox(term, columns(), {
      title,
      part,
      note: told,
      rows,
      cursor,
      top,
      height: Math.max(1, limit - hint.length - gap.length),
    });
    return { ...box, hint, gap };
  };
  const above =
    note.length > 0 &&
    (limitNow() < BOX_FROM || boxIn(limitNow(), note).noteLeftOut);
  if (above) {
    const lines = note.flatMap((line) => wrapped(line, columns() - 3));
    output.write(["", ...lines.map((line) => `  ${line}`), ""].join("\n"));
  }
  const inside = above ? [] : note;
  const move = (step) => (screen) => {
    cursor = (cursor + step + rows.length) % rows.length;
    screen.draw();
  };
  const answered = (screen, row) => {
    screen.erase();
    const label = row?.label ?? "stopped";
    const said = answerLines({ term, title, label, columns: columns() });
    for (const line of ["", ...said]) output.write(`${line}\n`);
    screen.finish(row?.value ?? null);
  };
  const confirm = (screen) => answered(screen, rows[cursor]);
  const stop = (screen) => answered(screen);
  const keys = {
    up: move(-1),
    down: move(1),
    return: confirm,
    enter: confirm,
    escape: stop,
    q: stop,
  };
  return keyLoop(io, {
    term,
    frame: () => {
      const limit = limitNow();
      if (limit < BOX_FROM) {
        const { label } = rows[cursor];
        const shown = { term, title, label, columns: columns(), limit };
        return currentOnly(shown);
      }
      const box = boxIn(limit, inside);
      top = box.top;
      const hint = box.noteLeftOut ? [`  ${TALLER}`] : box.hint;
      return clipped(term, [...box.gap, ...box.lines, ...hint], limit);
    },
    onKey: (key, screen) => {
      if (!key.ctrl && Object.hasOwn(keys, key.name)) keys[key.name](screen);
    },
    cancelled: () => null,
  });
}

function matchOf(rows, start, answer) {
  if (answer === "") return rows[start];
  if (/^\d+$/.test(answer)) return rows[Number(answer) - 1];
  return rows.find((row) =>
    [String(row.value), row.label, ...row.aliases].some(
      (name) => name.toLowerCase() === answer,
    ),
  );
}

async function typedLine(prompt, { input, output }) {
  if (input.readableEnded) return null;
  const reader = createInterface({ input, output });
  const closed = new Promise((resolve) => {
    reader.once("close", () => resolve(null));
  });
  try {
    return await Promise.race([reader.question(prompt), closed]);
  } finally {
    reader.close();
  }
}

async function numberedSelect({ title, part, note, rows }, start, io, term) {
  const head = [part, title].filter(Boolean).join(" ");
  const marks = marksOf(term);
  const listed = rows.map((row, index) => {
    const mark = index === start ? marks.on : " ";
    const lead = term.plain ? "" : `${mark} `;
    const detail = row.detail ? ` - ${row.detail}` : "";
    return `${lead}${index + 1}) ${row.label}${detail}`;
  });
  const prompt = `Type a number or a name (enter = ${start + 1}, q = stop): `;
  const gap = term.plain ? [""] : [];
  let shown = [...gap, head, ...note, ...listed, prompt].join("\n");
  for (let tries = 0; tries < TRIES; tries += 1) {
    const line = await typedLine(shown, io);
    if (line === null) return null;
    const answer = line.trim().toLowerCase();
    if (STOP.includes(answer)) return null;
    const row = matchOf(rows, start, answer);
    if (row !== undefined) return row.value;
    shown = `Not understood. ${prompt}`;
  }
  io.output.write(`Not understood ${TRIES} times, so nothing was chosen.\n`);
  return null;
}

export function select(
  question,
  {
    input = process.stdin,
    output = process.stdout,
    env = process.env,
    platform = process.platform,
    signals = process,
  } = {},
) {
  const term = createTerminal({ stream: output, input, env, platform });
  const view = cleaned(term, question);
  const start = Math.max(
    0,
    view.rows.findIndex((row) => row.value === question.current),
  );
  const io = { input, output, signals };
  return afterTypedAhead(input, signals, (release) => {
    if (!rawModeAvailable({ input, output, env })) {
      return numberedSelect(view, start, io, term);
    }
    release();
    return rawSelect(view, start, io, term);
  });
}
