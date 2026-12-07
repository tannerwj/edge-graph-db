import assert from "node:assert/strict";
import fs from "node:fs/promises";
import { performance } from "node:perf_hooks";
import process from "node:process";
import { setTimeout as delay } from "node:timers/promises";
import { client, restore, snapshot } from "../../scripts/graph.mjs";
import { target, health, invoke } from "../recall/staging.mjs";
import { summary } from "../recall/impact.mjs";
import { image, service, team } from "../recall/model.mjs";

const [mode, number, file] = process.argv.slice(2);
const limit = Number(number);
assert.ok((mode === "fixed" ? [512, 1024] : [50, 100]).includes(limit));
const t = target();
await health(t);
const id = service(0),
  e = "owner-" + id;
const properties = { region: "west", channels: ["pager", "email"], enabled: true };
const owner = { id: e, from: id, to: team(0), type: "OWNED_BY", properties: { primary: true } };
const fetchEntity = (kind, key) => invoke(t, "get", { kind, id: key }).then((r) => r.result.item);
if (mode === "mark") {
  await invoke(
    t,
    "transact",
    {
      requestId: "backup-properties",
      operations: [
        { op: "putVertex", id, labels: ["Service"], properties },
        { op: "putEdge", ...owner },
      ],
    },
    "write",
  );
} else {
  const profiles = {};
  function observe(op, profile) {
    const total = (profiles[op] ??= { rowsRead: 0, rowsWritten: 0 });
    total.rowsRead += profile.rowsRead;
    total.rowsWritten += profile.rowsWritten;
  }
  const base = client(
    t.base,
    t.graph,
    ["restore", "fixed"].includes(mode) ? t.write.token : t.read.token,
    observe,
  );
  const calls = {},
    start = performance.now();
  let header;
  async function measured(op, args) {
    calls[op] = (calls[op] ?? 0) + 1;
    const value = await base(op, ["vertices", "edges"].includes(op) ? { ...args, limit } : args);
    if (op === "beginBackup") header = value;
    return value;
  }
  let running = true;
  const latencies = [];
  async function readers() {
    let due = performance.now();
    const pending = [];
    for (;;) {
      await delay(Math.max(0, due - performance.now()));
      if (!running) break;
      const scheduled = due;
      pending.push(
        fetchEntity("vertex", id)
          .then((v) => {
            assert.deepEqual(v.properties, properties);
            return latencies.push(performance.now() - scheduled);
          })
          .catch((err) => {
            return err;
          }),
      );
      due += 500;
    }
    for (const r of await Promise.all(pending)) if (r instanceof Error) throw r;
  }
  let result, elapsedMs, peakRSS;
  const observing = ["export", "control", "fixed"].includes(mode) ? readers() : Promise.resolve();
  try {
    if (mode === "control") {
      await delay(15000);
    } else if (mode === "export") {
      const data = await snapshot(measured);
      await fs.writeFile(file, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });
      result = {
        sha256: data.sha256,
        revision: data.revision,
        vertices: data.vertices.length,
        edges: data.edges.length,
      };
    } else if (mode === "fixed") {
      const { exportFixed } = await import("../../scripts/fixed-backup.mjs");
      const sha256 = await exportFixed(measured, file, t.base + "/" + t.graph, limit);
      result = {
        sha256,
        revision: header.revision,
        vertices: header.vertices,
        edges: header.edges,
      };
    } else if (mode === "restore") {
      const data = JSON.parse(await fs.readFile(file, "utf8"));
      result = await restore(measured, data);
    } else throw Error("Unknown mode");
    elapsedMs = performance.now() - start;
    peakRSS = process.resourceUsage().maxRSS * 1024;
  } finally {
    running = false;
    await observing;
  }
  if (mode === "restore") {
    assert.deepEqual((await fetchEntity("vertex", id)).properties, properties);
    assert.deepEqual(await fetchEntity("edge", e), owner);
    assert.equal((await fetchEntity("edge", "prod-" + id)).to, image(0));
  }
  console.log(
    JSON.stringify({
      mode,
      limit,
      ingress: t.ingress,
      version: t.version,
      node: process.version,
      elapsedMs,
      peakRSS,
      calls,
      profiles,
      result,
      reader: latencies.length ? { n: latencies.length, ms: summary(latencies) } : null,
    }),
  );
}
