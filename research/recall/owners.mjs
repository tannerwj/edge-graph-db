import assert from "node:assert/strict";
import { cohort, impact, inventory, large } from "./model.mjs";
import { target, health, invoke } from "./staging.mjs";
import { meter, route, steps, summary } from "./impact.mjs";
const t = target();
await health(t);
const pkg = cohort(4),
  expected = impact(inventory(large), pkg),
  teams = new Set(expected.values());
const stats = (await invoke(t, "stats")).result;
assert.equal(stats.edges, 168 * large);
const samples = { worklist: [], notification: [] };
for (let i = 0; i < 43; i++) {
  for (const view of i % 2 ? ["worklist", "notification"] : ["notification", "worklist"]) {
    let sample;
    if (view === "worklist") {
      const r = await route(t, pkg, expected);
      assert.equal(r.revision, stats.revision);
      sample = r;
    } else {
      const m = meter(t);
      const r = await m.run("walk", { id: pkg, steps: steps(true), budget: 4000 });
      assert.equal(r.revision, stats.revision);
      assert.equal(r.endpoints.length, teams.size);
      assert.deepEqual(new Set(r.endpoints), teams);
      sample = m.sample();
    }
    if (i >= 3) samples[view].push(sample);
  }
}
const views = {};
for (const [key, list] of Object.entries(samples))
  views[key] = {
    n: list.length,
    latencyMs: summary(list.map((x) => x.ms)),
    rows: [...new Set(list.map((x) => x.rows))],
    requests: [...new Set(list.map((x) => x.requests))],
  };
console.log(
  JSON.stringify({
    pkg,
    revision: stats.revision,
    services: expected.size,
    teams: teams.size,
    views,
  }),
);
