import { existsSync, readFileSync } from "node:fs";
import { Readable, Writable } from "node:stream";
import { runStatuslineCommand } from "../../payload/core/lib/statusline/cli.mjs";
import { limitsPath } from "../../payload/core/lib/statusline/store.mjs";

export const HOUR = 3600;

export const limitWindow = (now, used, ahead) => ({
  used_percentage: used,
  resets_at: Math.floor(now / 1000) + ahead,
});

export const statusInput = (rateLimits) =>
  JSON.stringify({
    session_id: "11111111-2222-4333-8444-555555555555",
    cwd: "/sample/project",
    email: "dev@example.com",
    rate_limits: rateLimits,
  });

export function savedLimits(env) {
  const path = limitsPath(env);
  return existsSync(path) ? JSON.parse(readFileSync(path, "utf8")) : null;
}

export async function runStatusline(chunks, { argv = [], ...deps } = {}) {
  const out = [];
  const err = [];
  const stdout = new Writable({
    write(chunk, encoding, done) {
      out.push(chunk);
      done();
    },
  });
  const code = await runStatuslineCommand(argv, {
    stdin: Readable.from([chunks].flat()),
    stdout,
    writeErr: (text) => err.push(text),
    ...deps,
  });
  return { code, out: Buffer.concat(out).toString(), err: err.join("") };
}
