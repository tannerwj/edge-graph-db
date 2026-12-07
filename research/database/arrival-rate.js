import http from "k6/http";
import { check, fail } from "k6";
import { Counter } from "k6/metrics";

/* global __ENV, open */
const target = JSON.parse(open(__ENV.GRAPH_LOAD_TARGET));
if (
  !/^https:\/\/[a-z0-9-]+-staging\.[a-z0-9.-]+$/.test(target.base) ||
  !/^bench-[a-f0-9-]{36}$/.test(target.graph)
) {
  throw Error("Expected a staging origin and a synthetic benchmark graph");
}
if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(__ENV.EXPECT_VERSION))
  throw Error("Supply the expected staging deployment UUID");
if (!Number.isSafeInteger(target.revision) || !target.headers?.Authorization)
  throw Error("Supply the fixture revision and a read credential");
const rate = Number(__ENV.GRAPH_RATE);
const op = __ENV.GRAPH_OP;
if (!Number.isInteger(rate) || rate < 1 || rate > 1000 || !["walk", "neighbors"].includes(op))
  throw Error("Invalid workload");
const seconds = Number(__ENV.GRAPH_SECONDS || 12);
if (!Number.isInteger(seconds) || seconds < 5 || seconds > 60)
  throw Error("Use a 5–60 second wave");
const vus = Number(__ENV.GRAPH_VUS || Math.max(40, Math.ceil(rate * 0.5)));
if (!Number.isInteger(vus) || vus < 1 || vus > 600)
  throw Error("Use a pool of 1–600 virtual users");
export const options = {
  scenarios: {
    wave: {
      executor: "constant-arrival-rate",
      rate,
      timeUnit: "1s",
      duration: seconds + "s",
      preAllocatedVUs: vus,
      maxVUs: vus,
      gracefulStop: "10s",
    },
  },
  thresholds: {
    "http_req_duration{scenario:wave}": ["p(95)<5000"],
    checks: ["rate==1"],
    http_req_failed: ["rate==0"],
    dropped_iterations: ["count==0"],
  },
  summaryTrendStats: ["avg", "med", "p(95)", "p(99)", "max"],
};
const reads = new Counter("sql_rows_read");
const nodeId = (i) => "v" + String(i).padStart(4, "0");
const walk = op === "walk";
const body = JSON.stringify(
  walk
    ? { id: "v0000", steps: [{ type: "USES" }, { type: "USES" }], budget: 420 }
    : { id: "hub", type: "USES", limit: 50 },
);
const expected = JSON.stringify(
  Array.from({ length: walk ? 39 : 50 }, (_, i) => nodeId(i + (walk ? 2 : 0))),
);
const opts = { headers: target.headers, redirects: 0, timeout: "5s", tags: { name: op } };
export function setup() {
  const health = http.get(target.base + "/health", { ...opts, tags: { name: "health" } });
  if (health.status !== 200 || health.json("deployment") !== __ENV.EXPECT_VERSION)
    fail("Unexpected staging deployment");
}
export default function () {
  const reply = http.post(target.base + "/v1/graphs/" + target.graph + "/" + op, body, opts);
  let valid = false;
  try {
    if (reply.status !== 200) return;
    const { result, profile } = reply.json();
    const peers = walk ? result.endpoints : result.items.map((row) => row.to);
    valid =
      result.revision === target.revision &&
      JSON.stringify(peers) === expected &&
      (!walk || result.expanded === 420) &&
      Number.isSafeInteger(profile.rowsRead) &&
      profile.rowsRead >= 0;
    if (valid) reads.add(profile.rowsRead);
  } finally {
    check(reply, { "complete ordered answer at expected revision": () => valid });
  }
}
