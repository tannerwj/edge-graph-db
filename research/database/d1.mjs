import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import process from "node:process";

const [oldFile, newFile] = process.argv.slice(2);
const traces = [oldFile, newFile].map((file) => JSON.parse(readFileSync(file, "utf8")));
const dir = mkdtempSync(path.join(tmpdir(), "graph-call-profile-"));
const cf = (...args) =>
  execFileSync("node_modules/.bin/cf", args, { encoding: "utf8", maxBuffer: 32 * 1024 * 1024 });
const name = "edge-graph-staging-profile-" + crypto.randomUUID();
const create = ["d1", "create", "--name", name, "--primary-location-hint", "wnam"];
const tables = ["edges", "vertices", "scalar", "labels", "changes", "receipts", "grants", "meta"];
function batch(id, statements) {
  const file = path.join(dir, "statements.json");
  writeFileSync(file, JSON.stringify(statements), { mode: 0o600 });
  const results = JSON.parse(cf("d1", "query", id, "--batch", "@" + file));
  assert.equal(results.length, statements.length);
  for (const r of results) assert.ok(r.success);
  return results;
}
function replay(id, scenarios) {
  const grouped = new Map(),
    colos = new Set();
  for (const steps of scenarios) {
    const plans = new Map();
    for (let i = 0; i < steps.length; i += 64) {
      const chunk = steps.slice(i, i + 64);
      const results = batch(
        id,
        chunk.map(({ sql, params }) => ({ sql, params })),
      );
      results.forEach((r, j) => {
        const { sql, rows, prefix, operation, params } = chunk[j];
        assert.deepEqual(
          prefix ? r.results.slice(0, rows.length) : r.results,
          rows,
          operation + " " + sql,
        );
        if (operation === "fixture") return;
        colos.add(r.meta.served_by_colo);
        const entry = grouped.get(sql) ?? { sql, count: 0, rowsRead: 0, rowsWritten: 0, sqlMs: 0 };
        entry.count++;
        entry.rowsRead += r.meta.rows_read;
        entry.rowsWritten += r.meta.rows_written;
        entry.sqlMs += r.meta.timings.sql_duration_ms;
        grouped.set(sql, entry);
        if (!entry.plan) plans.set(sql, params);
      });
    }
    const entries = [...plans];
    if (entries.length) {
      const result = batch(
        id,
        entries.map(([sql, params]) => ({ sql: "EXPLAIN QUERY PLAN " + sql, params })),
      );
      entries.forEach(([sql], i) => {
        grouped.get(sql).plan = result[i].results.map((r) => r.detail);
      });
    }
    batch(
      id,
      tables.map((t) => ({ sql: "DROP TABLE " + t })),
    );
  }
  return { colos: [...colos], statements: [...grouped.values()] };
}
let id;
try {
  cf(...create, "--dry-run");
  id = JSON.parse(cf(...create)).uuid;
  assert.equal(JSON.parse(cf("d1", "get", id)).name, name);
  const [before, after] = traces.map((scenarios) => replay(id, scenarios));
  console.log(JSON.stringify({ date: new Date().toISOString(), before, after }, null, 2));
} finally {
  if (id) {
    assert.equal(JSON.parse(cf("d1", "get", id)).name, name);
    cf("d1", "delete", id, "--dry-run");
    cf("d1", "delete", id, "--force");
  }
  rmSync(dir, { recursive: true, force: true });
}
