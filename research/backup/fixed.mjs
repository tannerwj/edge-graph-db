import process from "node:process";
import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { stat } from "node:fs/promises";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { target, health, invoke } from "../recall/staging.mjs";
import { service } from "../recall/model.mjs";
import { summary } from "../recall/impact.mjs";

const [mode, file] = process.argv.slice(2);
assert.ok(["steady", "burst"].includes(mode));
const t = target();
await health(t);
const load = mode === "steady" ? { period: 2000, batch: 1 } : { period: 12000, batch: 4 };
const marker = (await invoke(t, "get", { id: service(0) })).result.item;
const relationship = (await invoke(t, "get", { kind: "edge", id: "owner-" + service(0) })).result
  .item;
let writes = 0,
  stop = false;
async function change(n) {
  const properties = (p) => (n === 0 ? p : { ...p, serial: n });
  return (
    await invoke(
      t,
      "transact",
      {
        requestId: crypto.randomUUID(),
        operations: [
          { op: "putVertex", ...marker, properties: properties(marker.properties) },
          { op: "putEdge", ...relationship, properties: properties(relationship.properties) },
        ],
      },
      "write",
    )
  ).profile;
}
const outside = await change(-1);
await change(0);
const begin = performance.now(),
  reads = [],
  writeLatency = [],
  costs = [];
let resolveBegin;
const started = new Promise((r) => {
  resolveBegin = r;
});
async function foreground() {
  let due = performance.now();
  for (;;) {
    await delay(Math.max(0, due - performance.now()));
    if (stop) return;
    const record = (await invoke(t, "get", { id: marker.id })).result.item;
    assert.equal(record.properties.enabled, true);
    reads.push(performance.now() - due);
    due += 500;
  }
}
async function writer() {
  await started;
  let due = performance.now() + load.period;
  for (;;) {
    while (performance.now() < due) {
      if (stop) return;
      await delay(Math.min(200, due - performance.now()));
    }
    if (stop) break;
    for (let i = 0; i < load.batch; i++) {
      const start = performance.now();
      costs.push(await change(++writes));
      writeLatency.push(performance.now() - start);
      if (i + 1 < load.batch) await delay(100);
    }
    due += load.period;
  }
}
const observers = Promise.all([foreground(), writer()]);
const measured = { calls: {}, rowsRead: 0, rowsWritten: 0 };
let sha256, peakRSS, revision, checkpointBytes, interruptedCursor, resumedCursor;
async function run(interrupt, resuming = false) {
  const child = fork(
    new URL("./fixed-runner.mjs", import.meta.url),
    [file, interrupt ? "interrupt" : "complete"],
    { stdio: ["ignore", "inherit", "inherit", "ipc"] },
  );
  child.on("message", (m) => {
    peakRSS = Math.max(peakRSS ?? 0, m.peakRSS);
    if (m.sha256) {
      sha256 = m.sha256;
      return;
    }
    measured.calls[m.op] = (measured.calls[m.op] ?? 0) + 1;
    measured.rowsRead += m.profile.rowsRead;
    measured.rowsWritten += m.profile.rowsWritten;
    if (m.op === "beginBackup") {
      revision = m.revision;
      resolveBegin();
    }
    if (interrupt && m.op === "backupPage") interruptedCursor = m.after;
    if (resuming && m.op === "backupPage" && !resumedCursor) resumedCursor = m.after;
  });
  const [code, signal] = await once(child, "exit");
  if (interrupt) assert.equal(signal, "SIGKILL");
  else assert.equal(code, 0);
}
let elapsedMs;
try {
  if (mode === "steady") {
    await run(true);
    checkpointBytes = (await stat(file + ".partial.sqlite")).size;
    await run(false, true);
    assert.ok(interruptedCursor && interruptedCursor === resumedCursor);
  } else await run(false);
  elapsedMs = performance.now() - begin;
} finally {
  stop = true;
  resolveBegin();
  await observers;
  await change(0);
}
assert.ok(writes > 0 && sha256);
console.log(
  JSON.stringify({
    mode,
    load,
    version: t.version,
    ingress: t.ingress,
    revision,
    sha256,
    bytes: (await stat(file)).size,
    peakRSS,
    elapsedMs,
    ...measured,
    writes,
    writerMs: summary(writeLatency),
    writeProfile: { outside, first: costs[0], last: costs.at(-1) },
    reader: { n: reads.length, ms: summary(reads) },
    checkpointBytes,
    interruptedCursor,
    resumedCursor,
  }),
);
