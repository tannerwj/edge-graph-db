import assert from "node:assert/strict";
import { versions } from "node:process";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { once } from "node:events";
import { isMainThread, parentPort, Worker } from "node:worker_threads";
import { cohort, common, impact, inventory, large, recalled, unused } from "./model.mjs";
import { digest, meter, pathScan, route, summary } from "./impact.mjs";
import { health, invoke, target } from "./staging.mjs";

const t = target();
await health(t);
const stats = (await invoke(t, "stats")).result;
assert.deepEqual([stats.vertices, stats.edges], [30020, 172032]);
const tables = inventory(large);
const imageFor = new Map(tables.services.map((s) => [s.id, s.prod]));
const cases = [unused, recalled, cohort(0)];
const reference = new Map([...cases, common].map((pkg) => [pkg, impact(tables, pkg)]));
const paths = (pkg, limit) =>
  pathScan(meter(t), pkg, limit, reference.get(pkg), imageFor, stats.revision);

async function selective() {
  const results = [];
  for (const [k, pkg] of cases.entries()) {
    const counts = { bulk: [], path: [] };
    for (let n = 0; n < 33; n++) {
      for (const method of (n + k) % 2 ? ["bulk", "path"] : ["path", "bulk"]) {
        const started = performance.now();
        const r =
          method === "path" ? await paths(pkg, 1024) : await route(t, pkg, reference.get(pkg));
        const checksum = method === "path" ? r.digest : digest(r.owners);
        assert.equal(checksum, digest(reference.get(pkg)));
        if (method === "bulk") assert.equal(r.revision, stats.revision);
        if (n >= 3)
          counts[method].push({
            ms: performance.now() - started,
            rows: r.rows,
            requests: r.requests,
          });
      }
    }
    for (const [method, items] of Object.entries(counts)) {
      results.push({
        pkg,
        services: reference.get(pkg).size,
        method,
        n: items.length,
        latencyMs: summary(items.map((x) => x.ms)),
        rows: [...new Set(items.map((x) => x.rows))],
        requests: [...new Set(items.map((x) => x.requests))],
        digest: digest(reference.get(pkg)),
      });
    }
  }
  return results;
}

const seconds = 12,
  rate = 25;
async function foreground(start) {
  const pending = new Set(),
    latencies = [],
    lags = [],
    failures = [];
  let dropped = 0;
  for (let i = 0; i < rate * seconds; i++) {
    const due = start + (i * 1000) / rate;
    await delay(Math.max(0, due - Date.now()));
    const lag = Math.max(0, Date.now() - due);
    lags.push(lag);
    if (pending.size >= 64) {
      dropped++;
      continue;
    }
    const begun = performance.now();
    const item = paths(recalled, 1024)
      .then(() => {
        return latencies.push(lag + performance.now() - begun);
      })
      .catch((e) => failures.push(e.message));
    pending.add(item);
    void item.finally(() => pending.delete(item));
  }
  await Promise.all(pending);
  assert.deepEqual(failures, []);
  assert.equal(latencies.length + dropped, rate * seconds);
  return { latencies, lags, dropped };
}

async function exporter() {
  const command = once(parentPort, "message");
  parentPort.postMessage("ready", []);
  const [{ limit, start, end }] = await command;
  await delay(Math.max(0, start - Date.now()));
  const scans = [];
  while (Date.now() < end) {
    const r = await paths(common, limit);
    scans.push({
      ms: r.ms,
      firstPageMs: r.firstPageMs,
      requests: r.requests,
      rows: r.rows,
      digest: r.digest,
    });
  }
  parentPort.postMessage(scans, []);
}
async function wave(limit) {
  const worker = limit ? new Worker(new URL(import.meta.url)) : null;
  try {
    if (worker) assert.deepEqual(await once(worker, "message"), ["ready"]);
    const done = worker ? once(worker, "message") : Promise.resolve([[]]);
    const start = Date.now() + 100;
    worker?.postMessage({ limit, start, end: start + seconds * 1000 }, []);
    const [[scans], readers] = await Promise.all([done, foreground(start)]);
    return { limit, scans, ...readers };
  } finally {
    await worker?.terminate();
  }
}
if (!isMainThread) {
  await exporter();
} else {
  const selectiveResults = await selective();
  console.error("Compared all three worklist sizes.");
  const waves = [];
  for (const order of [
    [0, 256, 1024],
    [256, 1024, 0],
    [1024, 0, 256],
  ]) {
    for (const limit of order) {
      const w = await wave(limit);
      waves.push(w);
      console.error(
        "page size",
        limit,
        "reader p95",
        summary(w.latencies).p95,
        "completed exports",
        w.scans.length,
      );
    }
  }
  const results = [0, 256, 1024].map((limit) => {
    const matching = waves.filter((w) => w.limit === limit);
    return {
      limit,
      latencyMs: summary(matching.flatMap((w) => w.latencies)),
      scheduleLagMs: summary(matching.flatMap((w) => w.lags)),
      completed: matching.reduce((n, w) => n + w.latencies.length, 0),
      dropped: matching.reduce((n, w) => n + w.dropped, 0),
      waves: matching.map((w) => ({
        readerMs: summary(w.latencies),
        completed: w.latencies.length,
        dropped: w.dropped,
        scans: w.scans,
      })),
    };
  });
  assert.equal((await invoke(t, "stats")).result.revision, stats.revision);
  await health(t);
  console.log(
    JSON.stringify(
      {
        utc: new Date().toISOString(),
        node: versions.node,
        ingress: t.ingress,
        version: t.version,
        revision: stats.revision,
        vertices: stats.vertices,
        edges: stats.edges,
        seconds,
        rate,
        selective: selectiveResults,
        coexistence: results,
      },
      null,
      2,
    ),
  );
}
