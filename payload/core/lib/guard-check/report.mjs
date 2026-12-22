function show(entry) {
  return `  ${entry.harnessPath} ${entry.before}->${entry.after}  ${JSON.stringify(entry.command)}`;
}

export function diffSummary(result) {
  return `diff: ${result.commands * result.paths} cases, ${result.weaker.length} weaker`;
}

export function weakerLines(result, limit = 50) {
  const lines = result.weaker.slice(0, limit).map(show);
  const more = result.weaker.length - lines.length;
  if (more > 0) lines.push(`  ... and ${more} more in the log`);
  return lines;
}

export function diffDetail({ label, seed, result, strongerLimit = 10 }) {
  const lines = [
    `base ${label}: ${result.commands} commands (${result.generated} generated, seed ${seed}) x ${result.paths} paths`,
  ];
  for (const [key, count] of Object.entries(result.transitions).sort()) {
    lines.push(`${key.padEnd(40)} ${count}`);
  }
  lines.push(`new catches: ${result.stronger.length}`);
  lines.push(...result.stronger.slice(0, strongerLimit).map(show));
  lines.push(`weaker: ${result.weaker.length}`);
  lines.push(...result.weaker.slice(0, 1000).map(show));
  return lines;
}

function findingLine(entry) {
  const reason = entry.unanswered ? " (no answer in time)" : "";
  return `  [${entry.host}] ${JSON.stringify(entry.command)}${reason}`;
}

export function fuzzSummary(options, result) {
  if (result.skippedPlatform) {
    return "fuzz: skipped, no POSIX shells on this platform";
  }
  const stopped = result.stopped
    ? ", stopped early: too many commands got no answer"
    : "";
  return `fuzz: ${result.judged} cases in ${result.found.join(", ") || "no shells"}, ${result.findings.length} findings${stopped}`;
}

export function fuzzDetail(options, result, limit = 50) {
  if (result.skippedPlatform) return [fuzzSummary(options, result)];
  const lines = [
    `seed ${options.seed}, count ${options.count}`,
    `shells found: ${result.found.join(", ") || "none"}`,
    `shells skipped: ${result.skipped.join(", ") || "none"}`,
    `executed forms: ${result.judged}, payload ran in ${result.tally.ran}; guard deny ${result.tally.deny}, ask ${result.tally.ask}, pass ${result.tally.pass}`,
    `guard-only absolute-path forms: deny ${result.abs.deny}, ask ${result.abs.ask}, pass ${result.abs.pass}`,
    `findings (payload ran and guard passed, or no answer in time): ${result.findings.length}`,
    ...result.findings.slice(0, limit).map(findingLine),
    ...result.allowed
      .slice(0, limit)
      .map(
        (entry) =>
          `  warning: allowed known finding (nice wrapper) [${entry.host}] ${JSON.stringify(entry.command)}`,
      ),
  ];
  return lines;
}

export function findingLines(result, limit = 20) {
  if (result.skippedPlatform) return [];
  const lines = result.findings.slice(0, limit).map(findingLine);
  const more = result.findings.length - lines.length;
  if (more > 0) lines.push(`  ... and ${more} more in the log`);
  return lines;
}
