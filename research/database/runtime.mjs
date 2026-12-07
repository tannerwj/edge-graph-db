import assert from "node:assert/strict";
import { once } from "node:events";
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs";
import process from "node:process";
import { base, call } from "../../tests/support.mjs";

const nodeId = (i) => "v" + String(i).padStart(2, "0");
const requests = 1000;
async function fixture() {
  const graph = "profile-" + crypto.randomUUID();
  const ops = Array.from({ length: 64 }, (_, i) => ({ op: "putVertex", id: nodeId(i) }));
  for (let i = 0; i < 64; i++) {
    for (let j = 1; j <= 12; j++) {
      ops.push({
        op: "putEdge",
        id: "e" + i + "." + j,
        from: nodeId(i),
        to: nodeId((i + j) % 64),
        type: "USES",
      });
    }
  }
  for (let i = 0; i < ops.length; i += 100) {
    assert.equal(
      (await call(graph, "transact", { requestId: "seed" + i, operations: ops.slice(i, i + 100) }))
        .status,
      200,
    );
  }
  return graph;
}
async function query(graph, op) {
  const walk = op === "walk";
  const args = walk
    ? { id: nodeId(0), steps: [{ type: "USES" }, { type: "USES" }] }
    : { id: nodeId(0), type: "USES", limit: 12 };
  const reply = await call(graph, op, args);
  assert.equal(reply.status, 200);
  if (walk) assert.equal(reply.result.expanded, 156);
  const peers = walk ? reply.result.endpoints : reply.result.items.map((e) => e.to);
  assert.deepEqual(
    peers,
    Array.from({ length: walk ? 23 : 12 }, (_, i) => nodeId(i + (walk ? 2 : 1))),
  );
  return reply.profile.rowsRead;
}
async function connect() {
  const port = Number(process.argv[2]);
  assert.ok(
    Number.isInteger(port) && port > 0 && port <= 65535,
    "Pass the inspector port shown by cf dev.",
  );
  const origin = "http://127.0.0.1:" + port;
  const targets = await (await fetch(origin + "/json/list", { redirect: "error" })).json();
  const target = targets.find((t) => new URL(t.webSocketDebuggerUrl).pathname === "/edge-graph-db");
  assert.ok(target, "Edge Graph inspector target missing");
  const url = new URL(target.webSocketDebuggerUrl);
  assert.equal(url.origin, "ws://127.0.0.1:" + port);
  const ws = new WebSocket(url, { headers: { Origin: origin } });
  await once(ws, "open");
  let sequence = 0;
  const pending = new Map();
  ws.addEventListener("message", (e) => {
    const response = JSON.parse(e.data);
    const entry = pending.get(response.id);
    if (!entry) return;
    pending.delete(response.id);
    clearTimeout(entry.timer);
    if (response.error) entry.reject(Error(response.error.message));
    else entry.resolve(response.result);
  });
  ws.addEventListener("close", () => {
    for (const entry of pending.values()) {
      clearTimeout(entry.timer);
      entry.reject(Error("Inspector disconnected"));
    }
    pending.clear();
  });
  function send(method, params = {}) {
    return new Promise((resolve, reject) => {
      const id = ++sequence;
      const timer = setTimeout(() => {
        pending.delete(id);
        reject(Error("Inspector timeout on " + method));
      }, 10000);
      pending.set(id, { resolve, reject, timer });
      ws.send(JSON.stringify({ id, method, params }));
    });
  }
  return { send, close: () => ws.close() };
}
async function capture(inspector, graph, op, type, dir) {
  for (let i = 0; i < 8; i++) await query(graph, op);
  if (type === "cpu") {
    await inspector.send("Profiler.enable");
    await inspector.send("Profiler.setSamplingInterval", { interval: 500 });
    await inspector.send("Profiler.start");
  } else {
    await inspector.send("HeapProfiler.enable");
    await inspector.send("HeapProfiler.startSampling", {
      samplingInterval: 32768,
      includeObjectsCollectedByMajorGC: true,
      includeObjectsCollectedByMinorGC: true,
    });
  }
  const reads = new Set();
  for (let i = 0; i < requests; i++) reads.add(await query(graph, op));
  const { profile } = await inspector.send(
    type === "cpu" ? "Profiler.stop" : "HeapProfiler.stopSampling",
  );
  const file = dir + "/" + op + (type === "cpu" ? ".cpuprofile" : ".heapprofile");
  writeFileSync(file, JSON.stringify(profile), { mode: 0o600 });
  return { op, type, requests, rowsRead: [...reads], samples: profile.samples.length, file };
}

assert.equal(new URL(base).origin, base);
assert.equal(new URL(base).hostname, "127.0.0.1");
const inspector = await connect();
try {
  const graph = await fixture();
  mkdirSync(".local", { recursive: true });
  const dir = mkdtempSync(".local/runtime-profile-");
  const results = [];
  for (const type of ["cpu", "heap"])
    for (const op of ["neighbors", "walk"])
      results.push(await capture(inspector, graph, op, type, dir));
  console.log(JSON.stringify(results, null, 2));
} finally {
  inspector.close();
}
