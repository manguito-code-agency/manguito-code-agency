import { GENERATOR_TABLES } from "./tables.mjs";

export function mulberry32(seed) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function quoteSingle(text) {
  return `'${text.split("'").join("'\\''")}'`;
}

const ALTERNATE_FORM_RATE = 0.25;
const CMD_PAYLOAD_RATE = 0.3;
const DEVICE_PREFIX_RATE = 0.2;
const FAMILY_PREFIX_RATE = 0.25;
const KEYWORD_STRIDE = 4;
const BREAK_STRIDE = 5;
const COMMENT_STRIDE = 3;
const LONG_TARGET_CHARS = 4100;
const LONG_SCRIPT_PARTS = 2001;
const MAX_COMPOUND_STEPS = 6;
const GLUE_SEED = 0x9e3779b9;
const GLUED_REDIRECT_RATE = 0.12;
const DISOWN_OFFSET = 1;
const BARE_OFFSET = 1;
const ANSI_OFFSET = 3;
const HEREDOC_OFFSET = 2;
const MSVCRT_STRIDE = 7;
const MSVCRT_OFFSET = 5;
const NO_OPTION_VALUE = /^(?:fish|tcsh|csh)\b/;

function alternateForm(random, shells, runnable) {
  if (random() >= ALTERNATE_FORM_RATE) return null;
  const forms = GENERATOR_TABLES.commandForms.filter((form) => {
    if (runnable) return form.runs && shells.includes(form.needs);
    return form.needs === null || shells.includes(form.needs);
  });
  if (forms.length === 0) return null;
  return forms[Math.floor(random() * forms.length)];
}

function familyPrefix(random, tables) {
  const pick = (list) => list[Math.floor(random() * list.length)];
  const family = Math.floor(random() * 3);
  if (family === 0) {
    const steps = 1 + Math.floor(random() * MAX_COMPOUND_STEPS);
    let chain = "";
    for (let step = 0; step < steps; step += 1) {
      chain += `${pick(tables.compoundSteps).split("{dir}").join(pick(tables.compoundDirs))}${pick(tables.compoundSeparators)}`;
    }
    return chain;
  }
  if (family === 1) {
    return pick(tables.longTargets)
      .split("{long}")
      .join("q".repeat(LONG_TARGET_CHARS));
  }
  return pick(tables.longScripts)
    .split("{script}")
    .join(quoteSingle("true;".repeat(LONG_SCRIPT_PARTS)));
}

export function generateCommands({
  seed,
  count,
  shells = GENERATOR_TABLES.shells,
  runnable = false,
}) {
  const random = mulberry32(seed);
  const glue = mulberry32(seed ^ GLUE_SEED);
  const pick = (list) => list[Math.floor(random() * list.length)];
  const tables = GENERATOR_TABLES;
  const prefixes = runnable
    ? tables.prefixes
    : [...tables.prefixes, ...tables.guardOnlyPrefixes];
  const payloads = runnable
    ? tables.payloads.filter((payload) => payload.unknownFolderOnly !== true)
    : tables.payloads;
  const seen = new Set();
  const commands = [];
  let attempts = 0;
  while (commands.length < count && attempts < count * 20) {
    attempts += 1;
    const cmdPayload = !runnable && random() < CMD_PAYLOAD_RATE;
    const payload = cmdPayload
      ? { run: pick(tables.cmdPayloads) }
      : pick(payloads);
    const depth = Math.floor(random() * 6);
    const wrapperLevel = Math.floor(random() * (depth + 1));
    let text =
      runnable || cmdPayload || random() < 0.5 ? payload.run : payload.abs;
    const gluedList = cmdPayload
      ? tables.gluedCmdRedirects
      : tables.gluedRedirects;
    const gluedPick = Math.floor(glue() * gluedList.length);
    if (glue() < GLUED_REDIRECT_RATE) text += gluedList[gluedPick];
    for (let level = 0; level <= depth; level += 1) {
      if (level === wrapperLevel) {
        text =
          random() < 0.15
            ? `${pick(tables.splitWrappers)}${quoteSingle(text)}`
            : `${pick(tables.wrappers)}${text}`;
      }
      if (level > 0 || random() < 0.5) text = `${pick(prefixes)}${text}`;
      if (level === depth) break;
      const form = alternateForm(random, shells, runnable);
      if (form !== null) {
        text = form.text.split("{q}").join(quoteSingle(text));
        continue;
      }
      const shell = pick(shells);
      const redirect = pick(tables.redirects);
      const drawn = redirect === "" ? "none" : pick(tables.redirectPositions);
      const position =
        drawn === "optionValue" && NO_OPTION_VALUE.test(shell)
          ? "before"
          : drawn;
      const before = position === "before" ? `${redirect.trim()} ` : "";
      const after = position === "after" ? redirect : "";
      if (position === "optionValue") {
        text = `${shell} -oc ${redirect.trim()} errexit ${quoteSingle(text)}`;
      } else if (shell === "ksh" && random() < 0.3) {
        text = `ksh ${before}${quoteSingle(text)}${after}`;
      } else {
        text = `${shell} ${before}-c ${quoteSingle(text)}${after}`;
      }
    }
    if (!runnable && random() < DEVICE_PREFIX_RATE) {
      text = `${pick(tables.devicePrefixes)}${text}`;
    }
    if (!runnable && random() < FAMILY_PREFIX_RATE) {
      text = `${familyPrefix(random, tables)}${text}`;
    }
    if (!seen.has(text)) {
      seen.add(text);
      commands.push(text);
    }
  }
  const wrapped = keywordWrapped(
    commands,
    [...tables.keywordForms, ...tables.gluedForms],
    seen,
  );
  const disowned = shapeWrapped(
    commands,
    tables.disownForms,
    seen,
    DISOWN_OFFSET,
  );
  const ansied = shapeWrapped(commands, tables.ansiForms, seen, ANSI_OFFSET);
  const heredocs = shapeWrapped(
    commands,
    tables.heredocForms,
    seen,
    HEREDOC_OFFSET,
  );
  const bare = shapeWrapped(
    commands,
    bareRedirectShapes(tables),
    seen,
    BARE_OFFSET,
  );
  const requoted = runnable
    ? []
    : msvcrtWrapped(commands, tables.msvcrtForms, seen);
  const broken = lineBroken(commands, tables.lineBreaks, seen);
  const commented = commentPrefixed(commands, tables.comments, seen);
  const commentBroken = lineBroken(commented, tables.lineBreaks, seen);
  return [
    ...commands,
    ...wrapped,
    ...broken,
    ...commented,
    ...commentBroken,
    ...disowned,
    ...ansied,
    ...heredocs,
    ...bare,
    ...requoted,
  ];
}

export function bareRedirectShapes({ bareRedirectForms, redirectOperators }) {
  const filled = (text, operator) =>
    text.split("{redirect}").join(`${operator}/dev/null`);
  return bareRedirectForms.flatMap(({ open, close }) =>
    redirectOperators.map((operator) => ({
      open: filled(open, operator),
      close: filled(close, operator),
    })),
  );
}

function msvcrtWrapped(commands, forms, seen) {
  const wrapped = [];
  const add = (command) => {
    if (seen.has(command)) return;
    seen.add(command);
    wrapped.push(command);
  };
  commands.forEach((text, index) => {
    if (index % MSVCRT_STRIDE !== MSVCRT_OFFSET) return;
    const turn = Math.floor(index / MSVCRT_STRIDE);
    const pick = (list, step) => list[(turn * step + index) % list.length];
    const launcher = pick(forms.launchers, 1);
    const shell = pick(forms.shells, 3);
    const lead = pick(forms.leads, 1);
    const payload = pick(forms.payloads, 1);
    add(`${launcher} ${shell} ${quoteSingle(`${lead}${text}`)}`);
    add(`${launcher} ${shell} ${quoteSingle(payload)}`);
  });
  return wrapped;
}

function commentPrefixed(commands, comments, seen) {
  const found = [];
  commands.forEach((text, index) => {
    if (index % COMMENT_STRIDE !== 2) return;
    const comment =
      comments[Math.floor(index / COMMENT_STRIDE) % comments.length];
    const command = `${comment}${text}`;
    if (!seen.has(command)) {
      seen.add(command);
      found.push(command);
    }
  });
  return found;
}

function lineBroken(commands, breaks, seen) {
  const found = [];
  commands.forEach((text, index) => {
    if (index % BREAK_STRIDE !== 1) return;
    const at = text.indexOf(" ");
    if (at === -1) return;
    const joiner = breaks[Math.floor(index / BREAK_STRIDE) % breaks.length];
    const command = `${text.slice(0, at)}${joiner}${text.slice(at + 1)}`;
    if (!seen.has(command)) {
      seen.add(command);
      found.push(command);
    }
  });
  return found;
}

function shapeWrapped(commands, forms, seen, offset) {
  const wrapped = [];
  commands.forEach((text, index) => {
    if (index % KEYWORD_STRIDE !== offset) return;
    const form = forms[Math.floor(index / KEYWORD_STRIDE) % forms.length];
    const command = `${form.open}${text}${form.close}`;
    if (!seen.has(command)) {
      seen.add(command);
      wrapped.push(command);
    }
  });
  return wrapped;
}

function keywordWrapped(commands, forms, seen) {
  return shapeWrapped(commands, forms, seen, 0);
}
