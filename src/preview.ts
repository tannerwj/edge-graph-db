import { entities } from "./entities";
import { conflict, id, integer, invalid, record } from "./input";
import { apply } from "./mutate";
import type { Store } from "./store";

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

export function preview(storage: DurableObjectStorage, db: Store, args: Record<string, unknown>) {
  const operations = args.operations;
  if (!Array.isArray(operations) || !operations.length || operations.length > 8)
    invalid("Preview 1–8 ordered operations.");
  const { vertices, edges } = targets(operations);
  const snapshot = () => ({
    vertices: entities(db, "vertex", vertices),
    edges: entities(db, "edge", edges),
  });
  const revision = db.meta().revision;
  if (
    args.ifRevision !== undefined &&
    integer(args.ifRevision, 0, Number.MAX_SAFE_INTEGER, "ifRevision") !== revision
  )
    conflict("Graph changed since the source read. Read the records again before previewing.");
  const before = snapshot();
  const rolledBack = new Error("Transaction preview completed");
  let after = before;
  try {
    storage.transactionSync(() => {
      apply(db, operations);
      after = snapshot();
      throw rolledBack;
    });
  } catch (error) {
    if (error === rolledBack) return { revision, ids: { vertices, edges }, before, after };
    throw error;
  }
  throw Error("Preview transaction returned without rollback");
}
