import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { base, request } from "../../tests/support.mjs";
import { common, impact, inventory, large, recalled, unused } from "./model.mjs";
import { digest, meter, paged, pathScan, summary } from "./impact.mjs";
import { invoke, target } from "./staging.mjs";

const t = target();
const response = await request(base + "/health");
assert.equal(response.status, 200);
const release = await response.json();
assert.equal(release.deployment, t.version);
const ingress = response.headers.get("cf-ray").split("-").at(-1);
const stats = (await invoke(t, "stats")).result;
assert.equal(stats.edges, large * 168);
const tables = inventory(large);
const imageFor = new Map(tables.services.map((s) => [s.id, s.prod]));
const expected = impact(tables, common);

const scan = (pkg, limit, reference) =>
  pathScan(meter(t), pkg, limit, reference, imageFor, stats.revision);
const checks = [];
for (const pkg of [recalled, unused])
  checks.push({ pkg, ...(await scan(pkg, 1024, impact(tables, pkg))) });
const samples = [];
for (const methods of [
  ["legacy", "pathPage"],
  ["pathPage", "legacy"],
  ["legacy", "pathPage"],
]) {
  for (const method of methods) {
    const result =
      method === "legacy"
        ? await paged(t, common, stats.revision, expected)
        : await scan(common, 1024, expected);
    assert.equal(result.digest, digest(expected));
    samples.push({ method, ...result });
    console.error(method, Math.round(result.ms), "ms", result.requests, "calls");
  }
}
const pageSizes = [];
for (const limit of [256, 512]) pageSizes.push(await scan(common, limit, expected));
const parents = tables.images
  .filter((i) => i.components.includes(recalled))
  .sort((a, b) => a.id.localeCompare(b.id));
const controls = {};
for (const [name, rules, reference] of [
  [
    "branching",
    [{ type: "CONTAINS", direction: "in" }, { type: "CONTAINS" }],
    parents.flatMap((i) => i.components.toSorted().map((pkg) => [i.id, pkg])),
  ],
  ["noChildren", [{ type: "CONTAINS", direction: "in" }, { type: "MISSING" }], []],
]) {
  const times = [],
    reads = new Set();
  for (let i = 0; i < 13; i++) {
    const start = performance.now();
    const r = await invoke(t, "pathPage", { id: recalled, steps: rules, limit: 1024 });
    const ms = performance.now() - start;
    assert.equal(r.result.revision, stats.revision);
    assert.equal(r.result.next, null);
    assert.deepEqual(
      r.result.items.map((path) => path.vertices),
      reference,
    );
    if (i >= 3) {
      times.push(ms);
      reads.add(r.profile.rowsRead);
    }
  }
  controls[name] = {
    paths: reference.length,
    samples: times.length,
    latencyMs: summary(times),
    sqlReads: [...reads],
  };
}
assert.equal((await invoke(t, "stats")).result.revision, stats.revision);
console.log(
  JSON.stringify(
    {
      utc: new Date().toISOString(),
      release,
      ingress,
      stats,
      checks,
      samples,
      pageSizes,
      controls,
    },
    null,
    2,
  ),
);
