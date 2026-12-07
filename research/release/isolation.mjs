import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { setTimeout as wait } from "node:timers/promises";
import { request, base, call } from "../../tests/support.mjs";
assert.match(base, /^https:\/\/[a-z0-9-]+-staging\./);
const origin = await request(base + "/health");
assert.equal(origin.status, 200);
const ingress = origin.headers.get("cf-ray")?.split("-").at(-1);
async function stats(graph, token) {
  const start = performance.now();
  const v = await call(graph, "stats", {}, token);
  assert.equal(v.status, 200);
  assert.deepEqual([v.result.vertices, v.result.edges], [0, 0]);
  return Math.round(performance.now() - start);
}
function summary(values) {
  values = values.toSorted((a, b) => a - b);
  const at = (q) => values[Math.ceil(q * values.length) - 1];
  return { n: values.length, p50: at(0.5), p95: at(0.95), p99: at(0.99), max: at(1) };
}
const first = [],
  repeat = [];
for (let i = 0; i < 16; i++) {
  const graph = "release-cold-" + randomUUID();
  first.push(await stats(graph));
  repeat.push(await stats(graph));
}
const graph = "release-control-" + randomUUID();
const grant = await call(graph, "issueKey", { name: "quiet-tenant", role: "read" });
assert.equal(grant.status, 200);
const start = Date.now(),
  values = [];
try {
  for (let i = 0; i < 300; i++) {
    const gap = start + i * 500 - Date.now();
    if (gap > 0) await wait(gap);
    values.push(await stats(graph, grant.result.token));
  }
} finally {
  assert.equal((await call(graph, "revokeKey", { id: grant.result.id })).status, 200);
  assert.equal((await call(graph, "stats", {}, grant.result.token)).status, 403);
}
console.log(
  JSON.stringify({
    ingress,
    first: summary(first),
    immediateRepeat: summary(repeat),
    control: { start, end: Date.now(), latency: summary(values), samples: values },
  }),
);
