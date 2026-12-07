import { check, fail } from "k6";
import exec from "k6/execution";
import http from "k6/http";
import { Counter, Trend } from "k6/metrics";

/* global __ENV, open */
const file = JSON.parse(open(__ENV.GRAPH_TARGETS));
const count = Number(__ENV.GRAPHS);
const rate = Number(__ENV.RATE);
const seconds = Number(__ENV.SECONDS_PER_WAVE);
const pool = Number(__ENV.VUS);
const pattern = __ENV.PATTERN;
const mixed = __ENV.MIXED === "1";
const observe = __ENV.OBSERVE_REUSE === "1";
const wave = __ENV.WAVE_ID;
if (
  !/^https:\/\/[a-z0-9-]+-staging\.[a-z0-9.-]+$/.test(file.base) ||
  ![1, 4].includes(count) ||
  file.graphs.length < count ||
  !file.graphs.slice(0, count).every((g) => /^bench-[a-f0-9-]{36}$/.test(g.id)) ||
  !["fixed", "rotating", "skewed"].includes(pattern) ||
  typeof wave !== "string" ||
  !/^[a-z0-9-]{1,42}$/.test(wave) ||
  ![rate, seconds, pool].every(Number.isInteger) ||
  rate < 1 ||
  rate > 400 ||
  seconds < 5 ||
  seconds > 120 ||
  pool < 1 ||
  pool > 600 ||
  (mixed && count !== 1)
)
  throw Error("Invalid staging workload");

export const options = {
  scenarios: {
    load: {
      executor: "constant-arrival-rate",
      rate,
      timeUnit: "1s",
      duration: seconds + "s",
      preAllocatedVUs: pool,
      maxVUs: pool,
      gracefulStop: "10s",
    },
  },
  thresholds: {
    checks: ["rate==1"],
    http_req_failed: ["rate==0"],
    dropped_iterations: ["count==0"],
  },
  summaryTrendStats: ["med", "p(95)", "p(99)", "max"],
};
const walkTime = new Trend("walk_ms", true),
  commitTime = new Trend("commit_ms", true),
  verifyTime = new Trend("readback_ms", true);
const reads = new Counter("walk_rows"),
  hits = new Counter("one_row_walks"),
  walks = new Counter("checked_walks"),
  commits = new Counter("checked_commits"),
  verifies = new Counter("checked_readbacks");
const nodeId = (i) => "v" + String(i).padStart(4, "0");
function post(g, op, args, role = "read") {
  return http.post(file.base + "/v1/graphs/" + g.id + "/" + op, JSON.stringify(args), {
    headers: {
      ...file.access,
      "Content-Type": "application/json",
      Authorization: "Bearer " + g[role].token,
    },
    redirects: 0,
    timeout: "6s",
    tags: { name: op },
  });
}
export function setup() {
  const h = http.get(file.base + "/health", { headers: file.access, redirects: 0 });
  if (h.status !== 200 || h.json("deployment") !== __ENV.EXPECT_VERSION)
    fail("Unexpected serving version");
  return file.graphs.slice(0, count).map((g) => {
    const res = post(g, "stats", {});
    if (res.status !== 200 || res.json("result.vertices") !== 1001) fail("Invalid ring fixture");
    return res.json("result.revision");
  });
}
function checked(res, label, predicate) {
  let ok = false;
  try {
    if (res.status === 200) ok = predicate(res.json());
  } finally {
    check(res, { [label]: () => ok });
  }
  return ok;
}
function startAt(ordinal) {
  if (pattern === "fixed") return 0;
  if (pattern === "rotating") return ordinal % 950;
  return ordinal % 5 === 4 ? 4 + (Math.floor(ordinal / 5) % 946) : ordinal % 5;
}
function walk(g, slot, ordinal, revision) {
  const start = startAt(ordinal);
  const res = post(g, "walk", {
    id: nodeId(start),
    steps: [{ type: "USES" }, { type: "USES" }],
    budget: 420,
  });
  walkTime.add(res.timings.duration);
  checked(res, "ordered walk and revision", ({ result: r, profile: p }) => {
    if (!(
      Number.isSafeInteger(r.revision) &&
      (mixed ? r.revision >= revision : r.revision === revision) &&
      r.expanded === 420 &&
      r.hops.length === 2 &&
      r.hops[0].edgesExamined === 20 &&
      r.hops[1].edgesExamined === 400 &&
      r.endpoints.length === 39 &&
      r.endpoints.every((id, i) => id === nodeId(start + i + 2)) &&
      Number.isSafeInteger(p.rowsRead) &&
      p.rowsRead >= 1
    ))
      return false;
    walks.add(1);
    reads.add(p.rowsRead);
    hits.add(Number(p.rowsRead === 1));
    if (observe) console.log("reuse", slot, r.revision, start);
    return true;
  });
}
function write(g, i, initial) {
  const id = wave + "-" + i,
    to = nodeId(i % 950);
  const res = post(
    g,
    "transact",
    { requestId: id, operations: [{ op: "putEdge", id, from: "hub", to, type: "PROBE" }] },
    "write",
  );
  commitTime.add(res.timings.duration);
  if (
    !checked(
      res,
      "fresh commit",
      ({ result: r }) =>
        r.replayed === false && Number.isSafeInteger(r.revision) && r.revision > initial,
    )
  )
    return;
  commits.add(1);
  const revision = res.json("result.revision");
  const read = post(g, "get", { kind: "edge", id });
  verifyTime.add(read.timings.duration);
  if (
    checked(
      read,
      "own committed edge visible",
      ({ result: r }) =>
        r.revision >= revision &&
        r.item.id === id &&
        r.item.from === "hub" &&
        r.item.to === to &&
        r.item.type === "PROBE",
    )
  )
    verifies.add(1);
}
export default function (initial) {
  const i = exec.scenario.iterationInTest;
  const slot = i % count,
    g = file.graphs[slot];
  if (mixed && i % 10 === 9) write(g, i, initial[slot]);
  else walk(g, slot, mixed ? i - Math.floor(i / 10) : Math.floor(i / count), initial[slot]);
}
