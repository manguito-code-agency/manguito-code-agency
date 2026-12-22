import { BLOCK_MS, WEEK_WINDOW_MS } from "../cost/window.mjs";

const HOUR_MS = 3600 * 1000;

export const LIMIT_WINDOWS = {
  five_hour: { spanMs: BLOCK_MS, slackMs: HOUR_MS },
  seven_day: { spanMs: WEEK_WINDOW_MS, slackMs: 24 * HOUR_MS },
};

function freshWindow(value, { spanMs, slackMs }, now) {
  const used = value?.used_percentage;
  const resets = value?.resets_at;
  if (!Number.isFinite(used) || used < 0 || used > 100) return null;
  if (!Number.isSafeInteger(resets)) return null;
  const ahead = resets * 1000 - now;
  if (ahead <= 0 || ahead > spanMs + slackMs) return null;
  return { used_percentage: used, resets_at: resets };
}

export function freshLimits(source, now) {
  return Object.fromEntries(
    Object.entries(LIMIT_WINDOWS).flatMap(([name, rule]) => {
      const window = freshWindow(source?.[name], rule, now);
      return window === null ? [] : [[name, window]];
    }),
  );
}
