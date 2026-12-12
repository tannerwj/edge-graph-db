import { indexProperties } from "./lookup";
import { conflict, id, integer, invalid, isRecord, props, record } from "./input";
import { column, type Row, storedLabels, Store } from "./store";

function updateLabels(db: Store, key: string, before: string[], after: string[]) {
  for (const label of before) {
    if (!after.includes(label)) db.run("DELETE FROM labels WHERE label=? AND vertex=?", label, key);
  }
  const added = after.filter((label) => !before.includes(label));
  if (added.length)
    db.run(
      "INSERT INTO labels VALUES " + added.map(() => "(?,?)").join(","),
      ...added.flatMap((label) => [label, key]),
    );
}
function putVertex(db: Store, key: string, op: Record<string, unknown>, initial?: Row) {
  const input = op.labels ?? [];
  if (!Array.isArray(input) || input.length > 8) invalid("Specify at most eight labels.");
  const labels = [...new Set(input.map((x) => id(x, "label")))].sort();
  const encoded = JSON.stringify(labels);
  const properties = props(op.properties);
  const prior = initial ?? db.run("SELECT labels,properties FROM vertices WHERE id=?", key)[0];
  if (prior?.labels === encoded && prior.properties === properties) return;
  if (prior?.properties !== properties)
    indexProperties(db, key, prior ? column(prior.properties) : "{}", properties);
  if (prior?.labels !== encoded)
    updateLabels(db, key, prior ? storedLabels(prior.labels) : [], labels);
  db.run(
    "INSERT INTO vertices VALUES(?,?,?) ON CONFLICT(id) DO UPDATE SET labels=excluded.labels,properties=excluded.properties",
    key,
    encoded,
    properties,
  );
}
function preloadEndpoints(db: Store, operations: unknown[]) {
  const known = new Set<string>();
  if (operations.length < 2) return known;
  const endpoints = new Set<string>();
  for (const op of operations) {
    if (
      !isRecord(op) ||
      op.op !== "putEdge" ||
      typeof op.from !== "string" ||
      typeof op.to !== "string"
    )
      return known;
    endpoints.add(op.from);
    endpoints.add(op.to);
  }
  const ids = [...endpoints];
  for (let start = 0; start < ids.length; start += 64) {
    const group = ids.slice(start, start + 64);
    const slots = group.map(() => "(?)").join(",");
    const sql = `WITH wanted(id) AS (VALUES ${slots}) SELECT v.id FROM wanted CROSS JOIN vertices v ON v.id=wanted.id`;
    for (const row of db.run(sql, ...group)) known.add(column(row.id));
  }
  return known;
}
function exists(db: Store, known: Set<string>, key: string) {
  if (known.has(key)) return true;
  if (!db.run("SELECT 1 FROM vertices WHERE id=?", key).length) return false;
  known.add(key);
  return true;
}
function edgeValues(db: Store, known: Set<string>, key: string, op: Record<string, unknown>) {
  const from = id(op.from, "from"),
    to = id(op.to, "to"),
    type = id(op.type, "type");
  if (!exists(db, known, from) || !exists(db, known, to))
    conflict("Both edge endpoints must exist.");
  return [key, from, type, to, props(op.properties)];
}
function writeEdges(db: Store, batch: string[][]) {
  if (!batch.length) return;
  const slots = batch.map(() => "(?,?,?,?,?)").join(",");
  db.run(
    "INSERT INTO edges VALUES " +
      slots +
      " ON CONFLICT(id) DO UPDATE SET src=excluded.src,type=excluded.type,dst=excluded.dst,properties=excluded.properties",
    ...batch.flat(),
  );
  batch.length = 0;
}
function dropVertex(db: Store, key: string) {
  if (
    db.run(
      "SELECT 1 WHERE EXISTS(SELECT 1 FROM edges WHERE src=?) OR EXISTS(SELECT 1 FROM edges WHERE dst=?)",
      key,
      key,
    ).length
  )
    conflict("Remove incident edges first.");
  const prior = db.run("DELETE FROM vertices WHERE id=? RETURNING labels", key)[0];
  if (prior) updateLabels(db, key, storedLabels(prior.labels), []);
  db.run("DELETE FROM scalar WHERE vertex=?", key);
}
// A preview can supply the rows it just read. Each row is valid only until
// the first put or delete of that vertex, even when a later edit restores it.
export function apply(db: Store, operations: unknown[], initialVertices?: Map<string, Row>) {
  const known = preloadEndpoints(db, operations);
  const batch: string[][] = [];
  const events = [];
  for (const value of operations) {
    const op = record(value);
    const key = id(op.id);
    if (op.op === "putEdge") {
      batch.push(edgeValues(db, known, key, op));
      if (batch.length === 20) writeEdges(db, batch);
    } else {
      writeEdges(db, batch);
      switch (op.op) {
        case "putVertex":
          putVertex(db, key, op, initialVertices?.get(key));
          initialVertices?.delete(key);
          known.add(key);
          break;
        case "deleteVertex":
          dropVertex(db, key);
          initialVertices?.delete(key);
          known.delete(key);
          break;
        case "deleteEdge":
          db.run("DELETE FROM edges WHERE id=?", key);
          break;
        default:
          invalid("Unknown mutation.");
      }
    }
    events.push({ op: op.op, id: key });
  }
  writeEdges(db, batch);
  return events;
}
function lookupBatch(db: Store, principal: string, args: Record<string, unknown>, hash: string) {
  const key = id(args.requestId, "requestId");
  const prior = db.run(
    "SELECT digest,revision FROM receipts WHERE principal=? AND key=?",
    principal,
    key,
  )[0];
  if (prior && prior.digest !== hash)
    conflict("This request ID belongs to a different transaction.");
  if (!Array.isArray(args.operations) || !args.operations.length || args.operations.length > 128)
    invalid("Send 1–128 ordered operations.");
  return { key, operations: args.operations, prior: prior ? Number(prior.revision) : undefined };
}

// A miss can also mean the receipt aged out. Never infer that the batch failed.
export function transactionStatus(
  db: Store,
  principal: string,
  args: Record<string, unknown>,
  hash: string,
) {
  const { prior } = lookupBatch(db, principal, args, hash);
  return prior === undefined ? { state: "unknown" } : { state: "committed", revision: prior };
}

export function transact(
  db: Store,
  principal: string,
  args: Record<string, unknown>,
  hash: string,
) {
  const { key, operations, prior } = lookupBatch(db, principal, args, hash);
  if (prior !== undefined) return { revision: prior, replayed: true };
  const revision = db.meta().revision + 1;
  if (
    args.ifRevision !== undefined &&
    integer(args.ifRevision, 0, Number.MAX_SAFE_INTEGER, "ifRevision") !== revision - 1
  )
    conflict("Graph revision changed.");
  const events = apply(db, operations);
  db.advance(revision);
  db.run("INSERT INTO receipts VALUES(?,?,?,?)", principal, key, hash, revision);
  db.run("INSERT INTO changes VALUES(?,?)", revision, JSON.stringify(events));
  if (revision > 4096) {
    db.run("DELETE FROM receipts WHERE revision<=?", revision - 4096);
    db.run("DELETE FROM changes WHERE revision<=?", revision - 4096);
  }
  return { revision, replayed: false };
}
