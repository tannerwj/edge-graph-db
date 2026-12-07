import assert from "node:assert/strict";
import { DatabaseSync } from "node:sqlite";
import { performance } from "node:perf_hooks";
import { argv } from "node:process";
import { resolve } from "node:path";
import { pathToFileURL } from "node:url";
import { common, impact, inventory, large, mutations } from "./model.mjs";
import { digest, steps } from "./impact.mjs";
const conn = new DatabaseSync(":memory:");
conn.exec(`CREATE TABLE vertices(id TEXT PRIMARY KEY);
  CREATE TABLE edges(id TEXT PRIMARY KEY,src TEXT NOT NULL,type TEXT NOT NULL,dst TEXT NOT NULL);
  CREATE INDEX outgoing ON edges(src,type,dst,id);
  CREATE INDEX incoming ON edges(dst,type,src,id); BEGIN`);
const data = mutations(large);
const vertex = conn.prepare("INSERT INTO vertices VALUES(?)"),
  edge = conn.prepare("INSERT INTO edges VALUES(?,?,?,?)");
for (const v of data.vertices) vertex.run(v.id);
for (const e of data.edges) edge.run(e.id, e.from, e.type, e.to);
conn.exec("COMMIT");
let calls = 0;
const statements = new Map(),
  cursors = new Map();
const db = {
  meta: () => ({ revision: 1579 }),
  run(query, ...values) {
    calls++;
    if (!statements.has(query)) statements.set(query, conn.prepare(query));
    return statements.get(query).all(...values);
  },
  *stream(query, ...values) {
    calls++;
    if (!cursors.has(query)) cursors.set(query, []);
    const pool = cursors.get(query),
      stmt = pool.pop() ?? conn.prepare(query);
    try {
      yield* stmt.iterate(...values);
    } finally {
      pool.push(stmt);
    }
  },
};
const expected = digest(impact(inventory(large), common));
assert.ok(argv.length > 2, "Provide one or more bundled path-page modules.");
for (const bundle of argv.slice(2)) {
  const { pathPage } = await import(pathToFileURL(resolve(bundle)).href);
  const owners = new Map(),
    start = performance.now();
  let after,
    work = 0;
  calls = 0;
  do {
    const page = pathPage(db, {
      id: common,
      steps: steps(true),
      limit: 1024,
      revision: 1579,
      after,
    });
    for (const path of page.items) owners.set(path.vertices[1], path.vertices[2]);
    work += page.work;
    after = page.next;
  } while (after);
  const elapsedMs = performance.now() - start;
  assert.equal(digest(owners), expected);
  console.log(
    JSON.stringify({ bundle, elapsedMs, statements: calls, work, services: owners.size }),
  );
}
conn.close();
