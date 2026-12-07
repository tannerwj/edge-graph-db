import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { common, impact, inventory, large, service, team } from "./model.mjs";
import { meter, pathScan, RevisionChanged } from "./impact.mjs";
import { health, invoke, target } from "./staging.mjs";
const t = target();
await health(t);
const tables = inventory(large),
  before = impact(tables, common),
  imageFor = new Map(tables.services.map((s) => [s.id, s.prod]));
const changedService = service(0),
  ownerId = "owner-" + changedService;
const from = before.get(changedService),
  to = team(1);
assert.notEqual(from, to);
const after = new Map(before);
after.set(changedService, to);
async function move(revision, owner) {
  const r = await invoke(
    t,
    "transact",
    {
      requestId: "change-owner-" + revision,
      ifRevision: revision,
      operations: [
        { op: "putEdge", id: ownerId, from: changedService, type: "OWNED_BY", to: owner },
      ],
    },
    "write",
  );
  assert.equal(r.result.revision, revision + 1);
  return r.result.revision;
}
async function trial(limit) {
  const initial = (await invoke(t, "get", { kind: "edge", id: ownerId })).result;
  assert.equal(initial.item.to, from);
  const revision = initial.revision,
    m = meter(t),
    start = performance.now();
  const write = delay(5000).then(async () => {
    const newRevision = await move(revision, to);
    return { newRevision, ackMs: performance.now() - start };
  });
  const scan = pathScan(m, common, limit, before, imageFor, revision);
  const [readResult, writeResult] = await Promise.allSettled([scan, write]);
  if (writeResult.status === "rejected") throw writeResult.reason;
  const { newRevision, ackMs } = writeResult.value;
  try {
    if (readResult.status === "fulfilled") {
      return {
        limit,
        revision,
        writeAckMs: ackMs,
        restarts: 0,
        deliveredRevision: revision,
        ms: readResult.value.ms,
        requests: readResult.value.requests,
        rows: readResult.value.rows,
        discardedPages: 0,
        discardedRows: 0,
        digest: readResult.value.digest,
      };
    }
    if (!(readResult.reason instanceof RevisionChanged)) throw readResult.reason;
    const discarded = m.sample();
    const retry = await pathScan(meter(t), common, limit, after, imageFor, newRevision);
    return {
      limit,
      revision,
      writeAckMs: ackMs,
      restarts: 1,
      deliveredRevision: newRevision,
      ms: performance.now() - start,
      requests: discarded.requests + retry.requests,
      rows: discarded.rows + retry.rows,
      discardedPages: discarded.requests - 1,
      discardedRows: discarded.rows,
      digest: retry.digest,
    };
  } finally {
    await move(newRevision, from);
  }
}
const rows = [];
for (const limit of [256, 1024, 1024, 256, 256, 1024]) {
  const row = await trial(limit);
  rows.push(row);
  console.error("page size", limit, "restarts", row.restarts, "elapsed", Math.round(row.ms));
}
await health(t);
console.log(
  JSON.stringify(
    {
      utc: new Date().toISOString(),
      version: t.version,
      ingress: t.ingress,
      writeDelayMs: 5000,
      results: rows,
    },
    null,
    2,
  ),
);
