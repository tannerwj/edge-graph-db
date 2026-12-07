import assert from "node:assert/strict";
import test from "node:test";
import { call } from "./support.mjs";

const v = (id) => ({ op: "putVertex", id });

await test("hot pages check grants and revisions across rollback, writes and replay", async () => {
  const graph = "verification-" + crypto.randomUUID();
  const tx = (requestId, operations) => call(graph, "transact", { requestId, operations });

  const args = { limit: 5, revision: 1 };
  const first = await tx("init", [v("a")]);
  assert.equal(first.result.revision, 1);
  const grant = (await call(graph, "issueKey", { name: "reader", role: "read" })).result;
  const page = (token) => call(graph, "vertices", args, token);
  assert.deepEqual(
    (await page()).result.items.map((x) => x.id),
    ["a"],
  );
  const hit = await page();
  assert.equal(hit.profile.rowsRead, 0);
  assert.equal((await page(grant.token)).profile.rowsRead, 1);
  assert.equal(
    (await tx("abort", [v("b"), { op: "putEdge", id: "bad", from: "b", to: "absent", type: "T" }]))
      .status,
    409,
  );
  assert.deepEqual((await page()).result, hit.result);
  assert.equal((await tx("init", [v("a")])).result.replayed, true);
  assert.equal((await tx("next", [v("b")])).result.revision, 2);
  assert.equal((await page()).status, 409);
  const current = await call(graph, "vertices", {});
  assert.deepEqual(
    current.result.items.map((x) => x.id),
    ["a", "b"],
  );
  await call(graph, "revokeKey", { id: grant.id });
  assert.equal((await call(graph, "vertices", {}, grant.token)).status, 403);
});

await test("ordered multi-row edge upserts roll back across a chunk boundary", async () => {
  const graph = "verification-" + crypto.randomUUID();
  const tx = (requestId, operations) => call(graph, "transact", { requestId, operations });
  await tx(
    "seed",
    ["a", "b", "c"].map((id) => ({ op: "putVertex", id })),
  );
  const edges = Array.from({ length: 20 }, (_, i) => ({
    op: "putEdge",
    id: "e" + i,
    from: "a",
    to: "b",
    type: "T",
  }));
  const replace = { ...edges[0], to: "c" };
  assert.equal(
    (await tx("batch", [...edges, replace, { op: "deleteVertex", id: "c" }])).status,
    409,
  );
  assert.equal((await call(graph, "stats")).result.edges, 0);
  assert.equal((await tx("batch", [...edges, replace])).result.revision, 2);
  const result = await call(graph, "neighbors", { id: "c", direction: "in", type: "T" });
  assert.deepEqual(
    result.result.items.map((x) => x.id),
    ["e0"],
  );
  assert.equal((await call(graph, "stats")).result.edges, 20);
});
