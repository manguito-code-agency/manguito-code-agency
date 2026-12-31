import { join, resolve } from "node:path";
import { setTimeout, clearTimeout } from "node:timers";
import { findBaseBranches } from "../installer/branches.mjs";
import { unansweredSkills } from "../installer/consent-ask.mjs";
import { collectBannerInfo } from "../installer/doctor.mjs";
import {
  createManifest,
  loadDefaults,
  permissionsSetting,
  readInitLock,
  readKitConfig,
} from "../installer/manifest.mjs";
import {
  PLUGIN_ALLOW_NOTE,
  pluginRules,
  pluginRunsUnasked,
} from "../installer/permissions.mjs";
import { changeReviewed, saveKitValue } from "../installer/settings-store.mjs";
import { chooseStatusLine } from "../installer/statusline.mjs";
import { isSealed } from "../installer/surface.mjs";
import { homeRelative } from "../output/banner.mjs";
import { select } from "../output/select.mjs";
import { cut } from "../output/text-width.mjs";
import { readConnectors } from "../../payload/core/lib/compiler/settings/connectors.mjs";
import { ensureHooksDir } from "../../payload/core/lib/hooks/queue.mjs";
import { createRegistry } from "../../payload/core/lib/plugins/registry.mjs";
import { PROGRAM_FACTS } from "../../payload/core/lib/state/program-consent.mjs";
import { cleanText } from "../../payload/core/lib/plugins/registry.mjs";
import { counted } from "../../payload/core/lib/printable.mjs";
import { requirementLabel } from "../../payload/core/lib/plugins/requires.mjs";
import { agentLimit } from "../../payload/core/lib/swarm/max.mjs";
import { settingText, summaryRows } from "./plugins.mjs";

const BRANCH_WAIT_MS = 4_000;
const PLUGIN_WAIT_MS = 8_000;
const PROPOSED_BASES = ["develop", "dev"];
const AGENT_CHOICES = [2, 3, 4, 6, 8];
const LATER = "asked at your first pull request";
const NO_PLUGIN_LIST = "list not reachable; add later: mca plugin";
const NO_PLUGINS = "none recommended here; add later: mca plugin";
const ON_ITS_OWN = "you will be asked after its details";
const OWN_RULES =
  "Antigravity keeps its own allow rules; see mca permissions show --antigravity";
const HELPERS_WARNING = "Yes to all turns these on:";
const NEEDS = {
  tool: (item) => `needs ${requirementLabel(item)}`,
  auth: (item) => `needs ${requirementLabel(item)}`,
  mcp: (item) => `you sign in to ${item.connector} afterwards`,
};
const ROW_VALUES = 6;
const WORD_ROOM = 40;
const SHORTENED = new Set(["Pull requests", "Plugins", "Note"]);
const HARNESS_FILES = { claude: ["CLAUDE.md", ".claude/"] };

const CHOICES = [
  {
    value: "all",
    label: "Yes to all",
    detail: "everything above",
    aliases: ["y", "yes", "a"],
  },
  { value: "parts", label: "Choose part by part", aliases: ["c", "choose"] },
  { value: "show", label: "Show every file and rule first", aliases: ["show"] },
  {
    value: "stop",
    label: "Stop, change nothing",
    aliases: ["n", "no", "stop"],
  },
];

const firstFew = (items) => items.slice(0, ROW_VALUES);

const moreThanShown = (items) => items.length - ROW_VALUES;

function nameList(names) {
  const listed = firstFew(names).join(", ");
  const more = moreThanShown(names);
  return more > 0 ? `${listed} and ${more} more` : listed;
}

const shortWords = (value) =>
  value
    .split(" ")
    .map((word) => cut(word, WORD_ROOM, "..."))
    .join(" ");

function shortRow(row) {
  if (!SHORTENED.has(row.label)) return row;
  const values = firstFew(row.values).map(shortWords);
  const more = moreThanShown(row.values);
  if (more > 0) values.push(`and ${more} more`);
  return { ...row, values };
}

function leftOutLines({ label, values, names = [] }, shown) {
  const whole = [
    ...values,
    ...names
      .filter(([, list]) => list.length > ROW_VALUES)
      .map(([head, list]) => `${head}: ${list.join(", ")}`),
  ];
  if (whole.every((value) => shown.values.includes(value))) return [];
  return [`${label}:`, ...whole.map((value) => `  ${value}`)];
}

function ask(ctx, question) {
  return select(question, {
    ...ctx.prompt,
    env: ctx.env,
    platform: ctx.platform,
    signals: ctx.signals,
  });
}

function within(promise, ms, stop) {
  let timer;
  const late = new Promise((done) => {
    timer = setTimeout(() => {
      stop();
      done(null);
    }, ms);
  });
  return Promise.race([promise, late]).finally(() => clearTimeout(timer));
}

function permissionsProposal({ ws, kit, flagged, analysis }, unasked) {
  const claude = kit.harnesses?.claude?.enabled === true;
  const items = new Set([
    ...analysis.items,
    ...pluginRules(analysis.catalog, unasked, analysis.platform),
  ]);
  const count = claude
    ? `${items.size} read and check commands run without asking in Claude Code`
    : OWN_RULES;
  const current = permissionsSetting(readKitConfig(ws) ?? {});
  const held = {
    on: count,
    off: "off, no commands are allowed ahead of time",
  };
  if (flagged !== null) {
    return {
      choice: { state: flagged, store: flagged, detail: true },
      text: held[flagged],
    };
  }
  if (current !== null) {
    return {
      choice: { state: current, store: null, detail: true },
      text: current === "on" && !claude ? count : `${current}, as already set`,
    };
  }
  return {
    choice: { state: "on", store: "on", detail: false },
    text: count,
    open: true,
  };
}

const STATUS_TEXT = {
  on: "on",
  off: "off",
  offered: "you have your own; it stays as it is",
};

async function statusProposal(params) {
  const notes = [];
  let open = false;
  const choice = await chooseStatusLine({
    ...params,
    ask: async () => {
      open = true;
      return false;
    },
    print: (line) => notes.push(line),
  });
  if (open) {
    return {
      choice: "on",
      text: "shows your session and weekly usage",
      notes: [],
      open,
    };
  }
  const text = choice === null ? notes[0] : STATUS_TEXT[choice];
  return { choice, text, notes };
}

async function branchPlan(ws, repo, pr) {
  const saved = pr.baseByRepo?.[repo] || pr.base;
  if (saved) return { repo, text: `${repo} to ${saved}` };
  const found = await findBaseBranches(join(ws, repo), {
    timeoutMs: BRANCH_WAIT_MS,
  });
  const usual =
    PROPOSED_BASES.find((name) => found.names.includes(name)) ?? found.fallback;
  if (found.problem === "no-remote")
    return { repo, text: `${repo}: no remote` };
  if (found.problem === "unreachable") {
    const known = found.unclear || usual === null;
    const text = known ? `${repo}: ${LATER}` : `${repo} to ${usual}`;
    return { repo, text: `${text} (remote not reached)` };
  }
  if (usual === null) return { repo, text: `${repo}: ${LATER}` };
  return {
    repo,
    text: `${repo} to ${usual}`,
    save: found.unclear ? usual : null,
    found,
  };
}

function shownRegistry(ctx, setup, signal) {
  const { ws, payloadRoot, kit, engine, version } = setup;
  const shipped = loadDefaults(payloadRoot).plugins.registry;
  const { inputs = {} } = readInitLock(ws, engine) ?? {};
  const own = readKitConfig(ws) !== null && isSealed(ws, inputs);
  const { org, topic } = own ? kit.plugins.registry : shipped;
  return createRegistry({
    org,
    topic,
    fetch: ctx.fetch,
    cacheDir: ensureHooksDir(ctx.env),
    now: ctx.now,
    kitVersion: version,
    signal,
  });
}

function pluginText(row, unasked) {
  const { manifest, forecast } = row;
  const notes = [
    ...(unasked.has(row.label) ? [PLUGIN_ALLOW_NOTE] : []),
    ...row.risks,
    ...(manifest.provides?.notify ? ["turns on phone pings"] : []),
    ...forecast.needs.map((item) => NEEDS[item.kind](item)),
    ...forecast.settings.map(settingText),
    ...(manifest.afterInstall ? ["runs its own setup"] : []),
  ];
  const license = row.license ?? "no license";
  const does = notes.length > 0 ? `: ${notes.join(", ")}` : "";
  return `${row.label} (${license})${does}`;
}

function connectorLine({ name, url, command, args = [] }) {
  return `    connector ${name}: ${url ?? [command, ...args].join(" ")}`;
}

function pluginDetail({ name, label, spec, manifest }, unasked, catalog) {
  const { connectors = [], hooks = [], repoWrites = [] } = manifest.contributes;
  return [
    `  ${name}  ${spec}`,
    ...connectors.map(connectorLine),
    ...hooks.map((hook) => `    hook ${hook.event}: ${hook.script}`),
    ...repoWrites.map((path) => `    writes ${path}`),
    ...pluginRules(
      catalog,
      unasked.filter((item) => item === label),
    ).map((rule) => `    runs without asking: ${rule}`),
  ];
}

async function listedPlugins(ctx, setup) {
  const stop = new globalThis.AbortController();
  try {
    return await within(
      summaryRows({
        ctx,
        workspace: setup.ws,
        kit: setup.kit,
        registry: shownRegistry(ctx, setup, stop.signal),
        given: setup.plugins.given,
        names: setup.plugins.names,
      }),
      PLUGIN_WAIT_MS,
      () => stop.abort(),
    );
  } catch (error) {
    if (typeof error.code !== "string") throw error;
    return null;
  }
}

function namedValues(names, rows, installed, unasked) {
  return names.map((name) => {
    const row = rows.get(cleanText(name, 60));
    if (installed.includes(row?.label ?? name)) {
      return `${cleanText(name, 60)}: already installed`;
    }
    return row
      ? pluginText(row, unasked)
      : `${cleanText(name, 60)}: ${ON_ITS_OWN}`;
  });
}

function recommendedValues(found, rows, installed, unasked) {
  const declined =
    found?.declined.filter((name) => !installed.includes(name)) ?? [];
  const names = [
    ["already installed", installed],
    ["left out, you said no before", declined],
  ].filter(([, list]) => list.length > 0);
  const listed =
    found === null
      ? [NO_PLUGIN_LIST]
      : [...rows.values()].map((row) => pluginText(row, unasked));
  const values = [
    ...listed,
    ...names.map(([head, list]) => `${head}: ${nameList(list)}`),
  ];
  return { values: values.length > 0 ? values : [NO_PLUGINS], names };
}

function unaskedNames({ ws, kit, flagged, analysis }, rows) {
  const state = flagged ?? permissionsSetting(readKitConfig(ws) ?? {}) ?? "on";
  if (state !== "on" || kit.harnesses?.claude?.enabled !== true) return [];
  return [...rows.values()]
    .map((row) => row.label)
    .filter((name) => pluginRunsUnasked(analysis.catalog, name));
}

async function pluginPlan(ctx, setup) {
  const { plugins, ws, engine } = setup;
  if (plugins.none) return { shown: new Map(), values: [], unasked: [] };
  const installed = createManifest(readInitLock(ws, engine))
    .pluginList()
    .map((record) => record.name);
  const found = await listedPlugins(ctx, setup);
  const shown = new Map(
    (found?.rows ?? [])
      .filter((row) => !installed.includes(row.label))
      .map((row) => [row.name, row]),
  );
  const unasked = unaskedNames(setup, shown);
  const told = new Set(unasked);
  const listed = plugins.named
    ? { values: namedValues(plugins.names, shown, installed, told) }
    : recommendedValues(found, shown, installed, told);
  return { shown, unasked, ...listed };
}

function skillsText(entries) {
  const authors = new Set(entries.map((entry) => entry.repo.split("/")[0]));
  const licenses = [...new Set(entries.map((entry) => entry.license))];
  return `${entries.length} from ${counted(authors.size, "author")}, ${licenses.join(" or ")}`;
}

function fileValues({ kit, engine }, plugins, { term, home }) {
  const extra = Object.entries(HARNESS_FILES)
    .filter(([id]) => kit.harnesses?.[id]?.enabled === true)
    .flatMap(([, files]) => files);
  const servers =
    readConnectors(kit).some((item) => item.enabled) ||
    [...(plugins.shown?.values() ?? [])].some(
      ({ manifest }) => manifest.contributes.connectors?.length > 0,
    );
  if (servers && kit.harnesses?.claude?.enabled === true) {
    extra.push(".mcp.json");
  }
  const here = ["AGENTS.md", ".agents/", ...extra].join(", ");
  return [
    `${here} in this folder`,
    `the kit itself in ${homeRelative(term, engine, home)}`,
  ];
}

function gatedSkills({ ws, engine, entries, owned, allowScripts }) {
  const gated = [
    ...entries.filter((entry) => entry.program?.length > 0),
    ...owned.map((name) => ({ name })),
  ].map((entry) => entry.name);
  return unansweredSkills(ws, gated, { engineDirs: [engine] }).filter(
    (name) => !allowScripts.includes(name),
  );
}

const helperValues = (names) =>
  names.length > 0
    ? [HELPERS_WARNING, ...names.map((name) => PROGRAM_FACTS[name])]
    : [];

async function propose(ctx, setup, term) {
  const { ws, engine, kit, payloadRoot, detection, entries } = setup;
  const statusline = await statusProposal(setup.statusLine);
  const pr = kit.rules?.git?.pr ?? {};
  const branches = await Promise.all(
    detection.repos.map((repo) => branchPlan(ws, repo, pr)),
  );
  const info = collectBannerInfo({
    workspace: ws,
    payloadRoot,
    kit,
    version: setup.version,
    enginePath: engine,
    thirdParty: 0,
  });
  const agents = agentLimit(kit).max;
  const scripts = gatedSkills(setup);
  const plugins = await pluginPlan(ctx, setup);
  const permissions = permissionsProposal(setup, plugins.unasked);
  const rows = [
    ["Team", [`${info.roles} roles, ${info.skills} kit skills`]],
    ["Extra skills", entries.length > 0 ? [skillsText(entries)] : []],
    ["Permissions", [permissions.text]],
    ["Status line", statusline.text ? [statusline.text] : []],
    ["Pull requests", branches.map((branch) => branch.text)],
    ["Agents", [`Up to ${agents} at once when you say "swarm it"`]],
    ["Helper scripts", helperValues(scripts)],
    ["Plugins", plugins.values, plugins.names],
    ["Files", fileValues(setup, plugins, { term, home: ctx.homedir })],
    ["Note", setup.notes],
  ]
    .filter(([, values]) => values.length > 0)
    .map(([label, values, names]) => ({ label, values, names }));
  const short = rows.map(shortRow);
  const rest = rows.flatMap((row, at) => leftOutLines(row, short[at]));
  return {
    rows: short,
    rest,
    permissions,
    statusline,
    branches,
    agents,
    plugins,
  };
}

function printDetails(io, setup, proposal) {
  const { permissions, statusline, plugins } = proposal;
  const lines = [
    ...setup.plan(permissions.choice, statusline.choice),
    ...statusline.notes,
  ];
  const shown = [...(plugins.shown?.values() ?? [])];
  if (shown.length > 0)
    lines.push(
      "Plugins to add:",
      ...shown.flatMap((row) =>
        pluginDetail(row, plugins.unasked, setup.analysis.catalog),
      ),
    );
  lines.push(...proposal.rest);
  for (const line of lines) io.out(line);
}

async function chooseHow(ctx, io, setup, proposal) {
  io.block({ title: "What setup will do", rows: proposal.rows });
  for (;;) {
    const choice = await ask(ctx, {
      title: "Set this up?",
      rows: CHOICES,
      current: "all",
    });
    if (choice !== "show") return choice;
    printDetails(io, setup, proposal);
  }
}

const YES_ROWS = [
  { value: "yes", label: "Yes", aliases: ["y"] },
  { value: "no", label: "No", aliases: ["n"] },
  { value: "rest", label: "Yes to all the rest", aliases: ["a"] },
  { value: "show", label: "Show the details first", aliases: ["show"] },
];

async function agreePart(ctx, io, { title, part, note, details }) {
  for (;;) {
    const choice = await ask(ctx, {
      title,
      part,
      note,
      rows: YES_ROWS,
      current: "yes",
    });
    if (choice === null) return null;
    if (choice === "rest") io.acceptAll();
    if (choice !== "show") return choice !== "no";
    io.out("");
    for (const line of details) io.out(line);
  }
}

const permissionsPart = (io, setup, { permissions }) => ({
  key: "permissions",
  usual: permissions.choice,
  open: () => permissions.open === true,
  run: async (ctx, part) => {
    const allowed = await agreePart(ctx, io, {
      part,
      title: "Run these commands without asking?",
      note: [`${permissions.text}.`],
      details: setup.permissionLines(),
    });
    if (allowed === null) return null;
    const state = allowed ? "on" : "off";
    return { state, store: state, detail: false };
  },
});

const statusLinePart = (io, setup, { statusline }) => ({
  key: "statusline",
  usual: statusline.choice,
  open: () => statusline.open === true,
  run: async (ctx, part) => {
    const details = [];
    let stopped = false;
    const choice = await chooseStatusLine({
      ...setup.statusLine,
      ask: async () => {
        const said = await agreePart(ctx, io, {
          part,
          title: "Show your usage in the status line?",
          note: [
            "Your session and weekly usage, at the bottom of Claude Code. It uses no network.",
          ],
          details,
        });
        stopped = said === null;
        return said === true;
      },
      print: (line) => details.push(line),
    });
    return stopped ? null : choice;
  },
});

const skillsPart = (io, { entries }) => ({
  key: "entries",
  usual: entries,
  open: () => entries.length > 0,
  run: async (ctx, part) => {
    const wanted = await agreePart(ctx, io, {
      part,
      title: `Install the ${counted(entries.length, "extra skill")}?`,
      note: [`${skillsText(entries)}. Each one is fetched from its author.`],
      details: entries.map(
        ({ name, repo, license }) => `  ${name}: ${repo}, ${license}`,
      ),
    });
    if (wanted === null) return null;
    return wanted ? entries : [];
  },
});

const branchPart = (branch) => ({
  key: "branches",
  usual: branch,
  open: () => Boolean(branch.save),
  run: async (ctx, part) => {
    const value = await ask(ctx, {
      part,
      title: `Where do pull requests of ${branch.repo} go?`,
      rows: [
        ...branch.found.names.map((name) => ({ value: name, label: name })),
        { value: "", label: "Ask me later" },
      ],
      current: branch.save,
    });
    return value === null ? null : { ...branch, save: value || null };
  },
});

const agentsPart = ({ agents }) => ({
  key: "agents",
  usual: agents,
  open: () => true,
  run: (ctx, part) =>
    ask(ctx, {
      part,
      title: "How many agents may run at once?",
      note: ['Used when you say "swarm it".'],
      rows: [...new Set([...AGENT_CHOICES, agents])]
        .sort((a, b) => a - b)
        .map((count) => ({ value: count, label: String(count) })),
      current: agents,
    }),
});

const helpersPart = (io, setup) => ({
  key: "helpers",
  usual: gatedSkills(setup),
  open: ({ entries = setup.entries }) =>
    gatedSkills({ ...setup, entries }).length > 0,
  run: async (ctx, part, { entries }) => {
    const names = gatedSkills({ ...setup, entries });
    const agreed = await agreePart(ctx, io, {
      part,
      title: "Turn on these helper scripts?",
      note: names.map((name) => PROGRAM_FACTS[name]),
      details: names.map((name) => PROGRAM_FACTS[name]),
    });
    if (agreed === null) return null;
    return agreed ? names : [];
  },
});

async function partByPart(ctx, io, setup, proposal) {
  const parts = [
    permissionsPart(io, setup, proposal),
    statusLinePart(io, setup, proposal),
    skillsPart(io, setup),
    ...proposal.branches.map(branchPart),
    agentsPart(proposal),
    helpersPart(io, setup),
  ];
  const answers = { branches: [] };
  let step = 0;
  for (const { key, usual, open: isOpen, run } of parts) {
    const open = isOpen(answers);
    if (open) step += 1;
    const total = parts.filter((part) => part.open(answers)).length;
    const value =
      open && !io.acceptedAll()
        ? await run(ctx, `Step ${step} of ${total}:`, answers)
        : usual;
    if (value === null && open) return null;
    if (key === "branches") answers.branches.push(value);
    else answers[key] = value;
  }
  return answers;
}

function proposed(setup, proposal) {
  return {
    permissions: proposal.permissions.choice,
    statusline: proposal.statusline.choice,
    entries: setup.entries,
    branches: proposal.branches,
    agents: proposal.agents,
    helpers: gatedSkills(setup),
  };
}

export async function chooseSetup(ctx, io, setup) {
  const proposal = await propose(ctx, setup, io.term);
  const how = await chooseHow(ctx, io, setup, proposal);
  if (how !== "all" && how !== "parts") return null;
  if (how === "all") io.acceptAll();
  const answers =
    how === "all"
      ? proposed(setup, proposal)
      : await partByPart(ctx, io, setup, proposal);
  if (answers === null) return null;
  if (how === "all" && proposal.statusline.choice !== null) {
    for (const line of proposal.statusline.notes) io.out(line);
  }
  return {
    ...answers,
    shown: proposal.plugins.shown,
    agents: answers.agents === proposal.agents ? null : answers.agents,
  };
}

export function saveSetup(open, { branches, agents }) {
  const values = [
    ...branches
      .filter((branch) => branch.save)
      .map(({ repo, save }) => [
        ["rules", "git", "pr", "baseByRepo", repo],
        save,
      ]),
    ...(agents === null ? [] : [[["rules", "workflow", "maxAgents"], agents]]),
  ];
  for (const [path, value] of values) {
    changeReviewed(open, (session, config) => {
      saveKitValue(session, config, path, value);
    });
  }
}

export function readyBlock(facts) {
  const { workspace, engine, harnesses, onPath, later, todo } = facts;
  const shim = join(resolve(engine), "current", "bin", "mca.mjs");
  const apps = harnesses.length > 0 ? harnesses.join(" or ") : "your agent";
  return {
    title: "Ready",
    rows: [
      { label: "Next", values: [`open ${apps} in ${workspace}`] },
      ...(todo.length > 0 ? [{ label: "Then", values: todo }] : []),
      {
        label: "Later",
        values: [
          "mca plugin: add or remove plugins",
          "mca settings: change any answer",
          "mca doctor: check the install",
        ],
      },
      ...(onPath && later
        ? [
            {
              label: "Note",
              values: ["mca works in new terminals, not in this one yet"],
            },
          ]
        : []),
    ],
    hint: onPath
      ? null
      : `mca is not on your PATH. Where you read "mca <command>", type: node "${shim}" <command>`,
  };
}
