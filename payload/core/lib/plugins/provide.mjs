import { parseArgs } from "node:util";
import { loadKit } from "../compiler/kit.mjs";
import { compilePlugins } from "./compile.mjs";
import { parseJsonObject } from "../json-object.mjs";
import { stripUnprintable } from "../printable.mjs";
import { isWanted } from "./contributions.mjs";
import { PROVIDER_JOBS } from "./manifest.mjs";
import {
  RequestProblem,
  clearRequests,
  requestText,
} from "./request-files.mjs";
import { SUCCESS, isObject, parseReply, replyLine } from "./provider-reply.mjs";
import {
  STAGED_JOBS,
  pendingNames,
  stageProviderError,
} from "./provider-error.mjs";
import { systemProblem } from "./requires.mjs";
import {
  Refusal,
  openLock,
  readInput,
  runScript,
  runnablePlugin,
  runnerDefaults,
  scriptEnv,
  scriptPath,
} from "./runner.mjs";

export const PROVIDER_USAGE =
  "mca.mjs provide <tracker|notify> <job> [--in <json file>|-] [--result <json file>]";
export const PROVIDER_DEADLINE_MS = 30_000;
export const REPLY_LIMIT = 262_144;
export const REQUEST_LIMIT = 262_144;

class Usage extends Error {}

export function providersOf(plugins, kind, platform = process.platform) {
  return (plugins ?? []).filter(
    ({ contributions }) =>
      contributions?.provides?.[kind] !== undefined &&
      systemProblem(contributions.systems, platform) === null,
  );
}

export function pickProvider(records, chosen) {
  if (records.length === 1) return records[0];
  return records.find((record) => record.name === chosen) ?? null;
}

function objectFrom(text, what) {
  if (Buffer.byteLength(text) > REQUEST_LIMIT) {
    throw new Usage(`${what} is over ${REQUEST_LIMIT} bytes`);
  }
  const parsed = parseJsonObject(text);
  if (!parsed.ok) throw new Usage(`${what} is not a JSON object`);
  return parsed.value;
}

function resultEnvelope(file) {
  const envelope = isObject(file.result)
    ? file
    : {
        entry: file.entry,
        result: { ok: file.ok, response: file.response, error: file.error },
      };
  if (typeof envelope.result.ok !== "boolean") {
    throw new Usage("the --result file needs ok: true or false");
  }
  return envelope;
}

async function readRequest(values, { stdin, cwd }, workspace) {
  const used = [];
  const fileObject = (path, what) => {
    const read = requestText(path, what, {
      cwd,
      workspace,
      limit: REQUEST_LIMIT,
    });
    used.push(read.rel);
    return objectFrom(read.text, what);
  };
  let request = {};
  if (values.in === "-") {
    const text = (await readInput(stdin)).toString("utf8");
    request = objectFrom(text, "the request");
  } else if (values.in !== undefined) {
    request = fileObject(values.in, "--in");
  }
  if (values.result === undefined) return { request, used };
  const file = fileObject(values.result, "--result");
  const { entry, result } = resultEnvelope(file);
  return {
    request: { ...request, ...(entry !== undefined && { entry }), result },
    used,
  };
}

function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({
      args: argv,
      allowPositionals: true,
      options: { in: { type: "string" }, result: { type: "string" } },
    });
  } catch {
    return null;
  }
  const [kind, job, ...rest] = parsed.positionals;
  const known =
    Object.hasOwn(PROVIDER_JOBS, kind) && PROVIDER_JOBS[kind].includes(job);
  return known && rest.length === 0 ? { kind, job, ...parsed } : null;
}

function problemOf({ code, output, failure }, allowed, timeoutMs) {
  if (failure === "timeout") {
    return { why: `no answer in ${timeoutMs / 1000} s` };
  }
  if (failure === "too large") return { why: "the reply is too large" };
  if (failure !== null) return { why: `it ${failure}` };
  if (code === null) return { why: "the provider was stopped" };
  const reply = parseReply(output, allowed);
  if (reply !== null && !(code !== 0 && SUCCESS.includes(reply.status))) {
    return { reply };
  }
  return {
    why: code === 0 ? "the reply is not usable" : `it ended with code ${code}`,
  };
}

function fallback(why, { kind, job, request, plugin, before, context }) {
  const reason = `the ${kind} provider ${plugin.record.name} failed: ${why}`;
  const stageable =
    kind === "tracker" &&
    STAGED_JOBS.includes(job) &&
    request.result === undefined;
  if (!stageable) return { status: "refused", reason };
  try {
    const entry = stageProviderError({
      workspace: plugin.workspace,
      job,
      request,
      detail: reason,
      before,
      now: context.now,
    });
    return {
      status: "staged",
      entry,
      reason: "provider-error",
      detail: reason,
    };
  } catch (error) {
    return {
      status: "refused",
      reason: `${reason}; the text could not be staged: ${error.message}`,
    };
  }
}

function compiledConnectors(workspace, connectors, context) {
  if (connectors.length === 0) return connectors;
  const { lock } = openLock(context);
  const compiled = compilePlugins({
    workspace,
    coreDir: context.coreDir,
    kit: loadKit(workspace),
    locked: { plugins: lock.plugins ?? [], entries: lock.entries ?? [] },
    homedir: context.homedir,
    env: context.env,
    platform: context.platform,
  });
  const names = new Set(compiled.connectors.map((item) => item.name));
  return connectors.filter((item) => names.has(item.name));
}

async function call(record, { kind, job, request, context }) {
  const plugin = runnablePlugin(record.name, context);
  const { provides, connectors = [] } = plugin.record.contributions;
  const { script, jobs } = provides[kind];
  if (!jobs.includes(job)) return { status: "unsupported" };
  const wanted = connectors.filter((item) =>
    isWanted(item, plugin.record.choices),
  );
  const allowed = {
    connectors: compiledConnectors(plugin.workspace, wanted, context),
  };
  const before = pendingNames(plugin.workspace);
  const run = await runScript(
    scriptPath(plugin, script),
    [job],
    JSON.stringify(request),
    {
      ...context,
      limit: REPLY_LIMIT,
      workspace: plugin.workspace,
      childEnv: {
        ...scriptEnv(plugin, context),
        MCA_PROVIDER_STATE: `.agents/state/${kind}/`,
      },
    },
  );
  const { reply, why } = problemOf(run, allowed, context.timeoutMs);
  return (
    reply ?? fallback(why, { kind, job, request, plugin, before, context })
  );
}

async function dispatch({ kind, job }, request, { workspace, lock }, context) {
  const records = providersOf(lock.plugins, kind, context.platform);
  if (records.length === 0) return null;
  const chosen =
    records.length > 1
      ? loadKit(workspace).plugins?.providers?.[kind]
      : undefined;
  const record = pickProvider(records, chosen);
  if (record === null) {
    const names = records.map((item) => item.name).join(", ");
    throw new Refusal(
      `more than one ${kind} provider (${names}); run mca plugins to pick one`,
    );
  }
  return call(record, { kind, job, request, context });
}

const FINISHED = ["done", "staged", "unsupported"];

async function answer(asked, context) {
  const opened = openLock(context);
  const { workspace } = opened;
  const { request, used } = await readRequest(asked.values, context, workspace);
  const reply = await dispatch(asked, request, opened, context);
  if (reply === null || FINISHED.includes(reply.status)) {
    clearRequests(workspace, used, context.now);
  }
  return reply;
}

export async function runProvide(argv, options = {}) {
  const context = runnerDefaults({
    timeoutMs: PROVIDER_DEADLINE_MS,
    now: Date.now,
    ...options,
  });
  const asked = parse(argv);
  if (asked === null) {
    context.err(`Usage: ${PROVIDER_USAGE}\n`);
    return 2;
  }
  let reply;
  try {
    reply = await answer(asked, {
      ...context,
      starts: [context.cwd, context.env.CLAUDE_PROJECT_DIR],
    });
  } catch (error) {
    if (error instanceof Usage || error instanceof RequestProblem) {
      context.err(`mca: ${stripUnprintable(error.message)}\n`);
      return 2;
    }
    if (!(error instanceof Refusal)) throw error;
    reply = { status: "refused", reason: error.message };
  }
  if (reply === null) {
    context.out(`no ${asked.kind} provider; skipped\n`);
    return 0;
  }
  context.out(replyLine(reply));
  return SUCCESS.includes(reply.status) ? 0 : 1;
}
