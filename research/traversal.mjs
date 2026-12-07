import assert from "node:assert/strict";
import process from "node:process";
import { performance } from "node:perf_hooks";
import { base, call, request } from "../tests/support.mjs";

const graph = process.argv[2];
assert.match(graph, /^bench-[0-9a-f-]{36}$/);
assert.ok(
  new URL(base).hostname.split(".")[0].endsWith("-staging") ||
    new URL(base).hostname === "localhost",
);
const health = await request(base + "/health");
assert.equal(health.status, 200);
const { deployment } = await health.json();
const stats = (await call(graph, "stats")).result;
assert.equal(stats.vertices, 1001);
assert.equal(stats.edges, 21000);
const vertices = [
  { id: "hub", depth: 0 },
  ...Array.from({ length: 1000 }, (_, i) => ({ id: "v" + String(i).padStart(4, "0"), depth: 1 })),
];
const cases = ["v0000", "v0499", "v0999", "absent", "all"];
const results = Object.fromEntries(cases.map((k) => [k, { times: [], rows: new Set() }]));
for (let round = 0; round < 33; round++) {
  for (let offset = 0; offset < cases.length; offset++) {
    const name = cases[(round + offset) % cases.length];
    const args = { id: "hub", type: "USES", depth: 1, budget: 1000 };
    if (name !== "all") args.target = name;
    const start = performance.now();
    const answer = await call(graph, "traverse", args);
    const elapsed = performance.now() - start;
    assert.equal(answer.status, 200);
    assert.equal(answer.result.revision, stats.revision);
    if (name === "all") assert.deepEqual(answer.result.vertices, vertices);
    else assert.deepEqual(answer.result.path, name === "absent" ? null : ["hub", name]);
    assert.equal(answer.result.expanded, name.startsWith("v") ? Number(name.slice(1)) + 1 : 1000);
    if (round >= 3) {
      results[name].times.push(elapsed);
      results[name].rows.add(answer.profile.rowsRead);
    }
  }
}
const samples = Object.fromEntries(
  Object.entries(results).map(([key, { times, rows }]) => {
    times.sort((a, b) => a - b);
    return [
      key,
      {
        count: times.length,
        p50Ms: +times[14].toFixed(1),
        p95Ms: +times[28].toFixed(1),
        rowsRead: [...rows],
      },
    ];
  }),
);
console.log(
  JSON.stringify(
    {
      graph,
      revision: stats.revision,
      deployment,
      date: new Date().toISOString(),
      ingress: health.headers.get("cf-ray")?.split("-").at(-1),
      samples,
    },
    null,
    2,
  ),
);
