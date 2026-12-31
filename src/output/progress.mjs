import { setInterval, clearInterval } from "node:timers";

const ESC = String.fromCharCode(27);
const CLEAR_LINE = `\r${ESC}[2K`;
const FRAME_MS = 80;

const GLYPHS = {
  unicode: {
    frames: ["⠋", "⠙", "⠹", "⠸", "⠼", "⠴", "⠦", "⠧", "⠇", "⠏"],
    ok: "✓",
    failed: "✗",
    ellipsis: "…",
  },
  ascii: {
    frames: ["|", "/", "-", "\\"],
    ok: "ok",
    failed: "failed",
    ellipsis: "...",
  },
};

const processInterrupts = {
  subscribe(handler) {
    const listener = () => {
      handler();
      process.kill(process.pid, "SIGINT");
    };
    process.once("SIGINT", listener);
    return () => process.off("SIGINT", listener);
  },
};

export function createProgress({
  term,
  write,
  timers = { setInterval, clearInterval },
  interrupts = processInterrupts,
}) {
  const glyphs = term.unicode ? GLYPHS.unicode : GLYPHS.ascii;
  let total = 0;
  let index = 0;
  let live = null;
  let append = false;
  let transient = false;

  const fit = (label, glyph) => {
    const prefix = `[${index}/${Math.max(total, index)}] `;
    const tail = `${glyphs.ellipsis} ${glyph}`;
    const room = Math.max(1, term.columns - 1 - prefix.length - tail.length);
    return { prefix, label: label.slice(0, room), tail };
  };

  const draw = (glyph, styled, end = "") => {
    const { prefix, label, tail } = fit(live.label, glyph);
    const shown = tail.slice(0, tail.length - glyph.length) + styled;
    write(`${CLEAR_LINE}${prefix}${label}${shown}${end}`);
  };

  const spinner = () => glyphs.frames[live.frame % glyphs.frames.length];

  const drawFrame = () => {
    const glyph = spinner();
    draw(glyph, term.cyan(glyph));
  };

  const startTimer = () => {
    live.timer = timers.setInterval(() => {
      live.frame += 1;
      if (append) write(`\b${term.cyan(spinner())}`);
      else drawFrame();
    }, FRAME_MS);
    live.timer.unref();
  };

  const stopTimer = () => {
    if (live.timer) timers.clearInterval(live.timer);
    live.timer = null;
  };

  const finish = (ok) => {
    if (live === null) return;
    stopTimer();
    const glyph = ok ? glyphs.ok : glyphs.failed;
    const styled = ok ? term.green(glyph) : term.red(glyph);
    if (ok && transient) write(CLEAR_LINE);
    else if (append) write(`\b${styled}\n`);
    else draw(glyph, styled, "\n");
    live = null;
  };

  const runPlain = async (label, fn) => {
    const clean = term.printable(label);
    write(`[${index}/${Math.max(total, index)}] ${clean}...\n`);
    return fn();
  };

  const runLive = async (label, fn) => {
    live = { label: term.printable(label), frame: 0, timer: null };
    drawFrame();
    startTimer();
    const unsubscribe = interrupts.subscribe(() => {
      if (live === null) return;
      stopTimer();
      write("\n");
      live = null;
    });
    try {
      const result = await fn();
      finish(true);
      return result;
    } catch (error) {
      finish(false);
      throw error;
    } finally {
      unsubscribe();
    }
  };

  return {
    style(options) {
      append = options.append ?? append;
      transient = options.transient ?? transient;
    },
    plan(count) {
      total = count;
    },
    add(count) {
      total += count;
    },
    async step(label, fn) {
      index += 1;
      if (!term.tty || term.plain) return runPlain(label, fn);
      return runLive(label, fn);
    },
    around(fn) {
      if (!live || !live.timer) return fn();
      write(CLEAR_LINE);
      try {
        return fn();
      } finally {
        drawFrame();
      }
    },
    pause() {
      if (!live || !live.timer) return () => {};
      stopTimer();
      write(CLEAR_LINE);
      const paused = live;
      return () => {
        if (live !== paused) return;
        startTimer();
        drawFrame();
      };
    },
  };
}
