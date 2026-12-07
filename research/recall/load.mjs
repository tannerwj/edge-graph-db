import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { setTimeout as delay } from "node:timers/promises";
import { cohort, impact, inventory, large, recalled, unused } from "./model.mjs";
import { target, health, invoke } from "./staging.mjs";
import { route, summary } from "./impact.mjs";

const t = target();
await health(t);
const stats = (await invoke(t, "stats")).result;
assert.equal(stats.edges, large * 168);
const tables = inventory(large);
const answers = new Map(
  [recalled, unused, ...Array.from({ length: 64 }, (_, i) => cohort(i))].map((pkg) => [
    pkg,
    impact(tables, pkg),
  ]),
);
function choice(i) {
  const slot = i % 10;
  if (slot < 5) return recalled;
  if (slot === 9) return unused;
  return cohort((Math.floor(i / 10) * 4 + slot - 5) % 64);
}
async function wave(rate, seconds) {
  const startUTC = new Date().toISOString(),
    start = performance.now(),
    pending = new Set(),
    lag = [],
    completed = [];
  let dropped = 0,
    peak = 0,
    errors = 0,
    firstError;
  for (let i = 0; i < rate * seconds; i++) {
    const due = start + (i * 1000) / rate;
    if (performance.now() < due) await delay(due - performance.now());
    lag.push(Math.max(0, performance.now() - due));
    if (pending.size >= 128) {
      dropped++;
      continue;
    }
    const pkg = choice(i);
    const item = route(t, pkg, answers.get(pkg))
      .then((r) => {
        assert.equal(r.revision, stats.revision);
        return completed.push({ pkg, ms: r.ms, requests: r.requests, rows: r.rows });
      })
      .catch((e) => {
        errors++;
        firstError ??= e.message;
      });
    pending.add(item);
    peak = Math.max(peak, pending.size);
    void item.finally(() => pending.delete(item));
  }
  await Promise.all(pending);
  assert.equal(errors, 0, firstError);
  assert.equal(completed.length + dropped, rate * seconds);
  const byType = {};
  for (const [name, filter] of [
    ["selective", (x) => x.pkg === recalled],
    ["module", (x) => x.pkg.startsWith("module-")],
    ["unused", (x) => x.pkg === unused],
  ]) {
    const a = completed.filter(filter);
    byType[name] = { count: a.length, latencyMs: summary(a.map((x) => x.ms)) };
  }
  return {
    startUTC,
    rate,
    seconds,
    completed: completed.length,
    errors,
    dropped,
    peakInFlight: peak,
    elapsedSeconds: (performance.now() - start) / 1000,
    requests: completed.reduce((n, x) => n + x.requests, 0),
    rows: completed.reduce((n, x) => n + x.rows, 0),
    latencyMs: summary(completed.map((x) => x.ms)),
    scheduleLagMs: summary(lag),
    byType,
  };
}
await wave(5, 2);
const waves = [];
for (const rate of [25, 100, 200]) {
  const result = await wave(rate, 30);
  waves.push(result);
  console.error("Finished wave", rate, "completed", result.completed, "dropped", result.dropped);
  if (result.dropped) break;
}
console.log(
  JSON.stringify({ version: t.version, ingress: t.ingress, revision: stats.revision, waves }),
);
