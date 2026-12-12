import { conflict, id, invalid } from "./input";
import { edge, Store, vertex } from "./store";

type Kind = "vertex" | "edge";

export function entityRows(db: Store, kind: Kind, ids: string[]) {
  if (!ids.length) return [];
  const table = kind === "vertex" ? "vertices" : "edges";
  const slots = ids.map(() => "(?)").join(",");
  return db.run(
    `WITH wanted(id) AS (VALUES ${slots})
     SELECT e.* FROM wanted CROSS JOIN ${table} e ON e.id=wanted.id`,
    ...ids,
  );
}

export function entities(db: Store, kind: Kind, ids: string[]) {
  const items = new Map<string, ReturnType<typeof vertex> | ReturnType<typeof edge>>();
  for (const row of entityRows(db, kind, [...new Set(ids)])) {
    const item = kind === "vertex" ? vertex(row) : edge(row);
    items.set(item.id, item);
  }
  return ids.map((key) => items.get(key) ?? null);
}

export function getMany(db: Store, args: Record<string, unknown>) {
  const kind = args.kind ?? "vertex";
  if (kind !== "vertex" && kind !== "edge") invalid("kind must be vertex or edge.");
  if (!Array.isArray(args.ids) || args.ids.length < 1 || args.ids.length > 100)
    invalid("Provide 1–100 entity IDs.");
  const ids = args.ids.map((value) => id(value));
  const revision = db.meta().revision;
  if (args.revision !== undefined && args.revision !== revision)
    conflict("Graph changed. Restart lookup.");
  return { revision, items: entities(db, kind, ids) };
}
