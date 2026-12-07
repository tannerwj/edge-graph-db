import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { target, health, invoke } from "../recall/staging.mjs";
import { service, chunks } from "../recall/model.mjs";
import { summary } from "../recall/impact.mjs";

const t = target();
await health(t);
const ids = Array.from({ length: 2048 }, (_, i) => "prod-" + service(i));
const originals = [];
for (const group of chunks(ids, 100)) {
  const { result } = await invoke(t, "getMany", { kind: "edge", ids: group });
  originals.push(...result.items);
}
assert.ok(originals.every((e, i) => e?.id === ids[i]));
async function phase(serial) {
  const ms = [];
  let rowsRead = 0,
    rowsWritten = 0;
  for (const batch of chunks(originals, 128)) {
    const operations = batch.map((e) => ({
      op: "putEdge",
      ...e,
      properties: serial ? { ...e.properties, serial } : e.properties,
    }));
    const start = performance.now();
    const { profile } = await invoke(
      t,
      "transact",
      { operations, requestId: crypto.randomUUID() },
      "write",
    );
    ms.push(performance.now() - start);
    rowsRead += profile.rowsRead;
    rowsWritten += profile.rowsWritten;
  }
  return { batches: ms.length, rowsRead, rowsWritten, ms: summary(ms) };
}
const id = crypto.randomUUID();
let active = false;
try {
  const outside = await phase(1);
  const { result: slot } = await invoke(t, "beginBackup", { id }, "write");
  active = true;
  const first = await phase(2),
    repeated = await phase(3);
  let after = "prod-",
    n = 0;
  while (n < ids.length) {
    const { result } = await invoke(
      t,
      "backupPage",
      { id, revision: slot.revision, kind: "edges", after, limit: 1024 },
      "write",
    );
    for (const e of result.items) {
      assert.equal(e.id, ids[n++]);
      assert.equal(e.properties.serial, 1);
    }
    after = result.next;
  }
  console.log(
    JSON.stringify({ version: t.version, ingress: t.ingress, edges: n, outside, first, repeated }),
  );
} finally {
  if (active) await invoke(t, "endBackup", { id }, "write");
  await phase(0);
}
