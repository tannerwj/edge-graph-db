import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { base, call, request } from "../tests/support.mjs";

const [mode, graph] = process.argv.slice(2);
assert.ok(["baseline", "candidate", "concurrent"].includes(mode) && graph?.startsWith("bench-"));
assert.ok(
  ["localhost", "127.0.0.1"].includes(new URL(base).hostname) ||
    new URL(base).hostname.split(".")[0].endsWith("-staging"),
);
const health = await request(base + "/health");
assert.equal(health.status, 200);
const { deployment } = await health.json();
const stats = (await call(graph, "stats")).result;
assert.equal(stats.vertices, 1001);
assert.equal(stats.edges, 21000);
const ids = Array.from({ length: 50 }, (_, i) => "v" + String(i).padStart(4, "0"));
const expectedVertex = (id) => ({ id, labels: [], properties: {} });
const expectedEdge = { id: "hub-999", from: "hub", to: "v0999", type: "USES", properties: {} };
async function sample(task) {
  let rows = 0;
  let requests = 0;
  async function query(op, args) {
    const response = await call(graph, op, args);
    assert.equal(response.status, 200, op);
    rows += response.profile.rowsRead;
    requests++;
    assert.equal(response.result.revision, stats.revision);
    return response.result;
  }
  const start = performance.now();
  let items, expected;
  if (task === "get50" || task === "parallelGets") {
    expected = ids.map(expectedVertex);
    if (task === "parallelGets") {
      items = [];
      for (let offset = 0; offset < ids.length; offset += 10) {
        const group = await Promise.all(
          ids.slice(offset, offset + 10).map((id) => query("get", { id })),
        );
        items.push(...group.map((r) => r.item));
      }
    } else if (mode !== "baseline") items = (await query("getMany", { ids })).items;
    else {
      items = [];
      for (const id of ids) items.push((await query("get", { id })).item);
    }
  } else if (task === "pair") {
    expected = [expectedEdge];
    const args = { id: "hub", type: "USES", limit: 100 };
    if (mode === "candidate") items = (await query("neighbors", { ...args, peer: "v0999" })).items;
    else {
      items = [];
      let page;
      do {
        page = await query("neighbors", { ...args, after: page?.next, revision: stats.revision });
        items.push(...page.items.filter((e) => e.to === "v0999"));
      } while (page.next);
    }
  } else {
    const projection = task === "matchAnchor" ? "a" : "b";
    const page = await query("match", {
      query: "MATCH (a)-[r:USES]->(b) WHERE a.id = $id RETURN " + projection + " LIMIT 50",
      params: { id: "hub" },
    });
    assert.equal(page.more, true);
    expected = ids.map((id) => expectedVertex(projection === "a" ? "hub" : id));
    items = page.items;
  }
  const ms = Math.round((performance.now() - start) * 10) / 10;
  assert.deepEqual(items, expected);
  return { ms, requests, rows };
}
const cases =
  mode === "concurrent"
    ? ["parallelGets", "get50"]
    : ["matchAnchor", "matchPeers", "pair", "get50"];
const results = Object.fromEntries(cases.map((name) => [name, []]));
for (let round = 0; round < 8; round++) {
  for (let i = 0; i < cases.length; i++) {
    const name = cases[(round + i) % cases.length];
    const result = await sample(name);
    if (round > 0) results[name].push(result);
  }
}
console.log(
  JSON.stringify(
    {
      mode,
      graph,
      deployment,
      revision: stats.revision,
      date: new Date().toISOString(),
      ingress: health.headers.get("cf-ray")?.split("-").at(-1),
      results,
    },
    null,
    2,
  ),
);
