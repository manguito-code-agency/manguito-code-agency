import { spawnSync } from "node:child_process";
import {
  accessSync,
  chmodSync,
  constants,
  existsSync,
  lstatSync,
  mkdirSync,
  readFileSync,
  realpathSync,
  renameSync,
  rmdirSync,
  rmSync,
  statSync,
  writeFileSync,
} from "node:fs";
import { basename, dirname, isAbsolute, join, resolve } from "node:path";
import { pluginConfigPath } from "../../payload/core/lib/plugins/config-store.mjs";
import { defaultEngineDir } from "../../payload/core/lib/workspace-trust.mjs";

const NAMES = ["mca", "mca-kit"];
const MARK = "mca launcher (manguito-code-agency)";
const BEGIN = "# >>> mca (manguito-code-agency) >>>";
const JOINED = " (added a line end)";
const END = "# <<< mca (manguito-code-agency) <<<";
const POSIX_LINE = 'export PATH="$PATH:$HOME/.local/bin"';
const MAX_LAUNCHER_BYTES = 4096;
const QUESTION = "Add mca to your PATH, so you can type it in any folder?";
const WINDOWS_NAMES = [".com", ".exe", ".bat", ".cmd", ".ps1", ""];
const KINDS = ["String", "ExpandString"];

const READ_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment')",
  "$value = $key.GetValue('Path', $null, 'DoNotExpandEnvironmentNames')",
  "if ($null -eq $value) { 'none' } else { $key.GetValueKind('Path').ToString(); [Convert]::ToBase64String([Text.Encoding]::UTF8.GetBytes([string]$value)) }",
].join("\n");

const WRITE_SCRIPT = [
  "$ErrorActionPreference = 'Stop'",
  "$key = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)",
  "$key.SetValue('Path', [string]$env:MCA_PATH_VALUE, [Microsoft.Win32.RegistryValueKind]$env:MCA_PATH_KIND)",
  "[Environment]::SetEnvironmentVariable('MCA_PATH_SIGNAL', '1', 'User')",
  "[Environment]::SetEnvironmentVariable('MCA_PATH_SIGNAL', $null, 'User')",
].join("\n");

export function userPathRegistry(env, spawn = spawnSync) {
  const program = join(
    env.SystemRoot ?? "C:\\Windows",
    "System32",
    "WindowsPowerShell",
    "v1.0",
    "powershell.exe",
  );
  const powershell = (script, extra = {}) => {
    const done = spawn(
      program,
      ["-NoProfile", "-NonInteractive", "-Command", script],
      { env: { ...env, ...extra }, encoding: "utf8", windowsHide: true },
    );
    if (done.status !== 0) throw new Error("PowerShell could not do that");
    return done.stdout.trim().split(/\r?\n/);
  };
  return {
    read() {
      const [kind, encoded = ""] = powershell(READ_SCRIPT);
      if (kind === "none") return { value: "", kind: "ExpandString" };
      return { value: Buffer.from(encoded, "base64").toString("utf8"), kind };
    },
    write({ value, kind }) {
      powershell(WRITE_SCRIPT, {
        MCA_PATH_VALUE: value,
        MCA_PATH_KIND: kind,
      });
    },
  };
}

export function pathHost({ env, homedir, platform, registry }) {
  const windows = (platform ?? process.platform) === "win32";
  const local = isAbsolute(env.LOCALAPPDATA ?? "")
    ? env.LOCALAPPDATA
    : join(homedir, "AppData", "Local");
  return {
    env,
    homedir,
    windows,
    binDir: windows
      ? join(local, "mca", "bin")
      : join(homedir, ".local", "bin"),
    stateFile: join(
      dirname(
        pluginConfigPath("state", {
          env,
          homedir,
          platform: windows ? "win32" : "linux",
        }),
      ),
      ".path-command.json",
    ),
    registry: windows ? (registry ?? userPathRegistry(env)) : null,
  };
}

const lstat = (path) => lstatSync(path, { throwIfNoEntry: false });

function real(path) {
  try {
    return realpathSync(path);
  } catch {
    return resolve(path);
  }
}

function tilde(host, path) {
  if (host.windows || !path.startsWith(`${host.homedir}/`)) return path;
  return `~${path.slice(host.homedir.length)}`;
}

const runLine = (engine) =>
  `Run it as: node "${join(engine, "current", "bin", "mca.mjs")}" <command>`;

function readState(host) {
  try {
    const parsed = JSON.parse(readFileSync(host.stateFile, "utf8"));
    return parsed !== null && typeof parsed === "object" ? parsed : {};
  } catch {
    return {};
  }
}

function writeState(host, next) {
  const kept = Object.fromEntries(
    Object.entries(next).filter(([, value]) =>
      Array.isArray(value) ? value.length > 0 : Boolean(value),
    ),
  );
  if (JSON.stringify(kept) === JSON.stringify(readState(host))) return;
  try {
    if (Object.keys(kept).length === 0) {
      rmSync(host.stateFile, { force: true });
      return;
    }
    mkdirSync(dirname(host.stateFile), { recursive: true, mode: 0o700 });
    writeFileSync(host.stateFile, `${JSON.stringify(kept)}\n`, { mode: 0o600 });
  } catch {
    return;
  }
}

const shQuoted = (text) => `'${text.replaceAll("'", "'\\''")}'`;

function shLauncher(engine, pinned) {
  return [
    "#!/bin/sh",
    `# ${MARK}`,
    `engine=${shQuoted(engine)}`,
    'if [ ! -f "$engine/current/bin/mca.mjs" ]; then',
    '  echo "mca: the kit is no longer at $engine; run its setup again, or delete $0" >&2',
    "  exit 1",
    "fi",
    "if ! command -v node >/dev/null 2>&1; then",
    '  echo "mca: Node.js was not found; install Node.js 22 or newer from https://nodejs.org" >&2',
    "  exit 1",
    "fi",
    ...(pinned
      ? [
          'MCA_ENGINE_HOME="${MCA_ENGINE_HOME:-$engine}"',
          "export MCA_ENGINE_HOME",
        ]
      : []),
    'exec node "$engine/current/bin/mca.mjs" "$@"',
    "",
  ].join("\n");
}

function cmdLauncher(engine, pinned) {
  return [
    "@echo off",
    `rem ${MARK}`,
    "setlocal DisableDelayedExpansion",
    `set "MCA_KIT_ENGINE=${engine}"`,
    'if not exist "%MCA_KIT_ENGINE%\\current\\bin\\mca.mjs" goto noengine',
    'set "MCA_KIT_NODE="',
    'set "MCA_KIT_PATH=%PATH:"=%"',
    'for %%D in ("%MCA_KIT_PATH:;=" "%") do call :findnode "%%~D"',
    "if not defined MCA_KIT_NODE goto nonode",
    ...(pinned
      ? [
          'if not defined MCA_ENGINE_HOME set "MCA_ENGINE_HOME=%MCA_KIT_ENGINE%"',
        ]
      : []),
    '"%MCA_KIT_NODE%" "%MCA_KIT_ENGINE%\\current\\bin\\mca.mjs" %* & call exit /b %%errorlevel%%',
    ":noengine",
    "echo mca: the kit is no longer at its folder; run its setup again, or delete this file 1>&2",
    "exit /b 1",
    ":nonode",
    "echo mca: Node.js was not found; install Node.js 22 or newer from https://nodejs.org 1>&2",
    "exit /b 1",
    ":findnode",
    "if defined MCA_KIT_NODE exit /b",
    'set "MCA_KIT_DIR=%~1"',
    "if not defined MCA_KIT_DIR exit /b",
    'if not "%MCA_KIT_DIR:~1,1%"==":" if not "%MCA_KIT_DIR:~0,2%"=="\\\\" exit /b',
    'if exist "%MCA_KIT_DIR%\\node.cmd" set "MCA_KIT_NODE=%MCA_KIT_DIR%\\node.cmd"',
    'if exist "%MCA_KIT_DIR%\\node.exe" set "MCA_KIT_NODE=%MCA_KIT_DIR%\\node.exe"',
    "exit /b",
    "",
  ].join("\r\n");
}

function underProfile(host, engine) {
  if (!engine.startsWith(host.homedir)) return engine;
  return `%USERPROFILE%${engine.slice(host.homedir.length)}`;
}

function launcherFiles(host, name, engine) {
  const pinned = resolve(engine) !== defaultEngineDir(host.homedir);
  const script = join(host.binDir, name);
  if (!host.windows) {
    return [{ path: script, text: shLauncher(engine, pinned) }];
  }
  return [
    {
      path: `${script}.cmd`,
      text: cmdLauncher(underProfile(host, engine), pinned),
    },
    { path: script, text: shLauncher(engine.replaceAll("\\", "/"), pinned) },
  ];
}

function unsafeEngine(host, engine) {
  if (/[\r\n]/.test(engine)) return true;
  if (!host.windows) return false;
  return (
    /[%&"]/.test(engine) || /[^\x20-\x7e]/.test(underProfile(host, engine))
  );
}

function launcherText(path) {
  try {
    const stat = lstat(path);
    if (!stat?.isFile() || stat.size > MAX_LAUNCHER_BYTES) return "";
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function launcherEngine(host, path) {
  const text = launcherText(path);
  if (!text.includes(MARK)) return null;
  const sh = text.match(/^engine='(.*)'$/m);
  if (sh !== null) return sh[1].replaceAll("'\\''", "'");
  const cmd = text.match(/^set "MCA_KIT_ENGINE=(.*)"\r?$/m);
  return cmd?.[1].replace("%USERPROFILE%", () => host.homedir) ?? null;
}

export function kitLaunchers(host, engine) {
  const wanted = engine === undefined ? null : real(engine);
  return NAMES.flatMap((name) => {
    const base = join(host.binDir, name);
    const paths = host.windows ? [`${base}.cmd`, base] : [base];
    return paths.flatMap((path) => {
      const target = launcherEngine(host, path);
      if (target === null) return [];
      if (wanted !== null && real(target) !== wanted) return [];
      return [{ name, path, engine: target }];
    });
  });
}

const works = (launcher) =>
  existsSync(join(launcher.engine, "current", "bin", "mca.mjs"));

function searchPath(host) {
  const value = host.env.PATH ?? host.env.Path ?? "";
  return value
    .split(host.windows ? ";" : ":")
    .filter((dir) => isAbsolute(dir))
    .filter((dir) => {
      const folded = dir.replaceAll("\\", "/").replace(/\/+$/, "");
      return !/\/_npx\/|\/node_modules\/\.bin$/.test(folded);
    });
}

function runnable(host, path) {
  try {
    const stat = statSync(path, { throwIfNoEntry: false });
    return Boolean(stat?.isFile() && (host.windows || stat.mode & 0o111));
  } catch {
    return false;
  }
}

function otherPrograms(host, name) {
  const files = host.windows
    ? WINDOWS_NAMES.map((end) => `${name}${end}`)
    : [name];
  const onPath = searchPath(host).flatMap((dir) =>
    files.map((file) => join(dir, file)).filter((path) => runnable(host, path)),
  );
  const inOurPlace = files
    .map((file) => join(host.binDir, file))
    .filter((path) => lstat(path) !== undefined);
  const found = [...onPath, ...inOurPlace].filter(
    (path) => launcherEngine(host, path) === null,
  );
  return [...new Map(found.map((path) => [real(path), path])).values()];
}

function writeBeside(path, data, mode) {
  const temp = join(dirname(path), `.${basename(path)}.mca-${process.pid}`);
  try {
    writeFileSync(temp, data, { flag: "wx", mode });
    chmodSync(temp, mode);
    renameSync(temp, path);
  } finally {
    rmSync(temp, { force: true });
  }
}

function writeLauncher({ path, text }) {
  if (lstat(path) === undefined) {
    writeFileSync(path, text, { flag: "wx", mode: 0o755 });
    chmodSync(path, 0o755);
    return true;
  }
  if (readFileSync(path, "utf8") === text) return false;
  writeBeside(path, text, 0o755);
  return true;
}

function editable(path) {
  const target = realpathSync(path);
  const { mode } = statSync(target);
  if (!(mode & 0o200)) throw new Error("read only");
  accessSync(target, constants.W_OK);
  return { target, mode: mode & 0o7777 };
}

const blockLines = {
  sh: [
    'case ":$PATH:" in *":$HOME/.local/bin:"*) ;; *) PATH="$PATH:$HOME/.local/bin"; export PATH ;; esac',
  ],
  fish: [
    'if not contains -- "$HOME/.local/bin" $PATH',
    '    set -gx PATH $PATH "$HOME/.local/bin"',
    "end",
  ],
};

function addBlock(path, lines) {
  const exists = lstat(path) !== undefined;
  const file = exists ? editable(path) : null;
  const text = exists ? readFileSync(file.target, "latin1") : "";
  if (text.includes(BEGIN)) return "kept";
  const eol = text.includes("\r\n") ? "\r\n" : "\n";
  const joined = text !== "" && !text.endsWith("\n");
  const block = [joined ? `${BEGIN}${JOINED}` : BEGIN, ...lines, END];
  const next = `${text}${joined ? eol : ""}${block.join(eol)}${eol}`;
  if (exists) {
    writeBeside(file.target, Buffer.from(next, "latin1"), file.mode);
    return "added";
  }
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, next, { flag: "wx" });
  return "created";
}

function withoutBlock(text) {
  const marker = text.indexOf(END);
  const start = marker === -1 ? -1 : text.lastIndexOf(BEGIN, marker);
  if (start === -1) return text;
  const tail = text.slice(marker + END.length).replace(/^\r?\n/, "");
  const head = text.slice(0, start);
  const joined = text.startsWith(`${BEGIN}${JOINED}`, start) && tail === "";
  return withoutBlock(`${joined ? head.replace(/\r?\n$/, "") : head}${tail}`);
}

function removeBlock(path, created) {
  if (!existsSync(path)) return false;
  const text = readFileSync(path, "latin1");
  const next = withoutBlock(text);
  if (next === text) return false;
  const { target, mode } = editable(path);
  if (next === "" && created && !lstat(path).isSymbolicLink()) rmSync(path);
  else writeBeside(target, Buffer.from(next, "latin1"), mode);
  return true;
}

function homeFolder(host, name, fallback) {
  const value = host.env[name];
  return value ? resolve(host.homedir, value) : fallback;
}

const zshFile = (host) =>
  join(homeFolder(host, "ZDOTDIR", host.homedir), ".zshrc");

const fishFile = (host) =>
  join(
    homeFolder(host, "XDG_CONFIG_HOME", join(host.homedir, ".config")),
    "fish",
    "conf.d",
    "mca.fish",
  );

const LOGIN_FILES = [".bash_profile", ".bash_login", ".profile"];

function loginFile(host) {
  const paths = LOGIN_FILES.map((name) => join(host.homedir, name));
  return paths.find((path) => lstat(path) !== undefined) ?? paths.at(-1);
}

const SHELLS = {
  zsh: (host) => ({ files: [zshFile(host)], lines: blockLines.sh }),
  bash: (host) => ({
    files: [join(host.homedir, ".bashrc"), loginFile(host)],
    lines: blockLines.sh,
  }),
  fish: (host) => ({ files: [fishFile(host)], lines: blockLines.fish }),
};

function shellOf(host) {
  const name = basename(host.env.SHELL ?? "");
  return Object.hasOwn(SHELLS, name) ? SHELLS[name](host) : null;
}

const onPosixPath = (host) =>
  searchPath(host).some((dir) => real(dir) === real(host.binDir));

export function waitsForNewTerminal(host) {
  if (kitLaunchers(host).length === 0 || onPosixPath(host)) return false;
  const { files = [], addedPath } = readState(host);
  return host.windows ? addedPath === true : files.length > 0;
}

function addPosixPath(host) {
  if (onPosixPath(host)) return [];
  const shell = shellOf(host);
  if (shell === null) {
    return [
      `${tilde(host, host.binDir)} is not on your PATH. Add this line to your shell's start file: ${POSIX_LINE}`,
    ];
  }
  const state = readState(host);
  const files = new Set(state.files);
  const created = new Set(state.created);
  const out = [];
  let failed = false;
  for (const path of shell.files) {
    try {
      const done = addBlock(path, shell.lines);
      files.add(path);
      if (done === "created") created.add(path);
      if (done !== "kept") {
        out.push(`Added a few marked lines for mca to ${tilde(host, path)}`);
      }
    } catch {
      failed = true;
      out.push(
        `${tilde(host, path)} could not be changed. Add this to it yourself: ${shell.lines.join("; ")}`,
      );
    }
  }
  writeState(host, { ...state, files: [...files], created: [...created] });
  if (out.length > 0 && !failed) {
    out.push(`For this terminal, run: ${POSIX_LINE}`);
  }
  return out;
}

function expanded(host, entry) {
  const lower = Object.fromEntries(
    Object.entries(host.env).map(([key, value]) => [key.toLowerCase(), value]),
  );
  return entry
    .replace(/%([^%]+)%/g, (all, name) => lower[name.toLowerCase()] ?? all)
    .replaceAll("/", "\\")
    .replace(/\\+$/, "")
    .toLowerCase();
}

const isBinEntry = (host, entry) =>
  entry !== "" && expanded(host, entry) === expanded(host, host.binDir);

function readUserPath(host) {
  const current = host.registry.read();
  if (!KINDS.includes(current.kind)) throw new Error("unknown kind");
  return current;
}

function addWindowsPath(host) {
  try {
    const { value, kind } = readUserPath(host);
    if (value.split(";").some((entry) => isBinEntry(host, entry))) return [];
    const closed = value.endsWith(";");
    const next =
      value === "" || closed
        ? `${value}${host.binDir}${closed ? ";" : ""}`
        : `${value};${host.binDir}`;
    host.registry.write({ value: next, kind });
    writeState(host, { ...readState(host), addedPath: true });
    return [`Added ${host.binDir} to your user PATH`];
  } catch {
    return [
      `Your user PATH could not be changed. Add this folder to it yourself: ${host.binDir}`,
    ];
  }
}

function removeWindowsPath(host) {
  if (readState(host).addedPath !== true) return [];
  try {
    const { value, kind } = readUserPath(host);
    const next = value
      .split(";")
      .filter((entry) => !isBinEntry(host, entry))
      .join(";");
    if (next === value) return [];
    host.registry.write({ value: next, kind });
    return [`Removed ${host.binDir} from your user PATH`];
  } catch {
    return [
      `Your user PATH could not be changed. Remove this folder from it yourself: ${host.binDir}`,
    ];
  }
}

const installedName = (host) => kitLaunchers(host)[0]?.name ?? null;

export function addPathCommand(host, { engine, name }) {
  if (unsafeEngine(host, engine)) {
    return {
      ok: false,
      lines: [
        `The kit's folder has a character a launcher cannot hold, so ${name} was not added.`,
        runLine(engine),
      ],
    };
  }
  const taken = otherPrograms(host, name);
  if (taken.length > 0 && installedName(host) !== name) {
    return {
      ok: false,
      lines: [
        `Another program named ${name} is here: ${taken[0]}. Nothing was added.`,
        runLine(engine),
      ],
    };
  }
  const lines = [];
  try {
    mkdirSync(host.binDir, { recursive: true });
    for (const file of launcherFiles(host, name, engine)) {
      const occupied =
        lstat(file.path) !== undefined &&
        launcherEngine(host, file.path) === null;
      if (occupied) throw new Error(`${file.path} is not the kit's`);
      if (writeLauncher(file)) lines.push(`Added ${tilde(host, file.path)}`);
    }
  } catch {
    return {
      ok: false,
      lines: [
        `${name} could not be written to ${host.binDir}.`,
        runLine(engine),
      ],
    };
  }
  lines.push(...(host.windows ? addWindowsPath(host) : addPosixPath(host)));
  writeState(host, { ...readState(host), declined: false });
  if (taken.length > 0) {
    lines.push(
      `Note: another program named ${name} is also here: ${taken[0]}. The one found first on your PATH runs.`,
    );
  }
  if (lines.length > 0) {
    lines.push(`Open a new terminal, then type: ${name} status`);
  }
  return { ok: true, lines };
}

function candidateFiles(host, state) {
  return new Set([
    zshFile(host),
    join(host.homedir, ".zshrc"),
    join(host.homedir, ".bashrc"),
    ...LOGIN_FILES.map((name) => join(host.homedir, name)),
    fishFile(host),
    ...(state.files ?? []),
  ]);
}

function removeShellBlocks(host) {
  const state = readState(host);
  const created = new Set([...(state.created ?? []), fishFile(host)]);
  return [...candidateFiles(host, state)].flatMap((path) => {
    try {
      return removeBlock(path, created.has(path))
        ? [`Removed the mca block from ${tilde(host, path)}`]
        : [];
    } catch {
      return [
        `${tilde(host, path)} could not be changed. Remove the marked mca lines from it yourself.`,
      ];
    }
  });
}

function removeEmptyFolders(folders) {
  for (const folder of folders) {
    try {
      rmdirSync(folder);
    } catch {
      return;
    }
  }
}

export function removePathCommand(host, launchers) {
  const lines = launchers.flatMap(({ path }) => {
    try {
      rmSync(path, { force: true });
      return [`Removed ${tilde(host, path)}`];
    } catch {
      return [`${tilde(host, path)} could not be removed; delete it yourself.`];
    }
  });
  if (kitLaunchers(host).length > 0) return lines;
  if (host.windows) {
    lines.push(...removeWindowsPath(host));
    removeEmptyFolders([host.binDir, dirname(host.binDir)]);
  } else {
    lines.push(...removeShellBlocks(host));
  }
  const { declined } = readState(host);
  writeState(host, { declined });
  return lines;
}

export function pathCommandOff(host) {
  const lines = removePathCommand(host, kitLaunchers(host));
  writeState(host, { ...readState(host), declined: true });
  return lines.length > 0 ? lines : ["mca is not on your PATH from this kit."];
}

export function pathCommandStatus(host) {
  const launchers = kitLaunchers(host);
  if (launchers.length === 0) {
    return ["mca is not on your PATH from this kit. To add it: path on"];
  }
  const [{ name, path, engine }] = launchers;
  const others = otherPrograms(host, name);
  return [
    `${name}: ${tilde(host, path)} runs the kit at ${engine}`,
    ...(works(launchers[0]) ? [] : ["That folder no longer holds the kit."]),
    ...others.map((other) => `Another program named ${name}: ${other}`),
  ];
}

function folderDetail(host) {
  const launcher = `adds ${tilde(host, join(host.binDir, "mca"))}`;
  if (host.windows) return "adds mca to your user PATH";
  if (onPosixPath(host)) {
    return `${launcher}; your shell files stay as they are`;
  }
  const files = shellOf(host)?.files.map((path) => tilde(host, path));
  return files
    ? `${launcher} and a few marked lines in ${files.join(" and ")}`
    : `${launcher}; you add one line to your shell`;
}

async function pickName(host, { choose, print }) {
  const taken = otherPrograms(host, NAMES[0]);
  if (taken.length === 0) return NAMES[0];
  print(`Another program named mca is already here: ${taken[0]}`);
  const spare = NAMES[1];
  const rows = [
    ...(otherPrograms(host, spare).length === 0
      ? [{ value: spare, label: `Use ${spare}`, detail: `you type ${spare}` }]
      : []),
    { value: "skip", label: "Skip", detail: "change nothing" },
  ];
  return choose({ title: "Which name should the kit use?", rows });
}

async function askName(host, tools) {
  const answer = await tools.choose({
    title: QUESTION,
    rows: [
      {
        value: "yes",
        label: "Yes",
        detail: folderDetail(host),
        aliases: ["y"],
      },
      { value: "no", label: "No", aliases: ["n"] },
    ],
  });
  if (answer === null) return null;
  const name = answer === "yes" ? await pickName(host, tools) : "skip";
  if (name !== "skip") return name;
  writeState(host, { ...readState(host), declined: true });
  return null;
}

const BOX_ROWS = [
  { prefix: "Added ", label: "Added" },
  { prefix: "For this terminal, run: ", label: "Here, run", whole: true },
  { prefix: "Open a new terminal, then type: ", label: "New terminal" },
  { prefix: "Note: ", label: "Note" },
];

export function pathRows(lines) {
  const rows = [];
  for (const line of lines) {
    const known = BOX_ROWS.find(({ prefix }) => line.startsWith(prefix));
    if (known === undefined) return null;
    const { prefix, label, whole } = known;
    const value = line.slice(prefix.length);
    if (rows.at(-1)?.label === label) rows.at(-1).values.push(value);
    else rows.push({ label, whole, values: [value] });
  }
  return rows;
}

const printedBy = (print) => (lines) => {
  for (const line of lines) print(line);
};

export async function turnPathOn(
  host,
  { engine, choose, print, report = printedBy(print) },
) {
  const name =
    installedName(host) ??
    (choose ? await pickName(host, { choose, print }) : NAMES[0]);
  if (name === null || name === "skip") return false;
  const { ok, lines } = addPathCommand(host, { engine, name });
  if (lines.length > 0) report(lines);
  if (ok && lines.length === 0) print(`${name} is already set up.`);
  return ok;
}

export async function offerPathCommand(
  host,
  { engine, choose, print, report = printedBy(print) },
) {
  const launchers = kitLaunchers(host);
  const working = launchers.find(works);
  if (working !== undefined) {
    for (const other of otherPrograms(host, working.name)) {
      print(`Note: another program named ${working.name} is here: ${other}`);
    }
    if (real(working.engine) !== real(engine)) {
      print(
        `${working.name} on your PATH runs the kit at ${working.engine}. To use this one: node "${join(engine, "current", "bin", "mca.mjs")}" path on`,
      );
    }
    return;
  }
  if (readState(host).declined === true) return;
  const name = await askName(host, { choose, print });
  if (name === null) return;
  const { lines } = addPathCommand(host, { engine, name });
  if (lines.length > 0) report(lines);
}
