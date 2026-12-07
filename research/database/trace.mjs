import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";
import { markStorageSites } from "./coverage.mjs";
import { database } from "./sqlite.mjs";
import { workload } from "./workload.mjs";

function compile(dir, source) {
  execFileSync("node_modules/.bin/tsc", [
    "--skipLibCheck",
    "--strict",
    "--sourceMap",
    "--target",
    "ES2022",
    "--lib",
    "ES2022",
    "--types",
    "@cloudflare/workers-types,node",
    "--module",
    "commonjs",
    "--moduleResolution",
    "node",
    "--rootDir",
    source,
    "--outDir",
    dir,
    path.join(source, "src/graph.ts"),
  ]);
  const output = path.join(dir, "src/graph.js");
  const coverage = markStorageSites(dir);
  const compiled = readFileSync(output, "utf8");
  assert.ok(compiled.includes('require("cloudflare:workers")'));
  writeFileSync(
    output,
    compiled.replace('require("cloudflare:workers")', 'require("./context.cjs")'),
  );
  writeFileSync(
    path.join(dir, "src/context.cjs"),
    "exports.DurableObject = class { constructor(ctx) { this.ctx = ctx; } };",
  );
  return { Graph: createRequire(import.meta.url)(output).Graph, coverage };
}
function retention(Graph, ctx, label) {
  const graph = new Graph(ctx, {});
  const commit = (i) =>
    graph.run(
      "owner",
      "transact",
      { requestId: "r" + i, operations: [{ op: "deleteEdge", id: "absent" }] },
      "d" + i,
    );
  label(null);
  for (let i = 1; i <= 4096; i++) assert.equal(commit(i).ok, true);
  label("retention4097");
  assert.equal(JSON.parse(commit(4097).payload).revision, 4097);
  label("expiredChanges");
  assert.equal(graph.run("owner", "changes", { since: 0 }, "").status, 410);
  label("retainedReceipt");
  assert.equal(JSON.parse(commit(2).payload).replayed, true);
  label("expiredReceipt");
  assert.deepEqual(JSON.parse(commit(1).payload), { revision: 4098, replayed: false });
}
async function run(Graph) {
  let label = "schema";
  const operations = {},
    statements = new Map();
  function capture(sql, params, sqlite) {
    if (label === null) return null;
    let entry = statements.get(sql);
    if (!entry) {
      const plan = /^(SELECT|WITH|DELETE|INSERT|UPDATE)/.test(sql)
        ? sqlite
            .prepare("EXPLAIN QUERY PLAN " + sql)
            .all(...params)
            .map((r) => r.detail)
        : [];
      entry = { sql, plan, operations: new Set() };
      statements.set(sql, entry);
    }
    entry.operations.add(label);
    operations[label] = (operations[label] ?? 0) + 1;
    return label;
  }
  const main = database(capture),
    publicDb = database(capture),
    mature = database(capture);
  const graph = new Graph(main.ctx, {}),
    example = new Graph(publicDb.ctx, {});
  await workload((name, op, args, principal, status = 200) => {
    label = name;
    operations[name] ??= 0;
    if (op === "sample") return JSON.parse(example.sample());
    const isExample = op.startsWith("example/");
    const r = (isExample ? example : graph).run(
      isExample ? "example" : (principal ?? "owner"),
      isExample ? op.slice(8) : op,
      args,
      JSON.stringify(args),
    );
    assert.equal(r.ok ? 200 : r.status, status, name);
    if (r.ok) {
      const result = JSON.parse(r.payload);
      if (op === "issueKey") result.token = result.id;
      return result;
    }
    return undefined;
  });
  label = "warmSnapshot";
  operations[label] = 0;
  assert.equal(JSON.parse(example.sample()).stats.edges, 9);
  label = "reopen";
  const reopened = new Graph(main.ctx, {});
  label = "afterReopen";
  const stats = JSON.parse(reopened.run("owner", "stats", {}, "").payload);
  assert.equal(stats.edges, 39);
  assert.equal(stats.vertices, 40);
  label = "singleEdgeRedirect";
  assert.equal(
    reopened.run(
      "owner",
      "transact",
      {
        requestId: "redirect",
        operations: [{ op: "putEdge", id: "e.v00", type: "USES", from: "v02", to: "hub" }],
      },
      "redirect",
    ).ok,
    true,
  );
  label = "inboundMatch";
  const incoming = reopened.run(
    "owner",
    "match",
    { query: "MATCH (a)<-[r:USES]-(b) WHERE a.id = $id RETURN b LIMIT 5", params: { id: "hub" } },
    "",
  );
  assert.deepEqual(
    JSON.parse(incoming.payload).items.map((v) => v.id),
    ["v02"],
  );
  label = "inboundSingle";
  const inboundPath = reopened.run(
    "owner",
    "traverse",
    { id: "hub", type: "USES", direction: "in", target: "v02" },
    "",
  );
  assert.deepEqual(JSON.parse(inboundPath.payload).path, ["hub", "v02"]);
  label = "retentionSchema";
  retention(Graph, mature.ctx, (x) => {
    label = x;
    if (x !== null) operations[x] ??= 0;
    if (x === "retention4097") {
      const seq = "WITH RECURSIVE n(i) AS (VALUES(1) UNION ALL SELECT i+1 FROM n WHERE i<4096) ";
      for (const sql of [
        seq + "INSERT INTO receipts SELECT 'owner','r'||i,'d'||i,i FROM n",
        seq + `INSERT INTO changes SELECT i,'[{"op":"deleteEdge","id":"absent"}]' FROM n`,
        "UPDATE meta SET revision=4096 WHERE singleton=1",
      ])
        mature.transactions.push({ sql, params: [], rows: [], operation: "fixture" });
    }
  });
  const databases = [main, publicDb, mature];
  const committed = new Set(databases.flatMap((db) => db.transactions.map((step) => step.sql)));
  for (const sql of statements.keys()) {
    assert.ok(sql === "sql.databaseSize" || committed.has(sql), "Missing D1 replay for " + sql);
  }
  if (process.argv[3])
    writeFileSync(process.argv[3], JSON.stringify(databases.map((db) => db.transactions)), {
      mode: 0o600,
    });
  for (const db of databases) db.sqlite.close();
  return {
    operations,
    statements: [...statements.values()].map((r) => ({ ...r, operations: [...r.operations] })),
  };
}
const dir = mkdtempSync(path.join(tmpdir(), "graph-sql-"));
try {
  const { Graph, coverage } = compile(dir, path.resolve(process.argv[2] ?? "."));
  const inventory = await run(Graph);
  const sites = coverage();
  assert.deepEqual(sites.missed, [], "Unexercised database call sites");
  console.log(JSON.stringify({ ...inventory, sites: sites.sites }, null, 2));
} finally {
  rmSync(dir, { recursive: true, force: true });
}
