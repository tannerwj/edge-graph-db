import type { TraversalStep } from "../client/index";
import { id, invalid } from "./input";
import { direction, revision } from "./query";
import { column, type Store } from "./store";

const batchSize = 64;

function wanted(ids: string[]) {
  return `WITH wanted(id) AS (VALUES ${ids.map(() => "(?)").join(",")})`;
}

// Path endpoints exist at the current revision. Return only the gaps and skip
// both vertex lookups and the cost of materializing every matching edge.
export function unconnectedEndpoints(db: Store, ids: string[], check: TraversalStep) {
  const { anchor } = direction(check);
  const unique = [...new Set(ids)];
  const gaps = new Set<string>();
  for (let i = 0; i < unique.length; i += batchSize) {
    const batch = unique.slice(i, i + batchSize);
    const rows = db.run(
      `${wanted(batch)}
       SELECT w.id FROM wanted w
       WHERE NOT EXISTS (SELECT 1 FROM edges WHERE ${anchor}=w.id AND type=?)`,
      ...batch,
      check.type,
    );
    for (const row of rows) gaps.add(column(row.id));
  }
  return unique.filter((key) => gaps.has(key));
}

export function relationshipPresence(db: Store, args: Record<string, unknown>) {
  if (!Array.isArray(args.ids) || !args.ids.length || args.ids.length > batchSize)
    invalid("Specify 1–64 vertex IDs.");
  const ids = args.ids.map((key) => id(key));
  const type = id(args.type, "type");
  const { anchor } = direction(args);
  const rev = revision(db, args);

  // A matching edge proves the vertex exists. Only check vertices on a miss.
  const unique = [...new Set(ids)];
  const rows = db.run(
    `${wanted(unique)}
     SELECT w.id, CASE
       WHEN EXISTS (SELECT 1 FROM edges WHERE ${anchor}=w.id AND type=?) THEN 'connected'
       WHEN EXISTS (SELECT 1 FROM vertices WHERE id=w.id) THEN 'unconnected'
       ELSE 'missing'
     END AS state FROM wanted w`,
    ...unique,
    type,
  );
  const byId = new Map(rows.map((row) => [column(row.id), row]));
  return { revision: rev, items: ids.map((key) => byId.get(key)) };
}
