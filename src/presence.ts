import { id, invalid } from "./input";
import { direction, revision } from "./query";
import type { Store } from "./store";

export function relationshipPresence(db: Store, args: Record<string, unknown>) {
  if (!Array.isArray(args.ids) || !args.ids.length || args.ids.length > 64)
    invalid("Specify 1–64 vertex IDs.");
  const ids = args.ids.map((key) => id(key));
  const type = id(args.type, "type");
  const { anchor } = direction(args);
  const rev = revision(db, args);
  const slots = ids.map((_, index) => "(" + index + ",?)").join(",");
  const items = db.run(
    "WITH wanted(pos,id) AS (VALUES " +
      slots +
      ") SELECT w.id, CASE " +
      "WHEN EXISTS (SELECT 1 FROM edges WHERE " +
      anchor +
      "=w.id AND type=?) THEN 'connected' " +
      "WHEN EXISTS (SELECT 1 FROM vertices WHERE id=w.id) THEN 'unconnected' ELSE 'missing' END AS state " +
      "FROM wanted w ORDER BY w.pos",
    ...ids,
    type,
  );
  return { revision: rev, items };
}
