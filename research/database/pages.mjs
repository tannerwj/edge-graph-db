import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import process from "node:process";
import { base, call, request } from "../../tests/support.mjs";

const graph = process.argv[2];
assert.match(graph, /^bench-[0-9a-f-]{36}$/);
assert.ok(new URL(base).hostname.split(".")[0].endsWith("-staging"));
const health = await request(base + "/health");
const { deployment } = await health.json();
const stats = (await call(graph, "stats")).result;
assert.equal(stats.edges, 21000);
const samples = {},
  hash = createHash("sha256");
for (let i = 0; i < 23; i++) {
  const queries = [
    ["vertices", "vertices", {}],
    ["edges", "edges", {}],
    ["repeatedNeighborhood", "neighbors", { id: "hub", type: "USES", limit: 50 }],
    [
      "rotatingNeighborhood",
      "neighbors",
      { id: "v" + String(i).padStart(4, "0"), type: "USES", limit: 50 },
    ],
  ];
  for (let j = 0; j < queries.length; j++) {
    const [name, op, args] = queries[(i + j) % queries.length];
    const start = performance.now(),
      r = await call(graph, op, args),
      ms = performance.now() - start;
    assert.equal(r.status, 200);
    assert.equal(r.result.items.length, name === "rotatingNeighborhood" ? 20 : 50);
    assert.equal(r.result.revision, stats.revision);
    hash.update(JSON.stringify(r.result));
    if (i >= 3) (samples[name] ??= []).push({ ms, rows: r.profile.rowsRead });
  }
}
for (const [name, rows] of Object.entries(samples)) {
  const times = rows.map((r) => r.ms).sort((a, b) => a - b);
  samples[name] = {
    p50Ms: +times[9].toFixed(1),
    p95Ms: +times[18].toFixed(1),
    rowsRead: [...new Set(rows.map((r) => r.rows))],
    samples: rows.length,
  };
}
console.log(
  JSON.stringify(
    {
      deployment,
      revision: stats.revision,
      ingress: health.headers.get("cf-ray")?.split("-").at(-1),
      answers: hash.digest("hex"),
      samples,
    },
    null,
    2,
  ),
);
