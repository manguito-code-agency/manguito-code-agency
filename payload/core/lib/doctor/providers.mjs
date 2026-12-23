import { PROVIDER_JOBS } from "../plugins/manifest.mjs";
import { pickProvider, providersOf } from "../plugins/provide.mjs";

function notifyNote(kit) {
  const gate = kit?.gates?.notify ?? {};
  if (gate.enabled !== true) return "; gates.notify.enabled is off";
  return gate.command
    ? "; gates.notify.command is set, so the notify gate uses that instead"
    : "";
}

function judge(kind, records, chosen) {
  const names = records.map((record) => record.name).join(", ");
  if (chosen !== undefined && !records.some((item) => item.name === chosen)) {
    return [
      "warn",
      `plugins.providers.${kind} names ${chosen}, which is not an installed ${kind} provider`,
    ];
  }
  const record = pickProvider(records, chosen);
  return record === null
    ? ["warn", `${kind}: more than one provider (${names}); run mca plugins`]
    : ["ok", `${kind}: ${record.name}`];
}

export function checkProviders(add, { kit, lock, platform }) {
  for (const kind of Object.keys(PROVIDER_JOBS)) {
    const records = providersOf(lock.plugins, kind, platform);
    if (records.length === 0) continue;
    const [status, message] = judge(
      kind,
      records,
      kit?.plugins?.providers?.[kind],
    );
    const note = kind === "notify" ? notifyNote(kit) : "";
    add("providers", status, `${message}${note}`);
  }
}
