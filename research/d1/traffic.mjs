import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import process from "node:process";
const to = process.argv[2] ? Date.parse(process.argv[2]) : Date.now();
assert.ok(Number.isFinite(to));
const from = to - 86400000;
const known = new Set(
  "vertices edges stats get getMany neighbors walk traverse transact match find changes keys issueKey revokeKey".split(
    " ",
  ),
);
function eq(key, value) {
  return { key, type: typeof value, operation: "eq", value };
}
function groups(worker, method) {
  const filters = [
    eq("$workers.scriptName", worker),
    eq("$workers.event.request.method", method),
    eq("$metadata.type", "cf-worker-event"),
    eq("$workers.event.response.status", 200),
  ];
  if (method === "GET") filters.push(eq("$workers.event.path", "/example"));
  const body = {
    queryId: "edge-graph-route-frequency",
    view: "calculations",
    timeframe: { from, to },
    chart: false,
    parameters: {
      datasets: ["cloudflare-workers"],
      filters,
      calculations: [{ operator: "count" }],
      groupBys: [{ value: "$workers.event.path", type: "string" }],
      limit: 1000,
    },
  };
  const result = JSON.parse(
    execFileSync(
      "node_modules/.bin/cf",
      ["o11y", "telemetry", "query", "--body", JSON.stringify(body)],
      { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 },
    ),
  );
  const rows = result.calculations[0].aggregates;
  assert.ok(rows.length < 1000, "Route group limit reached. Query shorter windows.");
  return rows;
}
function rank(worker) {
  const counts = new Map(),
    intervals = new Set();
  const routeGroups = { example: 0, knownTestGraphPrefix: 0, other: 0 };
  for (const row of [...groups(worker, "POST"), ...groups(worker, "GET")]) {
    const route = row.groupKey;
    let operation = "GET /example";
    if (route !== "/example") {
      if (!/^\/(?:example\/|v1\/graphs\/[^/]+\/)[^/]+$/.test(route)) continue;
      operation = route.split("/").at(-1);
      if (!known.has(operation)) continue;
    }
    const category = route.startsWith("/example")
      ? "example"
      : /^\/v1\/graphs\/(?:verification|browser|smoke|bench|walk-test|persona|rpc|hop-rpc)-/.test(
            route,
          )
        ? "knownTestGraphPrefix"
        : "other";
    routeGroups[category] += row.value;
    intervals.add(row.sampleInterval);
    counts.set(operation, (counts.get(operation) ?? 0) + row.value);
  }
  return {
    routeGroups,
    successfulRequests: Object.fromEntries([...counts].sort((a, b) => b[1] - a[1])),
    sampleIntervals: [...intervals],
  };
}
console.log(
  JSON.stringify(
    {
      windowUTC: { from: new Date(from).toISOString(), to: new Date(to).toISOString() },
      production: rank("edge-graph-db"),
      staging: rank("edge-graph-db-staging"),
    },
    null,
    2,
  ),
);
