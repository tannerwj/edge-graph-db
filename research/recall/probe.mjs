import process from "node:process";
import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { call } from "../../tests/support.mjs";
import { inventory, impact, recalled, common, cohort, unused, large, small } from "./model.mjs";
import { target, health, invoke } from "./staging.mjs";
import { route, paged, steps, summary, digest } from "./impact.mjs";
const size = Number(process.argv[2]);
assert.ok([small, large].includes(size));
const t = target();
await health(t);
const tables = inventory(size);
const stats = (await invoke(t, "stats")).result;
assert.equal(stats.edges, 168 * size);
const cases = [recalled, cohort(0), unused];
const refs = cases.map((pkg) => impact(tables, pkg));
const samples = cases.map(() => []);
for (let i = 0; i < 33; i++) {
  for (let j = 0; j < cases.length; j++) {
    const k = (i + j) % cases.length;
    const r = await route(t, cases[k], refs[k]);
    assert.equal(r.revision, stats.revision);
    if (i >= 3) samples[k].push(r);
  }
}
const results = [];
for (const [k, pkg] of cases.entries()) {
  const s = samples[k],
    ref = refs[k];
  const teamSet = new Set(ref.values());
  const owners = (await invoke(t, "walk", { id: pkg, steps: steps(true), budget: 4000 })).result;
  assert.equal(owners.revision, stats.revision);
  assert.deepEqual(new Set(owners.endpoints), teamSet);
  const limited = await call(t.graph, "walk", { id: pkg, steps: steps(true) }, t.read.token);
  if (owners.expanded > 500) {
    assert.equal(limited.status, 422);
    assert.equal(limited.error.details.expanded, 501);
  } else {
    assert.equal(limited.status, 200);
    assert.deepEqual(limited.result.endpoints, owners.endpoints);
  }
  results.push({
    pkg,
    services: ref.size,
    teams: teamSet.size,
    digest: digest(s[0].owners),
    samples: s.length,
    requests: [...new Set(s.map((x) => x.requests))],
    rows: [...new Set(s.map((x) => x.rows))],
    expansions: s[0].expanded,
    latencyMs: summary(s.map((x) => x.ms)),
    ownerWalkExpansions: owners.expanded,
    defaultOwnerStatus: limited.status,
  });
}
const ref = impact(tables, common),
  start = performance.now();
const hub = await call(
  t.graph,
  "walk",
  { id: common, steps: steps(false), budget: 4000 },
  t.read.token,
);
const refusalMs = performance.now() - start;
assert.equal(hub.status, 422);
assert.equal(hub.error.code, "budget");
assert.equal(hub.error.details.expanded, 4001);
assert.equal(hub.error.details.revision, stats.revision);
const all = await paged(t, common, stats.revision, ref);
assert.equal(all.digest, digest(ref));
console.log(
  JSON.stringify({
    utc: new Date().toISOString(),
    size,
    stats,
    results,
    hub: { status: hub.status, expanded: 4001, refusalMs, ...all },
  }),
);
