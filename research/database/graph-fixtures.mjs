import assert from "node:assert/strict";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import process from "node:process";
import { access, base, call, request } from "../../tests/support.mjs";
import { ringOperations } from "../../scripts/benchmark-ring.mjs";

const [action, manifest] = process.argv.slice(2);
assert.ok(
  ["create", "cleanup"].includes(action) && manifest,
  "Use create|cleanup and an ignored manifest path",
);
assert.ok(path.resolve(manifest).startsWith(path.resolve(".local") + path.sep));
assert.match(base, /^https:\/\/[a-z0-9-]+-staging\.[a-z0-9.-]+$/);
async function checked(graph, op, args, token) {
  const reply = await call(graph, op, args, token);
  assert.equal(reply.status, 200, op + ": " + JSON.stringify(reply.error));
  return reply.result;
}
const save = (data) => writeFileSync(manifest, JSON.stringify(data), { mode: 0o600 });
async function create() {
  const response = await request(base + "/health");
  assert.equal(response.status, 200);
  const version = (await response.json()).deployment;
  const data = {
    base,
    access,
    version,
    ingress: response.headers.get("cf-ray")?.split("-").at(-1),
    graphs: Array.from({ length: 4 }, () => ({ id: "bench-" + crypto.randomUUID() })),
  };
  mkdirSync(path.dirname(manifest), { recursive: true });
  writeFileSync(manifest, JSON.stringify(data), { flag: "wx", mode: 0o600 });
  const ops = ringOperations();
  for (const graph of data.graphs) {
    const initial = await checked(graph.id, "stats", {});
    assert.equal(initial.revision, 0);
    for (const role of ["read", "write"]) {
      graph[role] = await checked(graph.id, "issueKey", { name: "study-" + role, role });
      save(data);
    }
    for (let i = 0; i < ops.length; i += 128) {
      await checked(graph.id, "transact", {
        requestId: "seed-" + i,
        operations: ops.slice(i, i + 128),
      });
    }
    const stats = await checked(graph.id, "stats", {});
    assert.deepEqual([stats.vertices, stats.edges, stats.revision], [1001, 21000, 172]);
  }
}
async function empty(graph, kind, op) {
  for (;;) {
    const page = await checked(graph.id, kind, { limit: 100 }, graph.write.token);
    if (!page.items.length) return;
    await checked(
      graph.id,
      "transact",
      {
        requestId: crypto.randomUUID(),
        ifRevision: page.revision,
        operations: page.items.map(({ id }) => ({ op, id })),
      },
      graph.write.token,
    );
  }
}
async function cleanup() {
  const data = JSON.parse(readFileSync(manifest, "utf8"));
  assert.equal(data.base, base);
  assert.equal(data.graphs.length, 4);
  for (const graph of data.graphs) assert.match(graph.id, /^bench-[a-f0-9-]{36}$/);
  const results = await Promise.allSettled(data.graphs.map(clearFixture));
  const errors = results.filter((result) => result.status === "rejected");
  if (errors.length)
    throw new AggregateError(
      errors.map((error) => error.reason),
      "Fixture cleanup failed",
    );
}

async function clearFixture(graph) {
  const grants = await checked(graph.id, "keys", {});
  if (
    graph.write &&
    grants.items.some((g) => g.id === graph.write.id && g.name === "study-write")
  ) {
    await empty(graph, "edges", "deleteEdge");
    await empty(graph, "vertices", "deleteVertex");
  }
  for (const role of ["read", "write"]) {
    if (!graph[role]) continue;
    await checked(graph.id, "revokeKey", { id: graph[role].id });
    assert.equal((await call(graph.id, "stats", {}, graph[role].token)).status, 403);
  }
  const stats = await checked(graph.id, "stats", {});
  assert.deepEqual(
    [stats.vertices, stats.edges],
    [0, 0],
    "Verify that this partial fixture is empty",
  );
}
if (action === "create") await create();
else await cleanup();
