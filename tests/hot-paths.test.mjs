import assert from "node:assert/strict";
import test from "node:test";
import { call } from "./support.mjs";

const v = (id) => ({ op: "putVertex", id });
const putVertex = (item) => ({ op: "putVertex", ...item });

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

await test("relationship checks probe each distinct ID once and preserve input order", async () => {
  const graph = "presence-" + crypto.randomUUID();
  const edge = { op: "putEdge", from: "b", to: "a", type: "USES" };
  const seed = await call(graph, "transact", {
    requestId: "seed",
    operations: [v("a"), v("b"), { ...edge, id: "1" }, { ...edge, id: "2" }],
  });
  const check = (ids) =>
    call(graph, "relationshipPresence", { ids, type: "USES", revision: seed.result.revision });
  const expected = [
    { id: "b", state: "connected" },
    { id: "missing", state: "missing" },
    { id: "a", state: "unconnected" },
  ];
  const unique = await check(expected.map((item) => item.id));
  const repeated = Array.from({ length: 64 }, (_, i) => expected[i % expected.length]);
  const batch = await check(repeated.map((item) => item.id));
  assert.deepEqual(batch.result.items, repeated);
  assert.equal(batch.profile.rowsRead, unique.profile.rowsRead);
});

await test("path pages read only the requested branch of a parallel relationship", async () => {
  const graph = "paths-" + crypto.randomUUID();
  const links = Array.from({ length: 12 }, (_, i) => ({
    op: "putEdge",
    id: "edge-" + i,
    from: "hub",
    to: "peer",
    type: "LINK",
  }));
  await call(graph, "transact", {
    requestId: "seed",
    operations: [
      v("root"),
      v("hub"),
      v("peer"),
      { op: "putEdge", id: "entry", from: "root", to: "hub", type: "START" },
      ...links,
    ],
  });
  const page = await call(graph, "pathPage", {
    id: "root",
    steps: [{ type: "START" }, { type: "LINK" }],
    limit: 1,
  });
  assert.deepEqual(page.result.items, [{ vertices: ["hub", "peer"], edges: ["entry", "edge-0"] }]);
  assert.equal(page.result.work, 2);
  // Allow one prefetched row per open SQLite cursor in addition to the start and path.
  assert.ok(page.profile.rowsRead <= 5, JSON.stringify(page.profile));
});

await test("preview reuses the original vertex only until the first edit", async () => {
  const graph = "preview-" + crypto.randomUUID();
  const originals = Array.from({ length: 8 }, (_, i) => ({
    id: "v" + i,
    labels: ["Old"],
    properties: { name: "original" },
  }));
  await call(graph, "transact", { requestId: "seed", operations: originals.map(putVertex) });
  const preview = (operations) => call(graph, "preview", { ifRevision: 1, operations });
  const unchanged = await preview(originals.map(putVertex));
  assert.deepEqual(unchanged.result.before.vertices, originals);
  assert.deepEqual(unchanged.result.after.vertices, originals);
  assert.ok(unchanged.profile.rowsRead <= 2 * originals.length, JSON.stringify(unchanged.profile));

  const temporary = { id: "v0", labels: ["Temp"], properties: { name: "changed" } };
  const edits = [
    putVertex(temporary),
    putVertex(originals[0]),
    { op: "deleteVertex", id: "v1" },
    putVertex(originals[1]),
    putVertex({ ...temporary, id: "v2" }),
    { op: "deleteVertex", id: "v2" },
  ];
  const review = await preview(edits);
  assert.deepEqual(review.result.before.vertices, originals.slice(0, 3));
  assert.deepEqual(review.result.after.vertices, [originals[0], originals[1], null]);
  assert.deepEqual((await call(graph, "vertices")).result.items, originals);
  assert.equal((await call(graph, "stats")).result.revision, 1);
});

await test("overview returns one revision and keeps the role scoped on a warm graph", async () => {
  const graph = "overview-" + crypto.randomUUID();
  const grant = async (role) => (await call(graph, "issueKey", { name: role, role })).result;
  const reader = await grant("read");
  const writer = await grant("write");
  const overview = (token, limit = 1) => call(graph, "overview", { limit }, token);
  const seed = await call(graph, "transact", {
    requestId: "seed",
    operations: [v("b"), v("a"), { op: "putEdge", id: "link", type: "USES", from: "a", to: "b" }],
  });
  assert.equal(seed.result.revision, 1);
  const initial = await overview();
  assert.deepEqual(initial.result, {
    role: "owner",
    stats: { revision: 1, vertices: 2, edges: 1 },
    vertices: [{ id: "a", labels: [], properties: {} }],
    edges: [{ id: "link", from: "a", to: "b", type: "USES", properties: {} }],
  });
  assert.equal((await overview(writer.token)).result.role, "write");
  assert.equal((await overview(reader.token)).result.role, "read");
  assert.equal((await overview(reader.token)).profile.rowsRead, 1);
  assert.equal((await overview(reader.token, 2)).result.vertices.length, 2);
  assert.equal((await overview(reader.token, 101)).status, 400);
  await call(graph, "transact", { requestId: "new", operations: [v("0")] }, writer.token);
  const updated = (await overview(reader.token)).result;
  assert.deepEqual(updated.stats, { revision: 2, vertices: 3, edges: 1 });
  assert.equal(updated.vertices[0].id, "0");
  await call(graph, "revokeKey", { id: reader.id });
  assert.equal((await overview(reader.token)).status, 403);
});

await test("transaction status checks the exact batch and caller without committing it", async () => {
  const graph = "receipt-" + crypto.randomUUID();
  const issue = async (role) => (await call(graph, "issueKey", { role, name: role })).result;
  const writer = await issue("write");
  const other = await issue("write");
  const reader = await issue("read");
  const batch = { requestId: "install", ifRevision: 0, operations: [v("candidate")] };
  const status = (body = batch, token = writer.token) =>
    call(graph, "transactionStatus", body, token);
  assert.deepEqual((await status()).result, { state: "unknown" });
  assert.equal((await status({ requestId: batch.requestId })).status, 400);
  assert.equal((await call(graph, "stats")).result.revision, 0);
  assert.equal((await call(graph, "transact", batch, writer.token)).result.revision, 1);
  await call(graph, "transact", { requestId: "later", operations: [v("next")] });
  const receipt = await status({
    operations: batch.operations,
    ifRevision: 0,
    requestId: "install",
  });
  assert.deepEqual(receipt.result, { state: "committed", revision: 1 });
  assert.equal(receipt.profile.rowsWritten, 0);
  assert.equal((await status({ ...batch, operations: [v("other")] })).status, 409);
  assert.equal((await status({ ...batch, ifRevision: 1 })).status, 409);
  assert.deepEqual((await status(batch, other.token)).result, { state: "unknown" });
  assert.equal((await status(batch, reader.token)).status, 403);
  assert.equal((await call(graph, "stats")).result.revision, 2);
  await call(graph, "revokeKey", { id: writer.id });
  assert.equal((await status()).status, 403);
});

await test("bulk vertex writes preserve events, indexes, backup and rollback across groups", async () => {
  const graph = "vertices-" + crypto.randomUUID();
  const tx = (requestId, operations) => call(graph, "transact", { requestId, operations });
  const rows = Array.from({ length: 128 }, (_, i) => v("item" + String(i).padStart(3, "0")));
  const seed = await tx("start", rows);
  assert.equal(seed.result.revision, 1);
  assert.ok(seed.profile.sqlCalls <= 14, JSON.stringify(seed.profile));
  const original = (await call(graph, "get", { id: "item000" })).result.item;
  const put = (name) => ({ ...rows[0], labels: [name], properties: { name } });
  const edits = [put("transient"), put("changed"), ...rows.slice(1, 41), put("final")];
  const fixed = await call(graph, "beginBackup", { id: "before" });
  assert.equal(fixed.result.revision, 1);
  const invalid = { op: "putEdge", id: "bad", type: "USES", from: "item000", to: "absent" };
  assert.equal((await tx("failed", [...edits, invalid])).status, 409);
  assert.deepEqual((await call(graph, "get", { id: "item000" })).result.item, original);
  assert.equal((await tx("change", edits)).result.revision, 2);
  const result = await call(graph, "changes", { since: 1 });
  assert.deepEqual(
    result.result.items[0].events,
    edits.map(({ op, id }) => ({ op, id })),
  );
  for (const name of ["transient", "changed", "final"]) {
    const keys = name === "final" ? ["item000"] : [];
    assert.deepEqual((await call(graph, "vertexIds", { label: name })).result.items, keys);
    assert.deepEqual(
      (await call(graph, "vertexIds", { property: "name", value: name })).result.items,
      keys,
    );
  }
  const archived = await call(graph, "backupPage", {
    id: "before",
    revision: 1,
    kind: "vertices",
    limit: 1,
  });
  assert.deepEqual(archived.result.items, [original]);
  await call(graph, "endBackup", { id: "before" });
});

await test("batches bound label and scalar writes and validate overwritten inputs", async () => {
  const graph = "indexes-" + crypto.randomUUID();
  const labels = Array.from({ length: 8 }, (_, i) => "L" + i);
  const properties = Object.fromEntries(Array.from({ length: 32 }, (_, i) => ["p" + i, i]));
  const operations = Array.from({ length: 32 }, (_, i) =>
    putVertex({ id: "v" + i, labels, properties }),
  );
  const bad = { ...operations[0], labels: [...labels, "extraneous"] };
  const invalid = await call(graph, "transact", {
    requestId: "fail",
    operations: [bad, ...operations],
  });
  assert.equal(invalid.status, 400);
  const batch = await call(graph, "transact", { requestId: "write", operations });
  assert.equal(batch.result.revision, 1);
  assert.ok(batch.profile.sqlCalls <= 46, JSON.stringify(batch.profile));
  const result = await call(graph, "vertexIds", { label: "L7", property: "p31", value: 31 });
  assert.deepEqual(
    result.result.items,
    operations.map((op) => op.id).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0)),
  );
  const same = await call(graph, "transact", { requestId: "unchanged", operations });
  assert.ok(same.profile.sqlCalls <= 6, JSON.stringify(same.profile));
});
