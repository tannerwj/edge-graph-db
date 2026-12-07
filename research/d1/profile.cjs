const assert = require("node:assert/strict");
const { execFileSync } = require("node:child_process");
const { DatabaseSync } = require("node:sqlite");
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");
const process = require("node:process");

const [database, expectedName] = process.argv.slice(2);
assert.match(database, /^[a-f0-9-]{36}$/);
assert.match(expectedName, /^edge-graph-staging-profile-[a-zA-Z0-9-]+$/);
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "edge-d1-profile-"));
function cf(...args) {
  return JSON.parse(
    execFileSync("node_modules/.bin/cf", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 }),
  );
}
function batch(statements) {
  const file = path.join(tmp, "batch.json");
  fs.writeFileSync(file, JSON.stringify(statements), { mode: 0o600 });
  const result = cf("d1", "query", database, "--batch", "@" + file);
  assert.equal(result.length, statements.length);
  result.forEach((r) => assert.equal(r.success, true));
  return result;
}
const plain = (x) => JSON.parse(JSON.stringify(x));
const timings = new Map(),
  sqlCounts = new Map(),
  regions = new Set(),
  colos = new Set();
function record(map, key, time, reads, writes, statements) {
  if (!map.has(key)) map.set(key, { sqlMs: [], reads: [], writes: [], statements: [] });
  const v = map.get(key);
  v.sqlMs.push(time);
  v.reads.push(reads);
  v.writes.push(writes);
  v.statements.push(statements);
}
function quantile(arr, p) {
  return +arr.toSorted((a, b) => a - b)[Math.ceil(arr.length * p) - 1].toFixed(4);
}
function summary(map) {
  return Object.fromEntries(
    [...map].map(([k, v]) => [
      k,
      {
        samples: v.sqlMs.length,
        p50SqlMs: quantile(v.sqlMs, 0.5),
        p95SqlMs: quantile(v.sqlMs, 0.95),
        medianRowsRead: quantile(v.reads, 0.5),
        medianRowsWritten: quantile(v.writes, 0.5),
        statements: quantile(v.statements, 0.5),
      },
    ]),
  );
}

const nodeId = (i) => "v" + String(i).padStart(4, "0");
const binaryOrder = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
function compile() {
  const build = path.join(tmp, "js");
  const modules = ["store", "query", "entities", "traversal", "lookup", "mutate", "example"];
  execFileSync("node_modules/.bin/tsc", [
    "--target",
    "ES2022",
    "--lib",
    "ES2022",
    "--strict",
    "--skipLibCheck",
    "--types",
    "@cloudflare/workers-types,node",
    "--rootDir",
    ".",
    "--outDir",
    build,
    "--module",
    "CommonJS",
    "--moduleResolution",
    "Node",
    ...modules.map((name) => "src/" + name + ".ts"),
  ]);
  fs.writeFileSync(path.join(build, "package.json"), '{"type":"commonjs"}');
  return Object.assign(
    {},
    ...modules.map((name) => require(path.join(build, "src", name + ".js"))),
  );
}
function replay(queries) {
  const response = batch(queries.map(({ sql, params }) => ({ sql, params })));
  response.forEach((r, i) => {
    assert.deepEqual(r.results, queries[i].expected);
    regions.add(r.meta.served_by_region);
    colos.add(r.meta.served_by_colo);
  });
  return response;
}
function traceDatabase(Store) {
  const local = new DatabaseSync(":memory:");
  let trace = [];
  const storage = {
    exec(statement, ...params) {
      const rows = plain(local.prepare(statement).all(...params));
      trace.push({ sql: statement, params, expected: rows });
      return {
        toArray: () => rows,
        [Symbol.iterator]: () => rows[Symbol.iterator](),
        rowsRead: 0,
        rowsWritten: 0,
      };
    },
  };
  const db = new Store(storage);
  const plans = new Map();
  function setup(statements) {
    for (const q of statements) local.exec(q);
    batch(statements.map((sql) => ({ sql })));
  }
  function samples(cases) {
    for (let round = 0; round < 23; round++) {
      const requests = [];
      for (let offset = 0; offset < cases.length; offset++) {
        const [name, invoke] = cases[(round + offset) % cases.length];
        trace = [];
        invoke(round);
        requests.push(...trace.map((q) => ({ ...q, name })));
      }
      const accum = new Map();
      const responses = replay(requests);
      responses.forEach((r, i) => {
        const q = requests[i],
          m = r.meta;
        if (!plans.has(q.sql)) plans.set(q.sql, q.params);
        const ms = m.timings.sql_duration_ms;
        assert.ok(Number.isFinite(ms));
        const sum = accum.get(q.name) ?? [0, 0, 0, 0];
        sum[0] += ms;
        sum[1] += m.rows_read;
        sum[2] += m.rows_written;
        sum[3]++;
        accum.set(q.name, sum);
        if (round >= 3) record(sqlCounts, q.sql, ms, m.rows_read, m.rows_written, 1);
      });
      if (round >= 3) for (const [key, values] of accum) record(timings, key, ...values);
    }
  }
  function verify(action) {
    trace = [];
    action();
    replay(trace);
  }
  return { db, setup, samples, plans, verify };
}
function profileExample({ db, samples }, { exampleSnapshot, example }) {
  const exampleIds = example
    .filter((op) => op.op === "putVertex")
    .map((op) => op.id)
    .sort(binaryOrder);
  const exampleEdges = example
    .filter((op) => op.op === "putEdge")
    .map((op) => op.id)
    .sort(binaryOrder);
  samples([
    [
      "exampleSnapshot",
      () => {
        const data = exampleSnapshot(db, () => assert.fail("Warm snapshot attempted a seed"));
        assert.deepEqual(data.stats, { revision: 1, vertices: 8, edges: 9 });
        assert.deepEqual(
          data.vertices.map((v) => v.id),
          exampleIds,
        );
        assert.deepEqual(
          data.edges.map((e) => e.id),
          exampleEdges,
        );
      },
    ],
  ]);
  return { exampleIds, exampleEdges };
}
function traversalCases(db, walk, traverse) {
  return [
    [
      "walkTwoHops",
      () =>
        assert.deepEqual(
          walk(db, { id: "v0000", steps: [{ type: "USES" }, { type: "USES" }], budget: 500 })
            .endpoints,
          Array.from({ length: 39 }, (_, i) => nodeId(i + 2)),
        ),
    ],
    [
      "walkBudgetHub",
      () =>
        assert.throws(
          () => walk(db, { id: "hub", steps: [{ type: "USES" }, { type: "USES" }], budget: 1001 }),
          (error) =>
            error.code === "budget" &&
            error.details.expanded === 1002 &&
            error.details.hops[1].edgesExamined === 2 &&
            error.details.hops[1].verticesReached === 1,
        ),
    ],
    [
      "traverseEarly",
      () =>
        assert.deepEqual(
          traverse(db, { id: "hub", type: "USES", depth: 1, budget: 1000, target: "v0000" }).path,
          ["hub", "v0000"],
        ),
    ],
  ];
}
function profileReads(
  { db, samples, setup },
  { list, get, getMany, neighbors, traverse, walk, match },
  { exampleIds, exampleEdges },
) {
  const page = (kind) => list(db, {}, kind);
  setup([
    "INSERT INTO vertices VALUES ('hub','[]','{}')",
    "WITH RECURSIVE seq(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM seq WHERE i<999) INSERT INTO vertices SELECT printf('v%04d',i),'[]','{}' FROM seq",
    "INSERT INTO edges SELECT 'hub.'||id,'hub','USES',id,'{}' FROM vertices WHERE id GLOB 'v[0-9]*'",
    "WITH RECURSIVE seq(d) AS (VALUES(1) UNION ALL SELECT d+1 FROM seq WHERE d<20) INSERT INTO edges SELECT 'ring.'||v.id||'.'||printf('%02d',d),v.id,'USES',printf('v%04d',(CAST(substr(v.id,2) AS INTEGER)+d)%1000),'{}' FROM vertices v CROSS JOIN seq WHERE v.id GLOB 'v[0-9]*'",
  ]);
  const vertexIds = [
    ...exampleIds,
    "hub",
    ...Array.from({ length: 1000 }, (_, i) => nodeId(i)),
  ].sort(binaryOrder);
  const edgeIds = [
    ...exampleEdges,
    ...Array.from({ length: 1000 }, (_, i) => "hub." + nodeId(i)),
  ].sort(binaryOrder);
  const peers = Array.from({ length: 50 }, (_, i) => nodeId(i));
  const initial = db.meta();
  assert.equal(initial.edges, 21009);
  assert.equal(initial.vertices, 1009);
  samples([
    [
      "vertices50",
      () =>
        assert.deepEqual(
          page("vertices").items.map((v) => v.id),
          vertexIds.slice(0, 50),
        ),
    ],
    [
      "vertices100",
      () =>
        assert.deepEqual(
          list(db, { limit: 100 }, "vertices").items.map((v) => v.id),
          vertexIds.slice(0, 100),
        ),
    ],
    [
      "edges100",
      () =>
        assert.deepEqual(
          list(db, { limit: 100 }, "edges").items.map((v) => v.id),
          edgeIds.slice(0, 100),
        ),
    ],
    ["stats", () => assert.equal(db.meta().vertices, 1009)],
    [
      "edges50",
      () =>
        assert.deepEqual(
          page("edges").items.map((e) => e.id),
          edgeIds.slice(0, 50),
        ),
    ],
    [
      "neighbors50",
      () =>
        assert.deepEqual(
          neighbors(db, { id: "hub", type: "USES", limit: 50 }).items.map((e) => e.to),
          peers,
        ),
    ],
    [
      "neighborsPair",
      () =>
        assert.deepEqual(
          neighbors(db, { id: "hub", type: "USES", peer: "v0999" }).items.map((e) => e.id),
          ["hub.v0999"],
        ),
    ],
    [
      "getMany50",
      () =>
        assert.deepEqual(
          getMany(db, { ids: peers }).items.map((v) => v.id),
          peers,
        ),
    ],
    ["get", () => assert.equal(get(db, { id: "v0000" }).item.id, "v0000")],
    ...traversalCases(db, walk, traverse),
    [
      "match50",
      () =>
        assert.deepEqual(
          match(db, {
            query: "MATCH (a)-[r:USES]->(b) WHERE a.id = $id RETURN b LIMIT 50",
            params: { id: "hub" },
          }).items.map((v) => v.id),
          peers,
        ),
    ],
  ]);
  return initial;
}
function profileWrites({ db, samples, verify }, transact) {
  samples(
    [
      [1, false],
      [16, false],
      [16, true],
    ].map(([n, disjoint]) => [
      disjoint ? "transact16Disjoint" : "transact" + n + "Edges",
      (round) => {
        const key = "txn-" + n + "-" + disjoint + "-" + round;
        const operations = Array.from({ length: n }, (_, i) => ({
          op: "putEdge",
          id: key + "." + i,
          from: disjoint ? nodeId(i + 16) : "hub",
          type: "WRITE",
          to: nodeId(i),
        }));
        assert.equal(transact(db, "owner", { requestId: key, operations }, key).replayed, false);
      },
    ]),
  );
  const final = db.meta();
  verify(() => db.meta());
  assert.equal(final.edges, 21009 + 23 * 33);
  assert.equal(final.revision, 70);
  return final;
}
function run() {
  assert.equal(cf("d1", "get", database).name, expectedName);
  assert.deepEqual(
    batch([
      {
        sql: "SELECT name FROM sqlite_master WHERE type='table' AND name NOT GLOB 'sqlite_*' AND name NOT GLOB '_cf_*'",
      },
    ])[0].results,
    [],
  );
  const app = compile(),
    harness = traceDatabase(app.Store);
  harness.setup(app.schema.trim().split("\n").filter(Boolean));
  harness.verify(() => {
    const seeded = app.exampleSnapshot(harness.db, () =>
      app.transact(harness.db, "owner", { requestId: "seed", operations: app.example }, "seed"),
    );
    assert.deepEqual(seeded.stats, { revision: 1, vertices: 8, edges: 9 });
    assert.equal(seeded.vertices.length, 8);
    assert.equal(seeded.edges.length, 9);
  });
  const ids = profileExample(harness, app);
  const initial = profileReads(harness, app, ids);
  const final = profileWrites(harness, app.transact);
  const statements = [...harness.plans];
  const explain = batch(
    statements.map(([sql, params]) => ({ sql: "EXPLAIN QUERY PLAN " + sql, params })),
  );
  return {
    date: new Date().toISOString(),
    regions: [...regions],
    colos: [...colos],
    initial,
    final,
    operations: summary(timings),
    sql: summary(sqlCounts),
    plans: statements.map(([sql], i) => ({
      sql,
      details: explain[i].results.map((r) => r.detail),
    })),
  };
}
try {
  console.log(JSON.stringify(run(), null, 2));
} finally {
  fs.rmSync(tmp, { recursive: true, force: true });
}
