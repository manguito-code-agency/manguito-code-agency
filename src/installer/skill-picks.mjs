import { writeLock } from "./apply.mjs";
import { InstallerError } from "./confine.mjs";
import { recordProgramConsent } from "./consent-ask.mjs";
import { findChildRepos } from "./detect.mjs";
import {
  NETWORK_CODES,
  PINNED_NOTE,
  SKIPPABLE_CODES,
  applyUpdate,
  checkSkill,
  declineOffer,
  detectStacks,
  installFetched,
  ownedSkills,
  pendingOffers,
  prepareUpdate,
  retireSuperseded,
} from "./skills.mjs";

const OFFER_LABEL = {
  default: "New default skill",
  stack: "New skill for your stack",
};
const TITLE = "Skills: tick what to install or update";
export const NO_OFFERS_NOTE = "No new skills to offer.";
const LEFT_ALONE = "Skills left as they were.";

function sourceLine(entry) {
  const pinned = entry.pinned ? `  ${PINNED_NOTE}` : "";
  const path = entry.pinned ? `  path ${entry.path}` : "";
  const tree = [entry.commit, entry.path].filter(Boolean).join("/");
  return `${OFFER_LABEL[entry.kind]}: ${entry.name}  ${entry.repo}@${entry.commit.slice(0, 8)}  license ${entry.license}${path}  https://github.com/${entry.repo}/tree/${tree}${pinned}`;
}

export function offersFor(session, { kit, trusted }) {
  return pendingOffers({
    payloadRoot: session.payloadRoot,
    kit,
    manifest: session.manifest,
    trusted,
    stacks: detectStacks(session.ws, findChildRepos(session.ws)),
  });
}

const gatedNames = (entries) =>
  entries.filter((entry) => entry.program?.length > 0).map(({ name }) => name);

async function installOffer(session, entry, context) {
  const { fetcher, steps, consent, print } = context;
  await consent.ensure(gatedNames([entry]));
  const answer = consent.answers.get(entry.name);
  if (entry.program?.length > 0 && answer !== undefined) {
    recordProgramConsent(session.ws, entry.name, answer, {
      ...consent,
      print,
    });
  }
  steps.add(1);
  await steps.step(`Installing ${entry.name}`, async () => {
    const files = await fetcher.fetch({
      repo: entry.repo,
      path: entry.path,
      commit: entry.commit,
      limits: entry.limits,
    });
    installFetched(session, entry, files);
  });
}

const askOffer = (entry, confirm) =>
  confirm(`Install ${entry.name} (${entry.license})?`, {
    explicit: entry.pinned,
    kind: "skill-offer",
  });

export async function decideOffers(offers, { print, confirm }) {
  const decided = new Map();
  for (const entry of offers) {
    print(sourceLine(entry));
    decided.set(entry.name, await askOffer(entry, confirm));
  }
  return decided;
}

async function reachable(fetcher, entry) {
  if (entry === undefined) return false;
  try {
    await fetcher.head({ repo: entry.repo });
    return true;
  } catch (error) {
    if (!(error instanceof InstallerError)) throw error;
    return false;
  }
}

function probeFor(entry, offers, catalog) {
  return [...offers, ...catalog].find((other) => other.repo !== entry.repo);
}

export async function offerSkills(session, context) {
  const failures = [];
  const offers = offersFor(session, context);
  if (offers.length === 0 && context.emptyNote)
    context.print(context.emptyNote);
  let held = null;
  const install = async (entry) => {
    try {
      await installOffer(session, entry, context);
    } catch (error) {
      if (!(error instanceof InstallerError)) throw error;
      const line = `${error.message} [${error.code}]`;
      if (!NETWORK_CODES.has(error.code)) failures.push(line);
      else if (
        context.unreached &&
        error.code !== "GIT_MISSING" &&
        (await reachable(
          context.fetcher,
          probeFor(entry, offers, context.catalog),
        ))
      ) {
        context.unreached.push(`${entry.name}: ${line}`);
      } else held ??= error;
    }
  };
  const gated = [];
  for (const entry of offers) {
    if (held !== null && !context.decided?.get(entry.name)) continue;
    let accepted = context.decided?.get(entry.name);
    if (accepted === undefined) {
      context.print(sourceLine(entry));
      accepted = await askOffer(entry, context.confirm);
    }
    if (!accepted) continue;
    if (entry.program?.length > 0) gated.push(entry);
    else await install(entry);
  }
  await context.consent.ensure(gatedNames(gated));
  for (const entry of gated) await install(entry);
  if (held !== null) throw held;
  return failures;
}

async function guarded(result, name, work, { checking = false } = {}) {
  try {
    return await work();
  } catch (error) {
    if (!(error instanceof InstallerError)) throw error;
    const line = `${name}: ${error.message} [${error.code}]`;
    if (NETWORK_CODES.has(error.code)) result.unreached.push(line);
    else if (checking && SKIPPABLE_CODES.has(error.code)) {
      result.kept.push(line);
    } else result.failures.push(line);
    return null;
  }
}

async function collectUpdates(session, context, result) {
  const owned = ownedSkills(session);
  context.steps.add(owned.length);
  const found = [];
  for (const item of owned) {
    const update = await guarded(
      result,
      item.name,
      () =>
        checkSkill(session, item, context, () =>
          prepareUpdate(session, { ...context, item }),
        ),
      { checking: true },
    );
    if (update) found.push(update);
  }
  result.offline = owned.length > 0 && result.unreached.length === owned.length;
  return found;
}

const isApart = (update) => update.base.held || update.licence !== null;

function updateRow(update) {
  const { item, next } = update;
  return {
    label: item.name,
    detail: `${item.commit.slice(0, 8)} -> ${next.commit.slice(0, 8)}`,
    tags: ["update", `license ${next.license}`],
    ticked: true,
    update,
  };
}

function offerRow(offer) {
  return {
    label: offer.name,
    detail: `${offer.repo}@${offer.commit.slice(0, 8)}`,
    tags: ["new", `license ${offer.license}`],
    ticked: true,
    offer,
  };
}

const counted = (count, noun) => `${count} ${noun}${count === 1 ? "" : "s"}`;

async function choose(screen, rows) {
  const nothing = { picked: [], declined: [] };
  if (rows.length === 0) return nothing;
  const { cancelled, picked } = await screen.list(rows, { title: TITLE });
  if (cancelled) return null;
  const declined = rows.filter((row) => row.offer && !picked.includes(row));
  if (picked.length + declined.length === 0) return nothing;
  const updates = picked.filter((row) => row.update).length;
  const parts = [
    counted(updates, "update"),
    counted(picked.length - updates, "new skill"),
    ...(declined.length > 0 ? [`${declined.length} not wanted`] : []),
  ];
  const agreed = await screen.agree(`${parts.join(", ")}. Apply?`);
  return agreed ? { picked, declined } : null;
}

async function applyRow(session, { update, offer }, context, result) {
  if (offer) {
    await guarded(result, offer.name, () =>
      installOffer(session, offer, context),
    );
    return;
  }
  const applied = await guarded(result, update.item.name, () =>
    applyUpdate(session, update),
  );
  if (applied) result.updated += 1;
}

async function askUpdateApart(session, update, context, result) {
  const { item, base, licence } = update;
  const notes = [
    ...(licence === null ? [] : [licence.text]),
    ...(base.held ? [PINNED_NOTE] : []),
  ].join("; ");
  const accepted = await context.confirm(`Update ${item.name} (${notes})?`, {
    explicit: true,
    kind: "skill-update",
  });
  if (!accepted) return;
  const applied = await guarded(result, item.name, () =>
    applyUpdate(session, update, licence?.license),
  );
  if (applied) result.updated += 1;
}

export async function runSkillScreen(session, context) {
  const { screen, print } = context;
  const result = {
    cancelled: false,
    offline: false,
    updated: 0,
    unreached: [],
    kept: [],
    failures: [],
  };
  const updates = context.updates
    ? await collectUpdates(session, context, result)
    : [];
  const pending = result.offline ? [] : offersFor(session, context);
  const decided = context.decided ?? new Map();
  const offers = pending.filter((offer) => !decided.has(offer.name));
  const early = pending.filter((offer) => decided.get(offer.name));
  for (const offer of offers) print(sourceLine(offer));
  const rows = [
    ...updates.filter((update) => !isApart(update)).map(updateRow),
    ...offers.filter((offer) => !offer.pinned).map(offerRow),
  ];
  writeLock(session);
  const choice = await choose(screen, rows);
  if (choice === null) {
    print(LEFT_ALONE);
    return { ...result, cancelled: true };
  }
  if (pending.length === 0 && context.emptyNote) print(context.emptyNote);
  for (const { offer } of choice.declined) declineOffer(session, offer);
  const rowsToApply = [...early.map((offer) => ({ offer })), ...choice.picked];
  await context.consent.ensure(
    gatedNames(rowsToApply.flatMap((row) => row.offer ?? [])),
  );
  for (const row of rowsToApply) {
    await applyRow(session, row, context, result);
  }
  for (const update of updates.filter(isApart)) {
    await askUpdateApart(session, update, context, result);
  }
  for (const offer of offers.filter((entry) => entry.pinned)) {
    if (!(await askOffer(offer, context.confirm))) continue;
    await applyRow(session, { offer }, context, result);
  }
  if (pending.length > 0) {
    retireSuperseded(session, { catalog: context.catalog, print });
  }
  return result;
}
