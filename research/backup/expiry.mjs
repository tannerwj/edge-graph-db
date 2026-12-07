import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { setTimeout as delay } from "node:timers/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const bundle = readFileSync(".cloudflare/output/v1/workers/default/bundle/index.js", "utf8");
const probe = `
import { Graph } from "./graph.js";
export class Probe extends Graph {
  async expireNow() {
    this.ctx.storage.sql.exec("UPDATE backup_slot SET expires=0");
    await this.ctx.storage.setAlarm(Date.now()+25);
  }
  async tables() {
    return this.ctx.storage.sql.exec("SELECT name FROM sqlite_schema WHERE name LIKE 'backup_%' ORDER BY name").toArray().map(r=>r.name);
  }
  async sizes() {
    return ["vertices","edges"].map(kind=>this.ctx.storage.sql.exec("SELECT COUNT(*) AS n FROM backup_"+kind).one().n);
  }
}
export default {async fetch(request,env) {
  const obj=env.DB.getByName("expiry-test"),op=new URL(request.url).pathname.slice(1);
  if(op==="expireNow") { await obj.expireNow(); return Response.json(null); }
  if(op==="tables") return Response.json(await obj.tables());
  if(op==="sizes") return Response.json(await obj.sizes());
  return Response.json(await obj.run("owner",op,await request.json(),""));
}};
`;
const mf = new Miniflare(
  convertV4MiniflareOptions({
    compatibilityDate: "2026-12-01",
    durableObjects: { DB: { className: "Probe", useSQLite: true } },
    modules: [
      { type: "ESModule", path: "probe.js", contents: probe },
      { type: "ESModule", path: "graph.js", contents: bundle },
    ],
  }),
);
async function invoke(op, args = {}) {
  return (
    await mf.dispatchFetch("http://localhost/" + op, { method: "POST", body: JSON.stringify(args) })
  ).json();
}
try {
  const id = "lease-one";
  assert.equal((await invoke("beginBackup", { id })).ok, true);
  const operations = [
    { op: "putVertex", id: "a" },
    { op: "putEdge", id: "e", from: "a", to: "a", type: "LOOP" },
  ];
  assert.equal((await invoke("transact", { requestId: "write", operations })).ok, true);
  const beforeCounts = await invoke("sizes"),
    before = await invoke("tables");
  assert.deepEqual(beforeCounts, [1, 1]);
  assert.equal(before.length, 9);
  await invoke("expireNow");
  let after;
  for (let i = 0; i < 100; i++) {
    after = await invoke("tables");
    if (after.length === 3) break;
    await delay(50);
  }
  assert.deepEqual(after, ["backup_edges", "backup_slot", "backup_vertices"]);
  const afterCounts = await invoke("sizes");
  assert.deepEqual(afterCounts, [0, 0]);
  assert.equal((await invoke("backupPage", { id, revision: 0, kind: "vertices" })).status, 410);
  assert.equal((await invoke("beginBackup", { id: "lease-two" })).ok, true);
  console.log(JSON.stringify({ before, after, beforeCounts, afterCounts, reopened: true }));
} finally {
  await mf.dispose();
}
