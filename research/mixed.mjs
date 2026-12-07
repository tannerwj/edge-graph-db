import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { base, call, request } from "../tests/support.mjs";

const graph = process.argv[2];
assert.match(graph, /^bench-[0-9a-f-]{36}$/);
assert.ok(
  new URL(base).hostname.split(".")[0].endsWith("-staging") ||
    new URL(base).hostname === "localhost",
);
const stats = (await call(graph, "stats")).result;
assert.equal(stats.edges, 21_000);
assert.equal(stats.vertices, 1_001);
assert.equal(stats.revision, 172);
const health = await request(base + "/health");
const { deployment } = await health.json();
const observed = { pairRead: [], commit: [], verifyIncoming: [] };
const lag = [];
const failures = [];
const pending = [];
const rate = 100,
  seconds = 15;
async function measured(name, op, args, check) {
  const start = performance.now();
  const result = await call(graph, op, args);
  const elapsed = performance.now() - start;
  assert.equal(result.status, 200, op + " status " + result.status);
  check(result.result);
  observed[name].push(elapsed);
}
const nodeId = (n) => "v" + String(n).padStart(4, "0");
async function operation(i) {
  if (i % 10 !== 0) {
    const id = i % 1000;
    return measured(
      "pairRead",
      "neighbors",
      { id: "hub", peer: nodeId(id), type: "USES" },
      (page) => {
        assert.deepEqual(page.items, [
          { id: "hub-" + id, from: "hub", type: "USES", to: nodeId(id), properties: {} },
        ]);
      },
    );
  }
  const id = "mixed-" + i,
    dst = nodeId(i / 10);
  const edge = { id, from: "hub", to: dst, type: "PROBE", properties: {} };
  let revision;
  await measured(
    "commit",
    "transact",
    { requestId: id, operations: [{ op: "putEdge", ...edge }] },
    (receipt) => {
      assert.equal(receipt.replayed, false);
      revision = receipt.revision;
    },
  );
  await measured(
    "verifyIncoming",
    "neighbors",
    { id: dst, peer: "hub", direction: "in", type: "PROBE" },
    (page) => {
      assert.ok(page.revision >= revision);
      assert.deepEqual(page.items, [edge]);
    },
  );
}
const start = performance.now();
for (let i = 0; i < rate * seconds; i++) {
  const due = start + (i * 1000) / rate;
  if (due > performance.now()) await delay(due - performance.now());
  lag.push(Math.max(0, performance.now() - due));
  pending.push(operation(i).catch((e) => failures.push({ i, error: e.name })));
}
await Promise.all(pending);
const duration = (performance.now() - start) / 1000;
function summarize(values) {
  const sorted = values.toSorted((a, b) => a - b);
  const p = (q) => Number(sorted[Math.ceil(q * sorted.length) - 1]?.toFixed(1));
  return { count: values.length, p50Ms: p(0.5), p95Ms: p(0.95), p99Ms: p(0.99) };
}
const final = (await call(graph, "stats")).result;
console.log(
  JSON.stringify(
    {
      date: new Date().toISOString(),
      graph,
      deployment,
      ingress: health.headers.get("cf-ray")?.split("-").at(-1),
      initial: stats,
      final,
      offeredOperationsPerSecond: rate,
      seconds,
      duration,
      failures,
      scheduling: summarize(lag),
      results: Object.fromEntries(Object.entries(observed).map(([k, v]) => [k, summarize(v)])),
    },
    null,
    2,
  ),
);
assert.deepEqual(failures, []);
assert.equal(final.edges, stats.edges + 150);
assert.equal(final.revision, stats.revision + 150);
