import manifest from "../package.json" with { type: "json" };
import assert from "node:assert/strict";
import { base, call, request } from "./support.mjs";
const health = await request(base + "/health");
assert.equal(health.status, 200);
const metadata = await health.json();
assert.equal(metadata.ready, true);
assert.equal(metadata.version, manifest.version);
const ready = await request(base + "/ready");
assert.equal(ready.status, 200);
assert.deepEqual(await ready.json(), { ready: true, deployment: metadata.deployment });
if (process.env.EXPECT_VERSION) assert.equal(metadata.deployment, process.env.EXPECT_VERSION);
const graph = "smoke-" + crypto.randomUUID();
const seed = await call(graph, "transact", {
  requestId: "first",
  operations: [
    { op: "putVertex", id: "client", labels: ["Service"], properties: { active: true } },
    { op: "putVertex", id: "library" },
    { op: "putEdge", id: "dependency", from: "client", type: "DEPENDS_ON", to: "library" },
  ],
});
assert.equal(seed.result?.revision, 1);
const reader = await call(graph, "issueKey", { name: "smoke-reader", role: "read" });
const reverse = await call(
  graph,
  "neighbors",
  { id: "library", direction: "in", type: "DEPENDS_ON", peer: "client", includeVertices: true },
  reader.result.token,
);
assert.deepEqual(
  reverse.result.items.map((row) => row.from),
  ["client"],
);
assert.deepEqual(
  reverse.result.vertices.map((v) => v.id),
  ["client"],
);
const active = await call(
  graph,
  "find",
  { label: "Service", property: "active", value: true },
  reader.result.token,
);
assert.deepEqual(
  active.result.items.map((v) => v.id),
  ["client"],
);
const steps = [
  { type: "DEPENDS_ON", direction: "in" },
  { type: "DEPENDS_ON", direction: "out" },
];
const walked = await call(graph, "walk", { id: "library", steps }, reader.result.token);
assert.deepEqual(walked.result.endpoints, ["library"]);
assert.deepEqual(
  walked.result.hops.map((h) => h.edgesExamined),
  [1, 1],
);
const limited = await call(graph, "walk", { id: "library", steps, budget: 1 }, reader.result.token);
assert.equal(limited.status, 422);
assert.equal(limited.error.details.hops[1].verticesReached, 0);
const bulk = await call(
  graph,
  "getMany",
  { ids: ["library", "absent", "client"], revision: 1 },
  reader.result.token,
);
assert.deepEqual(
  bulk.result.items.map((item) => item?.id ?? null),
  ["library", null, "client"],
);
const failed = await call(graph, "transact", {
  requestId: "rollback",
  operations: [
    { op: "putVertex", id: "temporary" },
    { op: "putEdge", id: "invalid", from: "temporary", to: "absent", type: "DEPENDS_ON" },
  ],
});
assert.equal(failed.status, 409);
assert.deepEqual(
  (await call(graph, "getMany", { ids: ["temporary"] }, reader.result.token)).result,
  { revision: 1, items: [null] },
);
await call(graph, "revokeKey", { id: reader.result.id });
assert.equal((await call(graph, "stats", {}, reader.result.token)).status, 403);
const example = await request(base + "/example").then((r) => r.json());
assert.equal(example.edges.length, 9);
console.log(
  JSON.stringify({
    url: base,
    version: metadata.deployment,
    health: health.status,
    graph,
    reverseEdges: reverse.result.items.length,
    revocation: "passed",
  }),
);
