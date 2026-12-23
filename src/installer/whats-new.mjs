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
