import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { setTimeout, clearTimeout } from "node:timers";
import { call } from "../../tests/support.mjs";
import { snapshot } from "../../scripts/graph.mjs";
import { target, health, invoke } from "../recall/staging.mjs";
import { service } from "../recall/model.mjs";
const t = target();
await health(t);
const key = service(0);
const original = (await invoke(t, "get", { id: key })).result.item;
async function attempt() {
  let requests = 0,
    rowsRead = 0,
    items = 0,
    conflict = false,
    finished = false;
  const begun = performance.now(),
    pending = [];
  async function measured(op, args) {
    requests++;
    const p = call(
      t.graph,
      op,
      ["vertices", "edges"].includes(op) ? { ...args, limit: 100 } : args,
      t.read.token,
    );
    pending.push(p);
    const r = await p;
    if (r.status === 409 && r.error.code === "conflict") {
      conflict = true;
      throw Error("revision conflict");
    }
    assert.equal(r.status, 200);
    rowsRead += r.profile.rowsRead;
    items += r.result.items?.length ?? 0;
    return r.result;
  }
  try {
    await snapshot(measured);
    finished = true;
  } catch (e) {
    if (e.message !== "revision conflict") throw e;
  }
  await Promise.all(pending);
  return { ms: performance.now() - begun, requests, rowsRead, items, conflict, finished };
}
const results = [];
for (const [name, period, commits] of [
  ["steady", 2000, 1],
  ["burst", 12000, 4],
  ["slow", 30000, 1],
]) {
  let stopped = false,
    writes = 0,
    timer,
    activeWrite = Promise.resolve();
  const start = performance.now();
  function schedule(due) {
    timer = setTimeout(
      () => {
        activeWrite = (async () => {
          for (let j = 0; j < commits; j++) {
            await invoke(
              t,
              "transact",
              {
                requestId: crypto.randomUUID(),
                operations: [
                  {
                    ...original,
                    op: "putVertex",
                    properties: { ...original.properties, serial: ++writes },
                  },
                ],
              },
              "write",
            );
            if (j + 1 < commits) await delay(100);
          }
          if (!stopped) schedule(due + period);
        })();
      },
      Math.max(0, due - performance.now()),
    );
  }
  schedule(start + period);
  const attempts = [];
  try {
    for (let i = 0; i < 3; i++) {
      const trial = await attempt();
      attempts.push(trial);
      if (trial.finished) break;
    }
  } finally {
    stopped = true;
    clearTimeout(timer);
    await activeWrite;
    await invoke(
      t,
      "transact",
      { requestId: crypto.randomUUID(), operations: [{ op: "putVertex", ...original }] },
      "write",
    );
  }
  results.push({ name, period, commits, writes, attempts });
}
console.log(JSON.stringify({ version: t.version, ingress: t.ingress, results }));
