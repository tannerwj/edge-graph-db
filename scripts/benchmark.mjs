import { accessHeaders } from "./access.mjs";
import assert from "node:assert/strict";
import { setTimeout as delay } from "node:timers/promises";
import { performance } from "node:perf_hooks";
import { readFile } from "node:fs/promises";
import { nodeId, ringOperations } from "./benchmark-ring.mjs";
import { client } from "./graph.mjs";

const url = new URL(process.env.GRAPH_URL);
if (!url.hostname.split(".")[0].endsWith("-staging") && url.hostname !== "localhost")
  throw Error("Use this benchmark on local or staging.");
const key = JSON.parse(await readFile(process.env.GRAPH_KEY_FILE, "utf8")).OWNER_KEY;
const graph = "bench-" + crypto.randomUUID();
const access = accessHeaders(url);
const call = client(url, graph, key);
const ops = ringOperations(),
  begin = performance.now();
for (let i = 0; i < ops.length; i += 128)
  await call("transact", { requestId: "batch-" + i, operations: ops.slice(i, i + 128) });
const ingestSeconds = (performance.now() - begin) / 1000;
const stats = await call("stats", {});
assert.equal(stats.edges, 21000);
assert.equal(stats.vertices, 1001);
const health = await fetch(new URL("/health", url), { headers: access, redirect: "error" });
const ray = health.headers.get("cf-ray");
const version = (await health.json()).deployment;
const endpoint = new URL("/v1/graphs/" + graph + "/neighbors", url);
const payload = JSON.stringify({ id: "hub", type: "USES", limit: 50 });
async function page() {
  const res = await fetch(endpoint, {
    method: "POST",
    redirect: "error",
    headers: { ...access, Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: payload,
  });
  if (!res.ok) throw Error("HTTP " + res.status);
  const r = await res.json();
  assert.equal(r.result.items.length, 50);
  for (let i = 0; i < 50; i++) assert.equal(r.result.items[i].to, nodeId(i));
  return r.profile.rowsRead;
}
for (let i = 0; i < 10; i++) await page();
function pct(values, q) {
  return Number(values[Math.max(0, Math.ceil(q * values.length) - 1)]?.toFixed(1));
}
async function wave(rate, seconds) {
  const latencies = [],
    scheduling = [],
    errors = new Map(),
    counts = new Set(),
    pending = new Set();
  const start = performance.now();
  for (let i = 0; i < seconds * rate; i++) {
    const due = start + (i * 1000) / rate;
    if (due > performance.now()) await delay(due - performance.now());
    const sent = performance.now();
    scheduling.push(Math.max(0, sent - due));
    const work = page()
      .then((n) => {
        latencies.push(performance.now() - sent);
        return counts.add(n);
      })
      .catch((e) => {
        errors.set(e.message, (errors.get(e.message) || 0) + 1);
      });
    pending.add(work);
    void work.finally(() => pending.delete(work));
  }
  await Promise.all(pending);
  const duration = (performance.now() - start) / 1000;
  latencies.sort((a, b) => a - b);
  scheduling.sort((a, b) => a - b);
  return {
    offeredRps: rate,
    seconds,
    successes: latencies.length,
    errors: Object.fromEntries(errors),
    completedRps: Number((latencies.length / duration).toFixed(1)),
    p50Ms: pct(latencies, 0.5),
    p95Ms: pct(latencies, 0.95),
    p99Ms: pct(latencies, 0.99),
    scheduleLagP99Ms: pct(scheduling, 0.99),
    rowsRead: [...counts],
  };
}
const waves = [];
for (const rate of [25, 100, 100]) waves.push(await wave(rate, 15));
console.log(
  JSON.stringify(
    {
      date: new Date().toISOString(),
      url: url.origin,
      graph,
      version,
      ingress: ray?.split("-").at(-1),
      stats,
      ingestSeconds,
      waves,
    },
    null,
    2,
  ),
);
if (waves.some((w) => Object.keys(w.errors).length)) process.exitCode = 1;
