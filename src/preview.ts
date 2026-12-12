import { entities, entityRows } from "./entities";
import { conflict, id, integer, invalid, record } from "./input";
import { apply } from "./mutate";
import { column, type Store, vertex } from "./store";

function targets(operations: unknown[]) {
  const vertices = new Set<string>(),
    edges = new Set<string>();
  for (const value of operations) {
    const op = record(value);
    const group = op.op === "putEdge" || op.op === "deleteEdge" ? edges : vertices;
    group.add(id(op.id));
  }
  return { vertices: [...vertices], edges: [...edges] };
}

function simulate<T>(storage: DurableObjectStorage, run: () => T): T {
  // transactionSync rolls back on throw. Only our own completion signal is a success.
  const rollback = new Error("Transaction preview completed");
  let result: T | undefined;
  try {
    storage.transactionSync(() => {
      result = run();
      throw rollback;
    });
  } catch (error) {
    if (error === rollback && result !== undefined) return result;
    throw error;
  }
  throw Error("Preview transaction returned without rollback");
}

export function preview(storage: DurableObjectStorage, db: Store, args: Record<string, unknown>) {
  const operations = args.operations;
  if (!Array.isArray(operations) || !operations.length || operations.length > 8)
    invalid("Preview 1–8 ordered operations.");
  const ids = targets(operations);
  const revision = db.meta().revision;
  if (
    args.ifRevision !== undefined &&
    integer(args.ifRevision, 0, Number.MAX_SAFE_INTEGER, "ifRevision") !== revision
  )
    conflict("Graph changed since the source read. Read the records again before previewing.");

  const rows = entityRows(db, "vertex", ids.vertices);
  const initial = new Map(rows.map((row) => [column(row.id), row]));
  const before = {
    vertices: ids.vertices.map((key) => {
      const row = initial.get(key);
      return row ? vertex(row) : null;
    }),
    edges: entities(db, "edge", ids.edges),
  };
  const after = simulate(storage, () => {
    apply(db, operations, initial);
    return {
      vertices: entities(db, "vertex", ids.vertices),
      edges: entities(db, "edge", ids.edges),
    };
  });
  return { revision, ids, before, after };
}
