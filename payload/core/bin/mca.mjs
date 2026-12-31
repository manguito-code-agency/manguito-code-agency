#!/usr/bin/env node
import { parseArgs } from "node:util";
import { runMemoryCommand, usage as memoryUsage } from "../lib/memory/cli.mjs";
import { runDoctorCommand, usage as doctorUsage } from "../lib/doctor/cli.mjs";
import { runCostCommand, usage as costUsage } from "../lib/cost/cli.mjs";
import { runGitCommand, usage as gitUsage } from "../lib/git/cli.mjs";
import {
  runGuardCommand,
  usage as guardUsage,
} from "../lib/guard-check/cli.mjs";
import { runReportCommand, usage as reportUsage } from "../lib/report/cli.mjs";
import {
  runCaptureCommand,
  usage as captureUsage,
} from "../lib/capture/cli.mjs";
import {
  askedUsage,
  parkUsage,
  reviewedUsage,
  runAskedCommand,
  runConsentCommand,
  runParkCommand,
  runReviewedCommand,
  runSeeYaCommand,
  seeYaUsage,
  usage as consentUsage,
} from "../lib/state/cli.mjs";
import {
  impeccableUsage,
  runImpeccableCommand,
} from "../lib/state/impeccable-run.mjs";
import { runLaneCommand, usage as laneUsage } from "../lib/lanes/cli.mjs";
import { runSwarmCommand, usage as swarmUsage } from "../lib/swarm/cli.mjs";
import { stripUnprintable } from "../lib/printable.mjs";
import {
  HOOK_USAGE,
  PLUGIN_USAGE,
  runPluginCommand,
  runPluginHook,
} from "../lib/plugins/runner.mjs";
import { PROVIDER_USAGE, runProvide } from "../lib/plugins/provide.mjs";
import {
  runStatuslineCommand,
  usage as statuslineUsage,
} from "../lib/statusline/cli.mjs";
import { sync } from "../lib/compiler/sync.mjs";
import { resolveWorkspace } from "../lib/compiler/workspace.mjs";
import {
  runGateCommand,
  runHookCommand,
  runTestSlotCommand,
  usage as hookUsage,
} from "../lib/hooks/cli.mjs";

const usage = `Usage: mca.mjs sync [--workspace <dir>]\n       ${doctorUsage}\n       ${hookUsage.split("\n").join("\n       ")}\n       ${memoryUsage.split("\n").join("\n       ")}\n       ${reportUsage.split("\n").join("\n       ")}\n       ${captureUsage}\n       ${consentUsage}\n       ${costUsage}\n       ${statuslineUsage}\n       ${seeYaUsage}\n       ${parkUsage}\n       ${askedUsage}\n       ${reviewedUsage}\n       ${gitUsage}\n       ${guardUsage.split("\n").join("\n       ")}\n       ${impeccableUsage}\n       ${laneUsage.split("\n").join("\n       ")}\n       ${swarmUsage}\n       ${PLUGIN_USAGE}\n       ${HOOK_USAGE}\n       ${PROVIDER_USAGE}\n`;

function runSync(options) {
  const workspace = resolveWorkspace({
    workspace: options.workspace,
    cwd: process.cwd(),
  });
  const result = sync({ workspace });
  const lines = [
    ...result.written.map((path) => `wrote ${path}`),
    ...result.removed.map((path) => `removed ${path}`),
    ...result.unchanged.map((path) => `unchanged ${path}`),
    ...result.skipped.map((s) => `skipped ${s.path}: ${s.reason}`),
    ...result.notices.map((notice) => `note: ${notice}`),
    `AGENTS.md block: ${result.blockBytes} bytes`,
  ];
  process.stdout.write(`${lines.join("\n")}\n`);
  if (result.skipped.some((s) => s.refused)) {
    process.exitCode = 1;
  }
}

function runSyncCommand(argv) {
  const { positionals, values } = parseArgs({
    args: argv,
    allowPositionals: true,
    options: { workspace: { type: "string" } },
  });
  if (positionals.length !== 0) {
    process.stderr.write(usage);
    return 2;
  }
  runSync(values);
  return process.exitCode ?? 0;
}

const commands = {
  sync: runSyncCommand,
  doctor: runDoctorCommand,
  hook: runHookCommand,
  gate: runGateCommand,
  "test-slot": runTestSlotCommand,
  memory: runMemoryCommand,
  report: runReportCommand,
  capture: runCaptureCommand,
  consent: runConsentCommand,
  "see-ya": runSeeYaCommand,
  park: runParkCommand,
  cost: runCostCommand,
  statusline: runStatuslineCommand,
  asked: runAskedCommand,
  reviewed: runReviewedCommand,
  git: runGitCommand,
  guard: runGuardCommand,
  impeccable: runImpeccableCommand,
  plugin: runPluginCommand,
  "plugin-hook": runPluginHook,
  provide: runProvide,
  lane: runLaneCommand,
  swarm: runSwarmCommand,
};

async function main(argv) {
  const [name, ...rest] = argv;
  const run = Object.hasOwn(commands, name) ? commands[name] : null;
  if (run === null) {
    process.stderr.write(usage);
    return 2;
  }
  return run(rest);
}

try {
  process.exitCode = await main(process.argv.slice(2));
} catch (error) {
  process.stderr.write(`mca: ${stripUnprintable(error.message)}\n`);
  process.exitCode = 1;
}
