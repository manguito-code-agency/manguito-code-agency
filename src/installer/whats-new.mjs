const RELEASES = [
  {
    version: "0.2.4",
    lines: [
      "the kit CLI, its commands and its environment names are now mca (mca.mjs, mca-* skills and generated files, MCA_* variables); restart open agent sessions after mca upgrade",
      "skills are on their latest versions; design-taste-frontend 2.5.1 replaces the old v1 and five Emil Kowalski design skills are offered",
      "impeccable and design-taste-frontend run their helper scripts only after you allow them, asked once per skill by mca init and mca update (--allow-scripts <skill,...>, or mca.mjs consent <skill>)",
      "impeccable's helper agents run as the kit's own roles",
      "the guard also covers csh and tcsh functions, su, runuser and script, protects the gated skill folders and .agents/state, and asks before a consent change",
    ],
    offers: [],
  },
  {
    version: "0.3.0",
    lines: [
      "four new read-only roles (accessibility-auditor, seo-specialist, copywriter, researcher); planner starts explorer and researcher, ui-design-specialist starts copywriter and loads mca-accessibility",
      "eight more third-party skills are offered where their stack is found (accessibility, kb-mobile-accessibility, ux-copy, copywriting, copy-editing, seo-audit, schema, seo); mca-accessibility audits against WCAG 2.2 AA",
      "plugins add roles, skills and connections from their own repositories: mca plugins lists them; in a terminal mca init and mca update offer them in a checkbox list, as they do skills",
      "behaviour change: mca init and mca update --yes, also through install.sh, now install the recommended plugins of the official organization only; --no-plugins skips them",
      "the kit moved to github.com/manguito-code-agency/manguito-code-agency; old install lines still redirect there",
      "permissions on now also allows WebFetch, so web pages open without a question; delete that line from .claude/settings.json to be asked again (SECURITY.md)",
      "reports export to PDF (mca.mjs report pdf) and screens are captured as images (mca.mjs capture)",
      "lanes: a builder can work in a scratch clone and land its changes in your checkout (mca.mjs lane)",
      "the guard reads many more command forms, so some everyday commands now ask (SECURITY.md)",
      "every helper script permission is asked again; until you answer, mca update --yes removes the installed scripts (SECURITY.md)",
      "mca doctor has new checks: plugins, plugin-requires, lanes, path-rules, report-pdf and statusline",
      "an opt-in status line for Claude Code: mca update --statusline on",
      "behaviour change on Claude Code: a subagent whose role has no helper list can no longer start other agents (MCA_SKIP_HELPERS=1 turns the check off)",
    ],
    offers: [],
  },
  {
    version: "0.3.1",
    lines: [
      "trackers: with a tracker plugin (Linear or GitHub Issues), /mca-issues, /mca-issue and /mca-start work with your issues, and /mca-ship, /mca-draft and /mca-checkpoint write to the tracker; an issue ID in a branch name is used only when the kit made the branch or you confirmed it",
      "a tracker update that cannot be sent is kept under .agents/state/tracker; /mca-issues send and /mca-good-morning send it",
      "tracker extras for /mca-park, /mca-review and /mca-recap stay off until you switch on tracker.* in kit.json",
      "a notify plugin can deliver the notify gate's pings when gates.notify.command is empty",
      "behaviour change: gates.notify.enabled true in settings you have not reviewed now needs --trust-kit-json; settings you already accepted keep working",
      "the guard reads backticks that hold an escaped quote, and matches wildcards and brace lists in written paths against protected files; a few more commands may ask (SECURITY.md)",
      "going back below 0.3.0 now takes out what plugins added before the switch; upgrading again brings it back; it stops, and changes nothing, when a plugin file cannot be removed (INSTALL.md)",
      "a plugin update shows every change to its manifest, asks before a setting switches something on, and shows the real host of a lookalike address; --yes refuses an update that starts running the plugin's own code",
      "mca plugin <name> <command> also works through the engine path",
      "the guard follows folders kept in a variable, also on Windows and when the name holds spaces or accents; on Windows, landing a lane keeps line endings",
    ],
    offers: [],
  },
  {
    version: "0.3.2",
    lines: [
      "mca init and mca update ask one question for all helper scripts that have no answer, not one per skill",
      "behaviour change: --yes in your own terminal now allows those helper scripts and says how to undo it; a no you gave stays; without a terminal nothing is allowed and the run ends with one command to paste",
      "a terminal an agent started no longer counts as yours for helper scripts or --trust-plugin",
      "one skill that fails its upstream check no longer stops the other skills or workspaces",
      "--plugins: a plugin that cannot be installed no longer stops the others; the run lists each one left out with its reason and fix",
      "the guard asks before an agent runs mca init, update or --yes through a program that fakes a terminal",
    ],
    offers: [],
  },
  {
    version: "0.3.3",
    lines: [
      "Claude Code now sees third-party skills on Windows and in copy mode, as copies in .claude/skills; mca update and mca upgrade add the missing ones from the files you already have",
      "an interrupted copy is finished on the next run, and a helper script or hook you refused never stays in a copy the kit made",
      "mca doctor checks Claude's side of each skill too, and names the command that clears what it finds",
      "old agency: marker lines in an AGENTS.md or CLAUDE.md block you edited are renamed and your text stays; mca doctor shows where your own hooks and rules still use the old command",
      "behaviour change: mca init, upgrade and update stop when .agents/skills or .claude/skills is itself a link; replace it with a real folder",
      "the guard protects .claude/skills like .agents/skills, and the kit's own skill copies there are read-only to agents; a few more commands ask or are blocked (SECURITY.md)",
      "links.copyFor with claude in kit.json no longer stops mca init",
    ],
    offers: [],
  },
  {
    version: "0.3.4",
    lines: [
      "design-taste-frontend updates again: its size limit is now 6,000 files and 192 MiB; the newest version takes about 112 MiB per workspace, up from about 35 MiB",
    ],
    offers: [],
  },
  {
    version: "0.3.5",
    lines: [
      "the guard no longer asks about python, cat and commit heredocs only because their text has an odd quote",
      "a new banner in the terminal: Manguibot with three green manguitos; it needs 72 columns to sit beside the text",
    ],
    offers: [],
  },
  {
    version: "0.3.6",
    lines: ["the terminal banner has an empty line above and below it"],
    offers: [],
  },
  {
    version: "0.3.7",
    lines: [
      "the guard no longer asks about a harmless command because of script text in a heredoc, pnpm exec, a dot folder, a pipe elsewhere on the line, quoted text over several lines or a target folder variable set on an earlier line, not only the first",
    ],
    offers: [],
  },
  {
    version: "0.3.8",
    lines: [
      "setup shows one summary with one Yes to all, in boxes; part by part asks one numbered box per part, with the details one key away; MCA_PLAIN=1 prints plain lines for a screen reader",
      "setup offers to put mca on your PATH, so mca works in any folder; mca path on or off changes it later",
      "mca settings changes any setup answer from a list, and mca plugin opens a list to add or remove plugins; no more editing kit.json by hand",
      "the agent understands plain words, loose or misspelled: ship it, publish it, save my progress or súbelo work like the commands, and commit it on main is enough to work on main",
      "/mca-tweak makes a small change in the chat, and /mca-swarm-it runs several agents at once when you say swarm it (up to 4, mca settings max-agents)",
      "the guard asks less: harmless commands and longer phone sessions pass, looking at the phone with frame-trace does not ask, and neither does the kit's own check of a commit message",
      "behaviour change: an agent session can no longer answer the permissions question; run mca permissions on in your own terminal",
    ],
    offers: [],
  },
];

function coreParts(version) {
  const parts = String(version)
    .split("+")[0]
    .split("-")[0]
    .split(".")
    .map(Number);
  if (parts.length !== 3 || parts.some((part) => !Number.isInteger(part))) {
    return null;
  }
  return parts;
}

function compare(left, right) {
  for (let index = 0; index < 3; index += 1) {
    if (left[index] !== right[index]) return left[index] - right[index];
  }
  return 0;
}

export function whatsNewLines(from, to) {
  const before = coreParts(from);
  const after = coreParts(to);
  if (before === null || after === null) return [];
  return RELEASES.filter((row) => {
    const at = coreParts(row.version);
    return compare(at, before) > 0 && compare(at, after) <= 0;
  }).flatMap((row) =>
    row.lines.map((line) => `What's new in ${row.version}: ${line}`),
  );
}

export function releaseRows() {
  return RELEASES;
}
