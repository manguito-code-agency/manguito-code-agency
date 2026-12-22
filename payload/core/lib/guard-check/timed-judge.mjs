import {
  MessageChannel,
  Worker,
  receiveMessageOnPort,
} from "node:worker_threads";

export const NO_ANSWER = "no answer";

const WORKER = new URL("./judge-worker.mjs", import.meta.url);

export function createTimedJudge(root, world, limitMs) {
  const { workspace, home, env } = world;
  let running = null;

  const start = () => {
    const { port1, port2 } = new MessageChannel();
    const flag = new Int32Array(
      new SharedArrayBuffer(Int32Array.BYTES_PER_ELEMENT),
    );
    const worker = new Worker(WORKER, {
      workerData: {
        root,
        world: { workspace, home, env },
        port: port2,
        flag,
      },
      transferList: [port2],
    });
    worker.unref();
    return { worker, port: port1, flag };
  };

  const stop = () => {
    running?.worker.terminate();
    running = null;
  };

  const judge = (path, command) => {
    running ??= start();
    const { port, flag } = running;
    Atomics.store(flag, 0, 0);
    port.postMessage({ path, command });
    if (Atomics.wait(flag, 0, 0, limitMs) === "timed-out") {
      stop();
      return NO_ANSWER;
    }
    const { verdict, error } = receiveMessageOnPort(port).message;
    if (error !== undefined) throw new Error(error);
    return verdict;
  };

  return { judge, stop };
}
