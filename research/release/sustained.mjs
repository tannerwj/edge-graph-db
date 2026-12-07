import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { client } from "../../scripts/graph.mjs";
import { image, impact, inventory, large } from "../recall/model.mjs";
import { target } from "../recall/staging.mjs";
import { base, request } from "../../tests/support.mjs";
const graph = target(),
  run = randomUUID(),
  rate = 100,
  seconds = 600;
const read = client(base, graph.graph, graph.read.token),
  write = client(base, graph.graph, graph.write.token);
const health = await request(base + "/health");
assert.equal(health.status, 200);
const { deployment } = await health.json();
const steps = [
  { type: "CONTAINS", direction: "in" },
  { type: "RUNS_PROD", direction: "in" },
];
const expected = [...impact(inventory(large), "codec-v1").keys()].toSorted((a, b) =>
  a.localeCompare(b),
);
const expectedHub = Array.from({ length: 100 }, (_, i) => image(i) + "-core-v1");
assert.equal(expected.length, 72);
const samples = { commitAndRead: [], hub: [], recall: [] },
  errors = {},
  pending = new Set();
let late = 0,
  full = 0;
async function operation(i, due) {
  let type;
  if (i % 50 === 0) {
    type = "commitAndRead";
    const id = "service-" + String(100 + ((i / 50) % 512)).padStart(5, "0"),
      marker = run + "-" + i;
    await write("transact", {
      requestId: marker,
      operations: [{ op: "putVertex", id, labels: ["Service"], properties: { drill: marker } }],
    });
    assert.equal((await read("get", { id })).item.properties.drill, marker);
  } else if (i % 2 === 0) {
    type = "hub";
    const r = await read("neighbors", {
      id: "core-v1",
      direction: "in",
      type: "CONTAINS",
      limit: 100,
    });
    assert.deepEqual(
      r.items.map((e) => e.id),
      expectedHub,
    );
  } else {
    type = "recall";
    const r = await read("walk", { id: "codec-v1", steps });
    assert.deepEqual(
      r.endpoints.toSorted((a, b) => a.localeCompare(b)),
      expected,
    );
  }
  samples[type].push(Math.round(performance.now() - due));
}
const start = Date.now(),
  clock = performance.now();
for (let i = 0; i < seconds * rate; i++) {
  const due = clock + (i * 1000) / rate,
    gap = due - performance.now();
  if (gap > 0) await wait(gap);
  if (performance.now() - due > 100) {
    late++;
    continue;
  }
  if (pending.size >= 64) {
    full++;
    continue;
  }
  const p = operation(i, due)
    .catch((e) => {
      const key = e.code || e.name;
      errors[key] = (errors[key] ?? 0) + 1;
    })
    .finally(() => pending.delete(p));
  pending.add(p);
}
await Promise.all(pending);
function summarize(list) {
  const sorted = list.toSorted((a, b) => a - b),
    p = (q) => sorted[Math.ceil(sorted.length * q) - 1];
  return { n: list.length, p50: p(0.5), p95: p(0.95), p99: p(0.99), max: p(1) };
}
const report = {
  deployment,
  ingress: health.headers.get("cf-ray")?.split("-").at(-1),
  start,
  end: Date.now(),
  rate,
  seconds,
  offered: seconds * rate,
  late,
  full,
  errors,
  operationLatencyMs: Object.fromEntries(
    Object.entries(samples).map(([kind, list]) => [kind, summarize(list)]),
  ),
};
console.log(JSON.stringify(report));
assert.deepEqual(errors, {});
