import process from "node:process";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { performance } from "node:perf_hooks";
import { base, call, request } from "../../tests/support.mjs";
import { chunks, large, mutations, parallel, small } from "./model.mjs";

export const file = process.env.RECALL_MANIFEST || ".local/recall/manifest.json";
assert.ok(path.resolve(file).startsWith(path.resolve(".local") + path.sep));
assert.match(base, /^https:\/\/[a-z0-9-]+-staging\.[a-z0-9.-]+$/);
export async function create() {
  const response = await request(base + "/health");
  assert.equal(response.status, 200);
  const t = {
    base,
    graph: "recall-" + crypto.randomUUID(),
    version: (await response.json()).deployment,
    ingress: response.headers.get("cf-ray").split("-").at(-1),
  };
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(t), { flag: "wx", mode: 0o600 });
  const initial = await call(t.graph, "stats");
  assert.equal(initial.result.revision, 0);
  for (const role of ["read", "write"]) {
    const grant = await call(t.graph, "issueKey", { name: "recall-" + role, role });
    assert.equal(grant.status, 200);
    t[role] = grant.result;
    fs.writeFileSync(file, JSON.stringify(t), { mode: 0o600 });
  }
}
export function target() {
  const t = JSON.parse(fs.readFileSync(file, "utf8"));
  assert.equal(t.base, base);
  assert.match(t.graph, /^recall-[a-f0-9-]{36}$/);
  return t;
}
export async function health(t) {
  const r = await request(base + "/health");
  assert.equal(r.status, 200);
  assert.equal((await r.json()).deployment, t.version);
}
export async function invoke(t, op, args = {}, role = "read") {
  const r = await call(t.graph, op, args, t[role].token);
  assert.equal(r.status, 200, op + " " + JSON.stringify(r.error));
  return r;
}
async function batch(t, list, phase) {
  const result = { operations: list.length, batches: 0, rowsRead: 0, rowsWritten: 0 };
  const begin = performance.now();
  await parallel(chunks(list, 128), 5, async (operations, i) => {
    const body = { requestId: phase + "-" + i, operations };
    const r = await invoke(t, "transact", body, "write");
    result.batches++;
    result.rowsRead += r.profile.rowsRead;
    result.rowsWritten += r.profile.rowsWritten;
  });
  return { ...result, seconds: (performance.now() - begin) / 1000 };
}
export async function seed(t, size) {
  const start = size === large ? small : 0;
  const data = mutations(size, start);
  await health(t);
  const vertices = await batch(t, data.vertices, "seed-v-" + size);
  const edges = await batch(t, data.edges, "seed-e-" + size);
  const stats = (await invoke(t, "stats")).result;
  assert.deepEqual([stats.vertices, stats.edges], [4420 + 25 * size, 168 * size]);
  return { size, vertices, edges, stats };
}
export async function cleanup(t) {
  const grants = await call(t.graph, "keys");
  assert.equal(grants.status, 200);
  if (
    t.write &&
    grants.result.items.some((g) => g.id === t.write.id && g.name === "recall-write")
  ) {
    const data = mutations(large);
    for (const [kind, op] of [
      ["edges", "deleteEdge"],
      ["vertices", "deleteVertex"],
    ]) {
      await batch(
        t,
        data[kind].map((row) => ({ op, id: row.id })),
        "cleanup-" + kind,
      );
    }
  }
  const end = await call(t.graph, "stats");
  assert.deepEqual([end.result.vertices, end.result.edges], [0, 0]);
  for (const role of ["read", "write"])
    if (t[role]) {
      assert.equal((await call(t.graph, "revokeKey", { id: t[role].id })).status, 200);
      assert.equal((await call(t.graph, "stats", {}, t[role].token)).status, 403);
    }
  assert.equal((await call(t.graph, "keys")).result.items.length, 0);
  return { vertices: 0, edges: 0, activeGrants: 0 };
}
