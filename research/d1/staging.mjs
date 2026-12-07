import assert from "node:assert/strict";
import process from "node:process";
import { base, call, request } from "../../tests/support.mjs";

const graph = process.argv[2];
assert.match(graph, /^bench-[0-9a-f-]{36}$/);
assert.ok(new URL(base).hostname.split(".")[0].endsWith("-staging"));
const health = await request(base + "/health");
const { deployment } = await health.json();
const writeGraph = "bench-" + crypto.randomUUID();
const peers = Array.from({ length: 40 }, (_, i) => "v" + String(i).padStart(4, "0"));
const stats = (await call(graph, "stats")).result;
assert.equal(stats.edges, 21000);
assert.equal(stats.vertices, 1001);
assert.equal(
  (
    await call(writeGraph, "transact", {
      requestId: "fixture",
      operations: ["hub", ...peers].map((id) => ({ op: "putVertex", id })),
    })
  ).status,
  200,
);
const uses = { type: "USES" };
const cases = {
  async exampleSnapshot() {
    const data = await (await request(base + "/example")).json();
    assert.deepEqual(data.stats, { revision: 1, vertices: 8, edges: 9 });
    assert.equal(data.vertices.length, 8);
    assert.equal(data.edges.length, 9);
  },
  async walkTwoHops() {
    const r = await call(graph, "walk", { id: "v0000", steps: [uses, uses], budget: 420 });
    assert.equal(r.result.expanded, 420);
    assert.deepEqual(
      r.result.endpoints,
      Array.from({ length: 39 }, (_, i) => "v" + String(i + 2).padStart(4, "0")),
    );
    return r.profile;
  },
  async transact16Edges(round) {
    const key = "write-" + round;
    const operations = peers
      .slice(0, 16)
      .map((to) => ({ op: "putEdge", from: "hub", to, id: key + "." + to, ...uses }));
    const r = await call(writeGraph, "transact", { requestId: key, operations });
    assert.equal(r.result.revision, round + 2);
    return r.profile;
  },
};
const samples = {};
const names = Object.keys(cases);
for (let i = 0; i < 23; i++) {
  for (let j = 0; j < names.length; j++) {
    const name = names[(i + j) % names.length];
    const start = performance.now();
    const profile = await cases[name](i);
    const ms = performance.now() - start;
    if (i >= 3) (samples[name] ??= []).push({ ms, ...profile });
  }
}
assert.equal((await call(writeGraph, "stats")).result.edges, 23 * 16);
console.log(
  JSON.stringify(
    {
      deployment,
      date: new Date().toISOString(),
      ingress: health.headers.get("cf-ray")?.split("-").at(-1),
      revision: stats.revision,
      samples,
    },
    null,
    2,
  ),
);
