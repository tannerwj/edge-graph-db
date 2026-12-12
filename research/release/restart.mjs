import process from "node:process";
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { client } from "../../scripts/graph.mjs";
delete process.env.GRAPH_ACCESS_FILE;
const root = await mkdtemp(join(tmpdir(), "edge-graph-restart-")),
  owner = randomUUID(),
  signing = randomUUID();
const script = await readFile(".cloudflare/output/v1/workers/default/bundle/index.js", "utf8");
const config = {
  ...convertV4MiniflareOptions({
    modules: true,
    script,
    compatibilityDate: "2026-12-01",
    bindings: { OWNER_KEY: owner, GRANT_SIGNING_KEY: signing },
    durableObjects: { GRAPHS: { className: "Graph", useSQLite: true } },
  }),
  resourcePersistencePath: root,
};
let worker = new Miniflare(config);
try {
  const graph = "restart",
    key = await client(
      (await worker.ready).origin,
      graph,
      owner,
    )("issueKey", { name: "app", role: "write" });
  const call = client((await worker.ready).origin, graph, key.token);
  const seed = {
    requestId: "seed",
    operations: [
      { op: "putVertex", id: "app", labels: ["Service"], properties: { region: "west" } },
      { op: "putVertex", id: "db" },
      { op: "putEdge", id: "uses", type: "READS", from: "app", to: "db" },
    ],
  };
  await call("transact", seed);
  const lease = await call("beginBackup", { id: randomUUID() });
  const change = {
    requestId: "move",
    ifRevision: 1,
    operations: [
      { op: "putVertex", id: "app", labels: ["Service"], properties: { region: "east" } },
    ],
  };
  await call("transact", change);
  await worker.dispose();
  worker = new Miniflare(config);
  const recovered = client((await worker.ready).origin, graph, key.token);
  assert.deepEqual(await recovered("transactionStatus", change), {
    state: "committed",
    revision: 2,
  });
  assert.deepEqual(await recovered("transactionStatus", seed), { state: "committed", revision: 1 });
  const replay = await recovered("transact", change);
  assert.equal(replay.revision, 2);
  const live = await recovered("find", { label: "Service", property: "region", value: "east" });
  assert.equal(live.items[0].id, "app");
  const old = await recovered("backupPage", {
    id: lease.id,
    revision: lease.revision,
    kind: "vertices",
  });
  assert.equal(old.items[0].properties.region, "west");
  const edges = await recovered("neighbors", { id: "db", direction: "in", type: "READS" });
  assert.deepEqual(
    edges.items.map((e) => e.id),
    ["uses"],
  );
  await recovered("endBackup", { id: lease.id });
  const write = await recovered("transact", {
    requestId: "new",
    ifRevision: 2,
    operations: [{ op: "deleteEdge", id: "uses" }],
  });
  assert.equal(write.revision, 3);
  console.log(
    JSON.stringify({
      frozenRevision: lease.revision,
      replayRevision: replay.revision,
      nextRevision: write.revision,
      index: true,
      edge: true,
      scopedGrant: true,
    }),
  );
} finally {
  await worker.dispose();
  await rm(root, { recursive: true, force: true });
}
