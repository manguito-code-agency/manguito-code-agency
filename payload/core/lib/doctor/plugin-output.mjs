import { defaultCoreDir } from "../compiler/kit.mjs";
import { compilePlugins } from "../plugins/compile.mjs";

export function compiledPlugins({ ws, kit, lock, homedir, env, platform }) {
  return compilePlugins({
    workspace: ws,
    coreDir: defaultCoreDir,
    kit,
    locked: { plugins: lock.plugins ?? [], entries: lock.entries },
    homedir,
    env,
    platform,
  });
}

export function installedPlugins(ctx) {
  if (!ctx.lock?.plugins?.length) return null;
  try {
    return compiledPlugins(ctx);
  } catch {
    return null;
  }
}
