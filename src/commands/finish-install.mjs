import { join } from "node:path";
import { writeKitConfig, writeLock } from "../installer/apply.mjs";
import { InstallerError } from "../installer/confine.mjs";
import { withLock } from "../installer/engine.mjs";
import { effectiveKit, readKitConfig } from "../installer/manifest.mjs";
import { unsealedInputs } from "../installer/surface.mjs";
import { runPluginCommand } from "../../payload/core/lib/plugins/runner.mjs";
import { cleanText } from "../../payload/core/lib/plugins/registry.mjs";

const SWITCHES = { notify: { title: "phone pings" } };
const turnsOnLater = "after you accept this folder's settings in mca init";

export const byPerson = (io, { yes }) => io.ownTerminal === true && !yes;

const switchKinds = ({ contributions }) =>
  Object.keys(SWITCHES).filter(
    (kind) => contributions.provides?.[kind] !== undefined,
  );

function stateOf(session, kind) {
  const config = readKitConfig(session.ws);
  if (config === null) return null;
  const gate = effectiveKit(session.ws, session.payloadRoot).gates?.[kind];
  const { unsealed } = unsealedInputs(session.ws, session.manifest.inputs);
  return {
    config,
    on: gate?.enabled === true,
    command: gate?.command ?? "",
    reviewed: unsealed.length === 0,
  };
}

const capital = (text) => `${text[0].toUpperCase()}${text.slice(1)}`;

const heldLine = (kind, command) =>
  `${capital(SWITCHES[kind].title)} were not switched on: kit.json names its own command for them (gates.${kind}.command = ${cleanText(JSON.stringify(command), 120)}), and switching them on would run it.`;

const offLine = (kind, name) =>
  `${capital(SWITCHES[kind].title)} stay off. To turn them on, run this in your own terminal: mca plugin update ${name}`;

function sayOnce(tools, line) {
  tools.told ??= new Set();
  if (line === null || tools.told.has(line)) return;
  tools.told.add(line);
  if (tools.io.notes) tools.io.notes.push(line);
  else tools.io.out(line);
}

function consentLine(state, kind) {
  if (state === null || state.on) return null;
  if (state.command !== "") return heldLine(kind, state.command);
  const after = state.reviewed ? "" : ` ${turnsOnLater}`;
  return `Installing it turns on ${SWITCHES[kind].title}${after}.`;
}

export function tellSwitches(tools, record) {
  const session = tools.openWorkspace();
  for (const kind of switchKinds(record)) {
    sayOnce(tools, consentLine(stateOf(session, kind), kind));
  }
}

export function mark(session, record, kind, value) {
  const switches = { ...record.switches, [kind]: value };
  if (value === null) delete switches[kind];
  const next = { ...record, switches };
  if (Object.keys(switches).length === 0) delete next.switches;
  session.manifest.pluginUpsert(next);
}

function setGate(session, config, kind, enabled) {
  const gate = { ...config.gates?.[kind], enabled };
  writeKitConfig(session, {
    ...config,
    gates: { ...config.gates, [kind]: gate },
  });
}

function turnOn(session, name, kind, report) {
  const record = session.manifest.pluginGet(name);
  const state = stateOf(session, kind);
  if (record === undefined || state === null) return null;
  if (state.on || state.command !== "") {
    if (record.switches?.[kind] === "wanted") {
      mark(session, record, kind, null);
      writeLock(session);
    }
    return state.on ? null : heldLine(kind, state.command);
  }
  if (!state.reviewed) {
    mark(session, record, kind, "wanted");
    writeLock(session);
    return report(
      `${capital(SWITCHES[kind].title)} will turn on ${turnsOnLater}.`,
      `${SWITCHES[kind].title} on ${turnsOnLater}`,
    );
  }
  setGate(session, state.config, kind, true);
  mark(session, record, kind, "on");
  writeLock(session);
  return report(
    `Turned on ${SWITCHES[kind].title}.`,
    `${SWITCHES[kind].title} on`,
  );
}

function locked(openWorkspace, work) {
  return withLock(openWorkspace().engineDir, () => work(openWorkspace()));
}

function rowOrLine(held, name, line, short) {
  if (held === undefined) return line;
  held.set(name, [...(held.get(name) ?? []), short]);
  return null;
}

function switchOn(tools, name, kind) {
  const report = (line, short) => rowOrLine(tools.io.held, name, line, short);
  const line = locked(tools.openWorkspace, (session) =>
    turnOn(session, name, kind, report),
  );
  sayOnce(tools, line);
}

function installedRecord(tools, name) {
  return tools.openWorkspace().manifest.pluginGet(name);
}

export function finishSwitches(tools, name, person) {
  for (const kind of switchKinds(installedRecord(tools, name))) {
    if (person) {
      switchOn(tools, name, kind);
      continue;
    }
    const state = stateOf(tools.openWorkspace(), kind);
    if (state === null || state.on) continue;
    sayOnce(
      tools,
      state.command === ""
        ? offLine(kind, name)
        : heldLine(kind, state.command),
    );
  }
}

export async function offerSwitches(tools, name, agree) {
  for (const kind of switchKinds(installedRecord(tools, name))) {
    const state = stateOf(tools.openWorkspace(), kind);
    if (state === null || state.on) continue;
    if (state.command !== "") {
      sayOnce(tools, heldLine(kind, state.command));
      continue;
    }
    if (await agree(`Turn on ${SWITCHES[kind].title}?`)) {
      switchOn(tools, name, kind);
    }
  }
}

export function applyWanted(openWorkspace, io) {
  const tools = { openWorkspace, io };
  for (const record of openWorkspace().manifest.pluginList()) {
    for (const [kind, value] of Object.entries(record.switches ?? {})) {
      if (value !== "wanted" || !Object.hasOwn(SWITCHES, kind)) continue;
      if (stateOf(openWorkspace(), kind)?.reviewed) {
        switchOn(tools, record.name, kind);
      }
    }
  }
}

function turnOff(session, kind) {
  const state = stateOf(session, kind);
  if (state === null || !state.on) return null;
  const title = SWITCHES[kind].title;
  if (state.command !== "") {
    return `${capital(title)} stay on: gates.${kind}.command is set now.`;
  }
  setGate(session, state.config, kind, false);
  return `Turned ${title} off again.`;
}

function releaseKind(session, kind, removed) {
  const installed = session.manifest.pluginList();
  const provides = (record) => switchKinds(record).includes(kind);
  const dropped = installed.filter(
    (record) => record.switches?.[kind] && !provides(record),
  );
  const stale = removed?.switches?.[kind] ? [removed, ...dropped] : dropped;
  if (stale.length === 0) return null;
  for (const record of dropped) mark(session, record, kind, null);
  const on = stale.some((record) => record.switches[kind] === "on");
  const heir = installed.find(provides);
  let line = null;
  if (heir !== undefined) {
    const kept = heir.switches?.[kind] === "on" || on;
    mark(session, heir, kind, kept ? "on" : "wanted");
  } else if (on) {
    line = turnOff(session, kind);
  }
  writeLock(session);
  return line;
}

export function releaseSwitches(session, io, removed) {
  for (const kind of Object.keys(SWITCHES)) {
    try {
      const line = releaseKind(session, kind, removed);
      if (line !== null) io.out(line);
    } catch (error) {
      if (!(error instanceof InstallerError)) throw error;
      io.out(
        `Note: ${SWITCHES[kind].title} could not be turned off: ${error.message}`,
      );
    }
  }
}

export const startsSetup = ({ contributions }, person, active) =>
  person && active && contributions.afterInstall === "setup";

export function setupHint(io, { name, contributions }) {
  if (contributions.commands.setup === undefined) return;
  if (io.next) {
    io.next.push(`mca plugin ${name} setup: finish ${name}`);
    return;
  }
  io.out(`Next: node .agents/core/bin/mca.mjs plugin ${name} setup`);
}

async function runSetup(tools, name) {
  const { ctx, io } = tools;
  const session = tools.openWorkspace();
  io.out(`Starting the setup of ${name}; Ctrl-C stops only the setup.`);
  const code = await runPluginCommand([name, "setup"], {
    cwd: session.ws,
    coreDir: join(session.payloadRoot, "core"),
    env: ctx.env,
    homedir: session.homedir,
    platform: ctx.platform ?? process.platform,
    out: io.out,
    err: io.err,
    ...(ctx.spawn && { spawn: ctx.spawn }),
  });
  if (code === 0) return;
  io.out(
    `The setup of ${name} did not finish; ${name} stays installed. Run it again: node .agents/core/bin/mca.mjs plugin ${name} setup`,
  );
}

export async function runSetups(tools, names) {
  for (const name of names) {
    try {
      await runSetup(tools, name);
    } catch (error) {
      if (typeof error.syscall !== "string") throw error;
      tools.io.out(
        `The setup of ${name} could not be started: ${error.message}`,
      );
    }
  }
}
