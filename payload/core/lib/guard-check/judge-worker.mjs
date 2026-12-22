import { workerData } from "node:worker_threads";
import { createJudge } from "./judge.mjs";

const { root, world, port, flag } = workerData;

async function load() {
  try {
    return await createJudge(root, world);
  } catch (error) {
    return () => {
      throw error;
    };
  }
}

const judge = await load();

port.on("message", ({ path, command }) => {
  let reply;
  try {
    reply = { verdict: judge(path, command) };
  } catch (error) {
    reply = { error: String(error?.stack ?? error) };
  }
  port.postMessage(reply);
  Atomics.store(flag, 0, 1);
  Atomics.notify(flag, 0);
});
