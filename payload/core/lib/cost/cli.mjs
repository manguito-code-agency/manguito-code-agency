import { parseArgs } from "node:util";
import { homedir as osHomedir } from "node:os";
import { join } from "node:path";
import { resolveWorkspace } from "../compiler/workspace.mjs";
import { loadKitSafe } from "../hooks/config.mjs";
import { readLimits } from "../statusline/store.mjs";
import {
  configDir,
  locateSession,
  recentTranscripts,
  sessionIdFrom,
} from "./locate.mjs";
import { loadPrices } from "./prices.mjs";
import {
  agentLabels,
  buildRows,
  newBudget,
  newScanState,
  recordCosts,
  scanChatFiles,
  scanOtherFiles,
  totalRow,
} from "./usage.mjs";
import { computeShare, WEEK_WINDOW_MS } from "./window.mjs";

export const usage = "mca.mjs cost [--json]";

const GIB = 1024 ** 3;
const LIMITS = { timeMs: 20000, totalBytes: 2 * GIB, maxFileBytes: GIB };
const NOT_AVAILABLE =
  "Token usage is not available here: no Claude Code session id. Antigravity keeps no usage record the kit can read.";
const HEADERS = ["Who", "Model", "Tokens (in/cache-w/cache-r/out)", "API cost"];
const FOOTER_SHARE =
  "Local transcripts only: other devices and claude.ai count toward your limits too.";

function compact(value) {
  if (value < 1000) return String(value);
  if (value < 1e6) return `${(value / 1e3).toFixed(1)}k`;
  if (value < 1e9) return `${(value / 1e6).toFixed(1)}M`;
  return `${(value / 1e9).toFixed(1)}B`;
}

function tokensCell(tokens) {
  return [tokens.input, tokens.cacheWrite, tokens.cacheRead, tokens.output]
    .map(compact)
    .join("/");
}

function money(value) {
  if (value > 0 && value < 0.01) return "<$0.01";
  return `$${value.toFixed(2)}`;
}

function costCell(cost, unpriced) {
  if (cost === null) return "?";
  if (unpriced) return cost > 0 ? `${money(cost)} + ?` : "?";
  return money(cost);
}

function clock(ms) {
  const date = new Date(ms);
  const pad = (n) => String(n).padStart(2, "0");
  return `${pad(date.getHours())}:${pad(date.getMinutes())}`;
}

function percent(value) {
  if (value === null) return "n/a";
  if (value > 0 && value < 0.01) return "<1%";
  return `${Math.round(value * 100)}%`;
}

function tableLines(cells) {
  const widths = HEADERS.map((_, column) =>
    Math.max(...cells.map((row) => row[column].length)),
  );
  return cells.map((row) =>
    row
      .map((cell, column) =>
        column === 3 ? cell : cell.padEnd(widths[column]),
      )
      .join(" | ")
      .trimEnd(),
  );
}

function rowCells(rows, total) {
  const cells = [HEADERS];
  for (const row of rows) {
    row.lines.forEach((line, index) => {
      cells.push([
        index === 0 ? row.who : "",
        line.model,
        tokensCell(line.tokens),
        costCell(line.cost, false),
      ]);
    });
  }
  cells.push([
    "Total",
    "",
    tokensCell(total.tokens),
    costCell(total.cost, total.unpriced),
  ]);
  return cells;
}

function skippedLine(state) {
  const parts = [];
  if (state.invalid > 0)
    parts.push(`${state.invalid} entries with unusable counts`);
  if (state.skippedLines > 0)
    parts.push(`${state.skippedLines} oversized lines`);
  if (state.unreadable > 0) parts.push(`${state.unreadable} unreadable files`);
  return parts.length === 0 ? null : `Skipped: ${parts.join(", ")}.`;
}

const ACCOUNT_WINDOWS = [
  {
    name: "five_hour",
    key: "session",
    shareKey: "window",
    label: "session",
    of: "of the current session window",
    missing: "session window % needs /usage",
  },
  {
    name: "seven_day",
    key: "week",
    shareKey: "week",
    label: "week",
    of: "of the weekly limit",
    missing: "weekly limit % needs /usage",
  },
];

function limitPercent(share, account, { name, shareKey }) {
  const window = account[name];
  if (window === undefined || share[shareKey] === null) return null;
  return Math.round(share[shareKey] * window.used_percentage * 100) / 100;
}

function accountLines(share, account) {
  const parts = ACCOUNT_WINDOWS.map((spec) => {
    if (account[spec.name] === undefined) return spec.missing;
    const value = limitPercent(share, account, spec);
    return `≈${percent(value === null ? null : value / 100)} ${spec.of}`;
  });
  const used = ACCOUNT_WINDOWS.filter((spec) => account[spec.name]).map(
    (spec) =>
      `${spec.label} ${Math.round(account[spec.name].used_percentage)}% used`,
  );
  return [
    `This chat: ${parts.join(", ")}`,
    `Estimate: this chat's share of local usage × your account's used % from the status line (${used.join(", ")}).`,
  ];
}

function jsonAccount(share, account) {
  const byKey = (value) =>
    Object.fromEntries(
      ACCOUNT_WINDOWS.map((spec) => [spec.key, value(spec) ?? null]),
    );
  return {
    limitPercent: byKey((spec) => limitPercent(share, account, spec)),
    estimate: true,
    account: byKey(({ name }) => {
      const window = account[name];
      if (window === undefined) return null;
      return {
        usedPercent: window.used_percentage,
        resetsAt: new Date(window.resets_at * 1000).toISOString(),
      };
    }),
  };
}

function shareLine(share) {
  const week = `≈${percent(share.week)} in the last 7 days`;
  if (share.windowStart === null) {
    return `This chat: no active 5-hour window, ${week}; the limit % needs /usage`;
  }
  const window = `≈${percent(share.window)} of your local usage in this 5-hour window (started ${clock(share.windowStart)})`;
  return `This chat: ${window}, ${week}; the limit % needs /usage`;
}

function jsonShare(share, account) {
  const fresh = Object.keys(account).length > 0;
  return {
    source: "local-transcripts",
    windowStartedAt:
      share.windowStart === null
        ? null
        : new Date(share.windowStart).toISOString(),
    windowShare: share.window,
    weekShare: share.week,
    unpricedEntries: share.unpriced,
    limitPercent: null,
    ...(fresh ? jsonAccount(share, account) : {}),
  };
}

function jsonRow(row) {
  return {
    who: row.who,
    lead: row.lead,
    running: row.running,
    costUsd: row.unpriced ? null : row.cost,
    lines: row.lines.map((line) => ({
      model: line.model,
      tokens: line.tokens,
      costUsd: line.cost,
    })),
  };
}

function loadKitFor(cwd) {
  try {
    return loadKitSafe(resolveWorkspace({ cwd }));
  } catch {
    return null;
  }
}

function report({ id, rows, total, chat, other, prices, share, account }) {
  const running = rows.filter((row) => row.running).length;
  const subagents = rows.filter((row) => !row.lead).length;
  const partial = [...new Set([...chat.partial, ...other.partial])];
  const skipped = {
    invalid: chat.invalid,
    skippedLines: chat.skippedLines + other.skippedLines,
    unreadable: chat.unreadable + other.unreadable,
  };
  return {
    id,
    rows,
    total,
    subagents,
    running,
    partial,
    skipped,
    prices,
    share,
    account,
  };
}

function textOutput(data) {
  const lines = [`Cost of this chat (session ${data.id.slice(0, 8)})`];
  lines.push(...tableLines(rowCells(data.rows, data.total)));
  const running =
    data.running > 0 ? ` (${data.running} still running: counted so far)` : "";
  lines.push(`${data.subagents} subagents${running}`);
  const skipped = skippedLine(data.skipped);
  if (skipped !== null) lines.push(skipped);
  if (data.partial.length > 0)
    lines.push(`partial: ${data.partial.join(", ")}`);
  const asOf = data.prices.asOf ?? "unknown date";
  const own =
    data.prices.overridden > 0
      ? `, ${data.prices.overridden} price override(s) from kit.json`
      : "";
  lines.push(
    `API-equivalent estimate (prices as of ${asOf}${own}), not your bill.`,
  );
  if (data.total.unpriced)
    lines.push("? = model not in the price table: tokens only.");
  if (data.prices.ignored.length > 0) {
    lines.push(
      `Ignored invalid costs.prices entries: ${data.prices.ignored.join(", ")}`,
    );
  }
  const shareLines =
    Object.keys(data.account).length === 0
      ? [shareLine(data.share)]
      : accountLines(data.share, data.account);
  lines.push(...shareLines, FOOTER_SHARE);
  return `${lines.join("\n")}\n`;
}

function jsonOutput(data) {
  return `${JSON.stringify(
    {
      session: data.id.slice(0, 8),
      rows: data.rows.map(jsonRow),
      total: {
        tokens: data.total.tokens,
        costUsd: data.total.unpriced ? null : data.total.cost,
        knownCostUsd: data.total.cost,
      },
      subagents: data.subagents,
      running: data.running,
      partial: data.partial,
      skipped: data.skipped,
      prices: {
        asOf: data.prices.asOf,
        source: data.prices.source,
        overrides: data.prices.overridden,
        ignored: data.prices.ignored,
      },
      share: jsonShare(data.share, data.account),
    },
    null,
    2,
  )}\n`;
}

export function runCostCommand(argv, deps = {}) {
  const write = deps.write ?? ((text) => process.stdout.write(text));
  const writeErr = deps.writeErr ?? ((text) => process.stderr.write(text));
  const env = deps.env ?? process.env;
  const cwd = deps.cwd ?? process.cwd();
  const now = deps.now ?? Date.now;
  const limits = { ...LIMITS, ...deps.limits };
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { json: { type: "boolean" } },
  });
  if (positionals.length !== 0) {
    writeErr(`Usage: ${usage}\n`);
    return 2;
  }
  if (
    typeof env.CLAUDE_CODE_SESSION_ID !== "string" ||
    env.CLAUDE_CODE_SESSION_ID === ""
  ) {
    writeErr(`${NOT_AVAILABLE}\n`);
    return 1;
  }
  const id = sessionIdFrom(env);
  if (id === null) {
    writeErr("Refused: CLAUDE_CODE_SESSION_ID is not a session id.\n");
    return 1;
  }
  const projectsDir = join(
    configDir(env, deps.homedir ?? osHomedir()),
    "projects",
  );
  const located = locateSession({ sessionId: id, projectsDir, env, cwd });
  if (!located.ok) {
    writeErr(
      `Cannot find exactly one transcript for this chat (found ${located.count}).\n`,
    );
    return 1;
  }
  const started = now();
  const budget = newBudget({
    timeMs: limits.timeMs,
    totalBytes: limits.totalBytes,
    now,
  });
  const scanOptions = { budget, maxFileBytes: limits.maxFileBytes, now };
  const prices = loadPrices(loadKitFor(cwd));
  const chat = scanChatFiles(located, scanOptions);
  const labels = agentLabels(located, chat);
  const rows = buildRows(chat.records, labels, prices);
  const files = recentTranscripts(projectsDir, started - WEEK_WINDOW_MS, id);
  const other = scanOtherFiles(
    files,
    scanOptions,
    new Set(chat.records.keys()),
    newScanState(),
  );
  const account = readLimits({
    env,
    homedir: deps.homedir ?? osHomedir(),
    now: started,
  });
  const share = computeShare({
    chat: recordCosts(chat.records, prices),
    others: recordCosts(other.records, prices),
    now: started,
    account,
  });
  const data = report({
    id,
    rows,
    total: totalRow(rows),
    chat,
    other,
    prices,
    share,
    account,
  });
  write(values.json === true ? jsonOutput(data) : textOutput(data));
  return 0;
}
