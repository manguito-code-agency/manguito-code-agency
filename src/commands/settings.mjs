import { join } from "node:path";
import { mark as markSwitch } from "./finish-install.mjs";
import { choose, reply } from "./plugin.mjs";
import {
  applyConfig,
  applyStatusLine,
  writeLock,
} from "../installer/apply.mjs";
import { findBaseBranches, knownBranches } from "../installer/branches.mjs";
import { recordProgramConsent } from "../installer/consent-ask.mjs";
import { effectiveKit, permissionsSetting } from "../installer/manifest.mjs";
import {
  permissionNotes,
  setPermissions,
  syncAllowRules,
} from "../installer/permissions.mjs";
import {
  changeReviewed,
  reviewedConfig,
  saveKitValue,
  valueAt,
} from "../installer/settings-store.mjs";
import { loadCatalog, reconcilePrograms } from "../installer/skills.mjs";
import {
  chooseStatusLine,
  statusLineRecord,
} from "../installer/statusline.mjs";
import { isBranchName } from "../../payload/core/lib/git/repo.mjs";
import {
  GATED_SKILLS,
  PROGRAM_FACTS,
  consentState,
} from "../../payload/core/lib/state/program-consent.mjs";
import {
  MAX_AGENTS,
  MIN_AGENTS,
  agentLimit,
  isAgentCount,
} from "../../payload/core/lib/swarm/max.mjs";

const DONE = Symbol("done");
const TYPED = Symbol("typed");
const TARGET_FLAGS = ["repo", "skill"];
const PLAIN_NAME = /^(?!.* -)[A-Za-z0-9][A-Za-z0-9 ._:/-]{0,99}$/;
const SWITCH_WORDS = ["on", "off"];
const CONSENT_SHOWN = { allowed: "on", refused: "off", missing: "not asked" };
const BRANCH_PROBLEMS = {
  "no-remote": (repo) => `${repo}: this repo has no remote.`,
  unreachable: (repo) =>
    `${repo}: the remote could not be reached; showing the branches this copy already knows.`,
};

function usageError(message) {
  return Object.assign(new Error(message), { usage: true });
}

const listText = (list) => (list.length === 0 ? "none" : list.join(", "));
const asList = (value) => (Array.isArray(value) ? value : []);
const kitOf = (session) => effectiveKit(session.ws, session.payloadRoot);

function parseSwitch(word) {
  if (!SWITCH_WORDS.includes(word)) {
    throw usageError("This setting takes on or off");
  }
  return word;
}

function parseNames(word) {
  if (word.trim() === "none") return [];
  const names = word
    .split(",")
    .map((name) => name.trim())
    .filter(Boolean);
  if (!names.every((name) => PLAIN_NAME.test(name))) {
    throw usageError("Names are plain words, separated by commas");
  }
  return [...new Set(names)];
}

function parseBranch(word) {
  if (word === "none") return "";
  if (!isBranchName(word)) throw usageError(`${word} is not a branch name`);
  return word;
}

async function pickSwitch(env, title, current) {
  const value = await choose(env.tools, {
    title,
    current,
    rows: [
      { value: "on", label: "On" },
      { value: "off", label: "Off" },
    ],
  });
  return value === current ? null : value;
}

function savedBase(session, repo) {
  const pr = kitOf(session).rules?.git?.pr ?? {};
  const own = repo === null ? "" : (valueAt(pr, ["baseByRepo", repo]) ?? "");
  return { own, all: pr.base ?? "" };
}

function shownBase(session, repo) {
  const { own, all } = savedBase(session, repo);
  if (own !== "") return own;
  if (all !== "") return `${all} (all repos)`;
  const { fallback, unclear } = knownBranches(join(session.ws, repo));
  if (fallback === null) return "not asked yet";
  return unclear
    ? `not asked yet (${fallback} or another branch)`
    : `${fallback} (the remote's default)`;
}

async function typedBranch(env) {
  const word = (await reply(env.tools, "Branch name:")).trim();
  if (word === "") return null;
  if (isBranchName(word)) return word;
  env.io.out(`${word} is not a branch name; nothing was changed.`);
  return null;
}

async function pickBase(env, repo) {
  const session = env.open();
  const found = await findBaseBranches(join(session.ws, repo));
  if (found.problem !== null) {
    env.io.out(BRANCH_PROBLEMS[found.problem](repo));
  }
  const { own } = savedBase(session, repo);
  const rows = found.names.map((name) => ({
    value: name,
    label: name,
    detail: name === found.fallback ? "the remote's default" : "",
  }));
  rows.push({ value: TYPED, label: "Type a name" });
  if (own !== "") rows.push({ value: "", label: "Forget the saved branch" });
  const value = await choose(env.tools, {
    title: `Which branch should pull requests of ${repo} go into?`,
    rows,
    current: own || found.fallback,
  });
  return value === TYPED ? typedBranch(env) : value;
}

function saveValue(env, path, value, before) {
  changeReviewed(env.open, (session, config) => {
    before?.(session);
    saveKitValue(session, config, path, value);
  });
}

const BASE = {
  name: "pr-base",
  flag: "repo",
  title: (repo) =>
    repo === null ? "Pull request branch" : `Pull request branch of ${repo}`,
  targets: (session) => session.repos,
  show: shownBase,
  pick: pickBase,
  parse: parseBranch,
  save(env, repo, value) {
    const path =
      repo === null
        ? ["rules", "git", "pr", "base"]
        : ["rules", "git", "pr", "baseByRepo", repo];
    saveValue(env, path, value);
    return value === "" ? "not set" : value;
  },
};

function namesSetting(name, title, question) {
  return {
    name,
    title: () => title,
    show: (session) => listText(asList(kitOf(session).rules?.git?.pr?.[name])),
    async pick(env) {
      const word = (await reply(env.tools, question)).trim();
      if (word === "") return null;
      try {
        return parseNames(word);
      } catch (error) {
        if (!error.usage) throw error;
        env.io.out(`${error.message}; nothing was changed.`);
        return null;
      }
    },
    parse: parseNames,
    save(env, _target, value) {
      saveValue(env, ["rules", "git", "pr", name], value);
      return listText(value);
    },
  };
}

const notifyGate = (session) => kitOf(session).gates?.notify ?? {};

const forgetPluginSwitch = (kind) => (session) => {
  for (const record of session.manifest.pluginList()) {
    if (record.switches?.[kind] !== undefined) {
      markSwitch(session, record, kind, null);
    }
  }
};

function pingNote(session, value) {
  if (value !== "on") return null;
  const { command = "" } = notifyGate(session);
  if (command !== "") return `Pings run this command: ${command}`;
  const served = session.manifest
    .pluginList()
    .some((record) => record.contributions.provides?.notify !== undefined);
  return served
    ? null
    : "No ping plugin is installed yet, so nothing is sent: mca plugin add phone-notify";
}

const NOTIFY = {
  name: "notify",
  title: () => "Phone pings",
  show: (session) => (notifyGate(session).enabled === true ? "on" : "off"),
  async pick(env) {
    const session = env.open();
    const { command = "" } = notifyGate(session);
    if (command !== "") {
      env.io.out(`Switched on, pings run this command: ${command}`);
    }
    return pickSwitch(env, NOTIFY.title(), NOTIFY.show(session));
  },
  parse: parseSwitch,
  save(env, _target, value) {
    const path = ["gates", "notify", "enabled"];
    saveValue(env, path, value === "on", forgetPluginSwitch("notify"));
    const note = pingNote(env.open(), value);
    if (note !== null) env.io.out(note);
    return value;
  },
};

const PERMISSIONS = {
  name: "permissions",
  title: () => "Permissions (read and check commands)",
  show: (session) =>
    permissionsSetting(kitOf(session)) ?? "not answered (nothing is added)",
  pick: (env) =>
    pickSwitch(env, PERMISSIONS.title(), PERMISSIONS.show(env.open())),
  parse: parseSwitch,
  save(env, _target, value) {
    changeReviewed(env.open, (session) => {
      const { platform } = env.ctx;
      const analysis = setPermissions(session, value, { platform });
      env.report(session);
      if (value !== "on") return;
      for (const line of permissionNotes(kitOf(session), analysis)) {
        env.io.out(line);
      }
    });
    return value;
  },
};

const claudeOn = (session) =>
  kitOf(session).harnesses?.claude?.enabled === true;

const STATUSLINE = {
  name: "statusline",
  title: () => "Status line",
  targets: (session) => (claudeOn(session) ? [null] : []),
  show: (session) =>
    statusLineRecord(session.manifest)?.startsWith("node ") === true
      ? "on"
      : "off",
  pick: (env) =>
    pickSwitch(env, STATUSLINE.title(), STATUSLINE.show(env.open())),
  parse: parseSwitch,
  async save(env, _target, value) {
    const before = env.open();
    reviewedConfig(before);
    const { ctx, io } = env;
    const choice = await chooseStatusLine({
      flag: value,
      enabled: claudeOn(before),
      record: statusLineRecord(before.manifest),
      workspace: before.ws,
      engine: before.engineDir,
      env: ctx.env,
      homedir: before.homedir,
      platform: ctx.platform,
      managedDirs: ctx.pathOptions?.managedDirs,
      print: io.out,
    });
    if (choice === null) return null;
    changeReviewed(env.open, (session) => {
      session.options = {
        ...session.options,
        statusline: choice,
        env: ctx.env,
        platform: ctx.platform,
      };
      applyStatusLine(session);
      writeLock(session);
      env.report(session);
    });
    return choice === value ? value : null;
  },
};

const installedScripts = (session) =>
  GATED_SKILLS.filter((name) => session.manifest.thirdPartyGet(name));

const turnOnLine = (skill) =>
  `To turn on ${skill}'s helper scripts, run \`mca consent ${skill} allow\` in your own terminal, then \`mca update\`.`;

const consentOf = (session, skill) =>
  CONSENT_SHOWN[
    consentState(session.ws, skill, { engineDirs: [session.engineDir] })
  ];

const HELPERS = {
  name: "helpers",
  flag: "skill",
  title: (skill) =>
    skill === null ? "Helper scripts" : `Helper scripts of ${skill}`,
  targets: installedScripts,
  show: consentOf,
  async pick(env, skill) {
    env.io.out(PROGRAM_FACTS[skill]);
    return pickSwitch(env, HELPERS.title(skill), consentOf(env.open(), skill));
  },
  parse: parseSwitch,
  async save(env, skill, value) {
    const session = env.open();
    reviewedConfig(session);
    const names = skill === null ? installedScripts(session) : [skill];
    if (value === "on") {
      for (const name of names) env.io.out(turnOnLine(name));
      return null;
    }
    const context = {
      print: env.io.out,
      engineDirs: [session.engineDir],
      platform: env.ctx.platform,
    };
    for (const name of names) {
      recordProgramConsent(session.ws, name, { answer: "refused" }, context);
    }
    const catalog = loadCatalog(session.payloadRoot, kitOf(session), {
      trusted: true,
    });
    let failed;
    try {
      failed = await reconcilePrograms(session, {
        names,
        catalog,
        fetcher: env.fetcher(),
      });
    } finally {
      writeLock(session);
    }
    env.report(session);
    return failed.length === 0 ? value : null;
  },
};

const listedRepos = (session) => asList(kitOf(session).workspace?.repos);

const REPOS = {
  name: "repos",
  title: () => "Repos in this workspace",
  show(session) {
    const listed = listedRepos(session);
    const extra = session.repos.filter((name) => !listed.includes(name));
    const note = extra.length === 0 ? "" : ` (not listed: ${extra.join(", ")})`;
    return `${listText(listed)}${note}`;
  },
  async pick(env) {
    if (env.io.prompter === null) return null;
    const session = env.open();
    const listed = listedRepos(session);
    const names = [...new Set([...session.repos, ...listed])].sort();
    const rows = names.map((name) => ({
      label: name,
      detail: session.repos.includes(name) ? "" : "folder not found",
      ticked: listed.includes(name),
    }));
    const { cancelled, picked } = await env.io.prompter.list(rows, {
      title: "Tick the repos of this workspace",
    });
    return cancelled ? null : picked.map((row) => row.label);
  },
  parse(word, session) {
    const names = parseNames(word);
    const known = new Set([...session.repos, ...listedRepos(session)]);
    const unknown = names.filter((name) => !known.has(name));
    if (unknown.length > 0) {
      throw usageError(`Not a repo in this workspace: ${unknown.join(", ")}`);
    }
    return names;
  },
  save(env, _target, value) {
    changeReviewed(env.open, (session, config) => {
      saveKitValue(session, config, ["workspace", "repos"], value);
      const { platform } = env.ctx;
      const allowRules = syncAllowRules(session, { platform });
      if (allowRules === null) return;
      session.options = { ...session.options, allowRules, env: env.ctx.env };
      applyConfig(session);
      writeLock(session);
      env.report(session);
    });
    return listText(value);
  },
};

function parseAgents(word) {
  const count = /^\d{1,3}$/.test(word.trim()) ? Number(word) : NaN;
  if (!isAgentCount(count)) {
    throw usageError(
      `This setting takes a whole number from ${MIN_AGENTS} to ${MAX_AGENTS}`,
    );
  }
  return count;
}

const AGENTS = {
  name: "max-agents",
  title: () => "Agents at once in a swarm",
  show: (session) => String(agentLimit(kitOf(session)).max),
  async pick(env) {
    const current = agentLimit(kitOf(env.open())).max;
    const value = await choose(env.tools, {
      title: AGENTS.title(),
      current,
      rows: [
        ...[2, 3, 4, 6, 8].map((n) => ({ value: n, label: String(n) })),
        { value: TYPED, label: "Type a number" },
      ],
    });
    if (value !== TYPED) return value === current ? null : value;
    const word = (await reply(env.tools, "Number of agents:")).trim();
    if (word === "") return null;
    try {
      return parseAgents(word);
    } catch (error) {
      if (!error.usage) throw error;
      env.io.out(`${error.message}; nothing was changed.`);
      return null;
    }
  },
  parse: parseAgents,
  save(env, _target, value) {
    saveValue(env, ["rules", "workflow", "maxAgents"], value);
    return value;
  },
};

const SETTINGS = [
  BASE,
  namesSetting(
    "reviewers",
    "Pull request reviewers",
    "Reviewer logins, separated by commas (none clears, enter keeps):",
  ),
  namesSetting(
    "labels",
    "Pull request labels",
    "Labels, separated by commas (none clears, enter keeps):",
  ),
  NOTIFY,
  PERMISSIONS,
  STATUSLINE,
  HELPERS,
  REPOS,
  AGENTS,
];

const USAGE_LINE = `Usage: mca settings [<name> [<value>]] [--repo <name>] [--skill <name>]; names: ${SETTINGS.map((item) => item.name).join(", ")}`;

const targetsOf = (setting, session) => setting.targets?.(session) ?? [null];

async function save(env, setting, target, value) {
  const saved = await setting.save(env, target, value);
  if (saved === null) return;
  env.io.out(`Saved: ${setting.title(target)} = ${saved}`);
}

async function change(env, setting, target) {
  const value = await setting.pick(env, target);
  if (value !== null) await save(env, setting, target, value);
}

function menuRows(session) {
  return SETTINGS.flatMap((setting) =>
    targetsOf(setting, session).map((target) => ({
      value: `${setting.name} ${target ?? ""}`,
      label: setting.title(target),
      detail: setting.show(session, target),
      setting,
      target,
    })),
  );
}

async function menu(env) {
  let current;
  for (;;) {
    const session = env.open();
    reviewedConfig(session);
    const rows = menuRows(session);
    const value = await choose(env.tools, {
      title: "Settings: choose one to change it",
      rows: [...rows, { value: DONE, label: "Done" }],
      current,
    });
    const row = rows.find((item) => item.value === value);
    if (row === undefined) return 0;
    current = value;
    await change(env, row.setting, row.target);
  }
}

function namedTarget(setting, session, opts) {
  const given = TARGET_FLAGS.filter((flag) => opts[flag] !== undefined);
  const stray = given.find((flag) => flag !== setting.flag);
  if (stray !== undefined) {
    throw usageError(`--${stray} does not belong to ${setting.name}`);
  }
  if (given.length === 0) return null;
  const name = opts[setting.flag];
  if (!targetsOf(setting, session).includes(name)) {
    throw usageError(`Unknown ${setting.flag}: ${name}`);
  }
  return name;
}

async function pickTarget(env, setting, session) {
  const targets = targetsOf(setting, session);
  if (targets.length < 2) return targets[0];
  const value = await choose(env.tools, {
    title: setting.title(null),
    rows: targets.map((target) => ({ value: target, label: target })),
  });
  return value ?? undefined;
}

async function one(env, [name, word], opts) {
  const setting = SETTINGS.find((item) => item.name === name);
  if (setting === undefined) throw usageError(USAGE_LINE);
  const session = env.open();
  reviewedConfig(session);
  const named = namedTarget(setting, session, opts);
  if (targetsOf(setting, session).length === 0) {
    env.io.out(`${setting.title(null)}: nothing to set in this workspace.`);
    return 1;
  }
  if (word !== undefined) {
    await save(env, setting, named, setting.parse(word, session));
    return 0;
  }
  const target = named ?? (await pickTarget(env, setting, session));
  if (target !== undefined) await change(env, setting, target);
  return 0;
}

function reporter(io) {
  return (session) => {
    for (const { path, reason } of session.report.skipped) {
      io.out(`Skipped ${path}: ${reason}`);
    }
    for (const note of session.report.notices) io.out(`Note: ${note}`);
  };
}

export function commandSettings(opts, positionals, ctx, io, tools) {
  if (positionals.length > 2) throw usageError(USAGE_LINE);
  const env = {
    ctx,
    io,
    tools: { ctx, io },
    open: tools.open,
    fetcher: tools.fetcher,
    report: reporter(io),
  };
  return positionals.length === 0 ? menu(env) : one(env, positionals, opts);
}
