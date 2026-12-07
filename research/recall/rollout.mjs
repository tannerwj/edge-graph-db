import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { call } from "../../tests/support.mjs";
import { inventory, impact, image, deployment, large, recalled, common } from "./model.mjs";
import { target, health, invoke } from "./staging.mjs";
import { route, steps, digest } from "./impact.mjs";
const t = target();
await health(t);
const tables = inventory(large);
const before = impact(tables, recalled);
assert.equal(before.size, 72);
const snapshot = (await invoke(t, "walk", { id: recalled, steps: steps(false), budget: 4000 }))
  .result;
const initial = await route(t, recalled, before);
const entries = [...before.keys()];
const stages = [];
const staleLookup = { kind: "edge", ids: ["owner-" + entries[0]], revision: snapshot.revision };
const firstPage = {
  id: common,
  type: "CONTAINS",
  direction: "in",
  limit: 100,
  revision: snapshot.revision,
};
const cursor = (await invoke(t, "neighbors", firstPage)).result.next;
assert.ok(cursor);
const bad = {
  requestId: "rollout-bad",
  operations: [
    deployment(entries[0], image(3)),
    { op: "putVertex", id: "rollback-sentinel" },
    deployment(entries[1], "image-missing"),
  ],
};
assert.equal((await call(t.graph, "transact", bad, t.read.token)).status, 403);
assert.equal((await call(t.graph, "transact", bad, t.write.token)).status, 409);
assert.equal((await call(t.graph, "get", { id: "rollback-sentinel" }, t.read.token)).status, 404);
assert.equal((await route(t, recalled, before)).revision, snapshot.revision);
let revision = snapshot.revision;
for (const group of [entries.slice(0, 24), entries.slice(24)]) {
  const body = {
    ifRevision: revision,
    requestId: "rollout-" + group.length,
    operations: group.map((s) => deployment(s, image(3))),
  };
  const start = performance.now();
  const commit = (await invoke(t, "transact", body, "write")).result;
  const commitMs = performance.now() - start;
  assert.equal(commit.replayed, false);
  assert.equal(commit.revision, revision + 1);
  revision = commit.revision;
  const replay = (await invoke(t, "transact", body, "write")).result;
  assert.equal(replay.replayed, true);
  assert.equal(replay.revision, revision);
  assert.equal((await call(t.graph, "getMany", staleLookup, t.read.token)).status, 409);
  assert.equal(
    (await call(t.graph, "neighbors", { ...firstPage, after: cursor }, t.read.token)).status,
    409,
  );
  const changed = new Set(group);
  for (const s of tables.services) if (changed.has(s.id)) s.prod = image(3);
  const expected = impact(tables, recalled);
  const observed = await route(t, recalled, expected);
  assert.equal(observed.revision, revision);
  const owners = (await invoke(t, "walk", { id: recalled, steps: steps(true), budget: 4000 }))
    .result;
  assert.deepEqual(new Set(owners.endpoints), new Set(expected.values()));
  stages.push({
    moved: group.length,
    commitMs,
    revision,
    remaining: observed.owners.size,
    teams: owners.endpoints.length,
    digest: digest(observed.owners),
  });
}
assert.equal(stages[0].remaining, 48);
assert.equal(stages[1].remaining, 0);
console.log(
  JSON.stringify({
    before: {
      services: initial.owners.size,
      teams: new Set(initial.owners.values()).size,
      revision: snapshot.revision,
    },
    stages,
    writeDenied: 403,
    failedBatch: 409,
    staleLookup: 409,
    stalePage: 409,
    replayVerified: true,
  }),
);
