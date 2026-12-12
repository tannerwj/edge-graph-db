import { dropVertex, vertexInput, writeVertices } from "./vertex-writes";
import { conflict, id, integer, invalid, isRecord, props, record } from "./input";
import { column, type Row, Store } from "./store";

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
// Flush before changing mutation kind. Adjacent vertex replacements can share
// their final write, but every input must be validated and recorded in order.
export function apply(db: Store, operations: unknown[], previewRows?: Map<string, Row>) {
  const known = preloadEndpoints(db, operations);
  const vertices = new Map<string, ReturnType<typeof vertexInput>>();
  const edges: string[][] = [];
  const events = [];
  for (const value of operations) {
    const op = record(value);
    const key = id(op.id);
    if (op.op !== "putVertex") writeVertices(db, vertices, previewRows);
    if (op.op !== "putEdge") writeEdges(db, edges);
    switch (op.op) {
      case "putVertex":
        vertices.set(key, vertexInput(op));
        known.add(key);
        if (vertices.size === 32) writeVertices(db, vertices, previewRows);
        break;
      case "putEdge":
        edges.push(edgeValues(db, known, key, op));
        if (edges.length === 20) writeEdges(db, edges);
        break;
      case "deleteVertex":
        dropVertex(db, key);
        previewRows?.delete(key);
        known.delete(key);
        break;
      case "deleteEdge":
        db.run("DELETE FROM edges WHERE id=?", key);
        break;
      default:
        invalid("Unknown mutation.");
    }
    events.push({ op: op.op, id: key });
  }
  writeVertices(db, vertices, previewRows);
  writeEdges(db, edges);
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
