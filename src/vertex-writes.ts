import { entityRows } from "./entities";
import { conflict, id, invalid, props } from "./input";
import { indexProperties } from "./lookup";
import { column, type Row, storedLabels, Store } from "./store";

function removeLabels(db: Store, key: string, before: string[], after: string[]) {
  for (const label of before) {
    if (!after.includes(label)) db.run("DELETE FROM labels WHERE label=? AND vertex=?", label, key);
  }
}

// Bind at most 100 parameters per statement. Each index has a different row width.
const inserts = {
  labels: { row: "(?,?)", width: 50, suffix: "" },
  scalar: {
    row: "(?,?,?)",
    width: 32,
    suffix: " ON CONFLICT(vertex,key) DO UPDATE SET value=excluded.value",
  },
  vertices: {
    row: "(?,?,?)",
    width: 32,
    suffix: " ON CONFLICT(id) DO UPDATE SET labels=excluded.labels,properties=excluded.properties",
  },
};
function insertRows(db: Store, table: keyof typeof inserts, rows: string[][]) {
  if (!rows.length) return;
  const spec = inserts[table];
  // Multi-row inserts on a table with triggers read a temporary row per
  // vertex. Keep previews and small commits on the direct path.
  const width = table === "vertices" && rows.length <= 8 ? 1 : spec.width;
  for (let i = 0; i < rows.length; i += width) {
    const group = rows.slice(i, i + width);
    const slots = Array(group.length).fill(spec.row).join(",");
    db.run(`INSERT INTO ${table} VALUES ${slots}${spec.suffix}`, ...group.flat());
  }
}

export function vertexInput(op: Record<string, unknown>) {
  const input = op.labels ?? [];
  if (!Array.isArray(input) || input.length > 8) invalid("Specify at most eight labels.");
  const labels = [...new Set(input.map((x) => id(x, "label")))].sort();
  return { labels, properties: props(op.properties) };
}

export function writeVertices(
  db: Store,
  batch: Map<string, ReturnType<typeof vertexInput>>,
  previewRows?: Map<string, Row>,
) {
  if (!batch.size) return;
  // A preview has already loaded every touched vertex, including known misses.
  const prior =
    previewRows ??
    new Map(entityRows(db, "vertex", [...batch.keys()]).map((row) => [column(row.id), row]));
  const values: string[][] = [];
  const labelRows: string[][] = [];
  const scalars: string[][] = [];
  for (const [key, { labels, properties }] of batch) {
    const row = prior.get(key);
    const encoded = JSON.stringify(labels);
    if (row?.labels === encoded && row.properties === properties) continue;
    if (row?.properties !== properties)
      indexProperties(db, key, row ? column(row.properties) : "{}", properties, scalars);
    if (row?.labels !== encoded) {
      const before = row ? storedLabels(row.labels) : [];
      removeLabels(db, key, before, labels);
      for (const label of labels) {
        if (!before.includes(label)) labelRows.push([label, key]);
      }
    }
    values.push([key, encoded, properties]);
    previewRows?.set(key, { id: key, labels: encoded, properties });
  }
  insertRows(db, "labels", labelRows);
  insertRows(db, "scalar", scalars);
  insertRows(db, "vertices", values);
  batch.clear();
}

export function dropVertex(db: Store, key: string) {
  if (
    db.run(
      "SELECT 1 WHERE EXISTS(SELECT 1 FROM edges WHERE src=?) OR EXISTS(SELECT 1 FROM edges WHERE dst=?)",
      key,
      key,
    ).length
  )
    conflict("Remove incident edges first.");
  const prior = db.run("DELETE FROM vertices WHERE id=? RETURNING labels", key)[0];
  if (prior) removeLabels(db, key, storedLabels(prior.labels), []);
  db.run("DELETE FROM scalar WHERE vertex=?", key);
}
