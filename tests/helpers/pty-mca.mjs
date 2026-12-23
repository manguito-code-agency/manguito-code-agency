import { run } from "../../src/cli.mjs";
import { catalogFetcher } from "./mca-fixture.mjs";

process.exitCode = await run(process.argv.slice(2), {
  fetcher: catalogFetcher(),
  homedir: process.env.HOME,
  fetch: async () => globalThis.Response.json([]),
  pathOptions: { pathEnv: "" },
});
