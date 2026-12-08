import { id, integer, invalid, record } from "./input";
import { entities } from "./entities";
import { afterId, direction, neighbors, pageLimit, revision } from "./query";
import { column, Store, vertex } from "./store";

function valueKey(value: unknown) {
  if (
    value === null ||
    typeof value === "boolean" ||
    typeof value === "number" ||
    typeof value === "string"
  )
    return JSON.stringify(value);
  return invalid("Lookup values must be scalar JSON values.");
}
function scalarEntries(properties: string) {
  const entries = new Map<string, string>();
  for (const [key, value] of Object.entries(record(JSON.parse(properties)))) {
    if (value === null || typeof value !== "object") entries.set(key, valueKey(value));
  }
  return entries;
}
export function indexProperties(db: Store, vertexId: string, before: string, after: string) {
  const old = scalarEntries(before),
    current = scalarEntries(after);
  const removed = [...old.keys()].filter((key) => !current.has(key));
  if (removed.length)
    db.run(
      "DELETE FROM scalar WHERE vertex=? AND key IN (" + removed.map(() => "?").join(",") + ")",
      vertexId,
      ...removed,
    );
  const changed = [...current].filter(([key, value]) => old.get(key) !== value);
  if (changed.length)
    db.run(
      "INSERT INTO scalar VALUES " +
        changed.map(() => "(?,?,?)").join(",") +
        " ON CONFLICT(vertex,key) DO UPDATE SET value=excluded.value",
      ...changed.flatMap(([key, value]) => [vertexId, key, value]),
    );
}
export function find(db: Store, a: Record<string, unknown>, idsOnly = false) {
  const rev = revision(db, a),
    limit = pageLimit(a);
  if (typeof a.property !== "string" || a.property.length > 128)
    invalid("Specify a property name of at most 128 characters.");
  const after = afterId(a);
  const label = a.label === undefined ? undefined : id(a.label, "label");
  const membership =
    label === undefined
      ? ""
      : " AND EXISTS (SELECT 1 FROM labels l WHERE l.label=? AND l.vertex=s.vertex)";
  const rows = db.run(
    (idsOnly
      ? "SELECT s.vertex AS id FROM scalar s"
      : "SELECT v.* FROM scalar s JOIN vertices v ON v.id=s.vertex") +
      " WHERE s.key=? AND s.value=? AND s.vertex>?" +
      membership +
      " ORDER BY s.vertex LIMIT ?",
    a.property,
    valueKey(a.value),
    after,
    ...(label === undefined ? [] : [label]),
    limit + 1,
  );
  return {
    revision: rev,
    index: "scalar_lookup",
    items: idsOnly
      ? rows.slice(0, limit).map((r) => column(r.id))
      : rows.slice(0, limit).map(vertex),
    next: rows.length > limit ? column(rows[limit - 1].id) : null,
  };
}
export function vertexIds(db: Store, a: Record<string, unknown>) {
  if (a.property !== undefined || a.value !== undefined) return find(db, a, true);
  const rev = revision(db, a);
  const limit = pageLimit(a);
  const after = afterId(a);
  const rows =
    a.label === undefined
      ? db.run("SELECT id FROM vertices WHERE id>? ORDER BY id LIMIT ?", after, limit + 1)
      : db.run(
          "SELECT vertex AS id FROM labels WHERE label=? AND vertex>? ORDER BY vertex LIMIT ?",
          id(a.label, "label"),
          after,
          limit + 1,
        );
  const items = rows.slice(0, limit).map((r) => column(r.id));
  return { revision: rev, items, next: rows.length > limit ? items[limit - 1] : null };
}
const pattern =
  /^MATCH\s+\(a\)\s*(<-|-)\[r:([A-Za-z][A-Za-z0-9_]*)\](-|->)\s*\(b\)\s+WHERE\s+a\.id\s*=\s*\$([A-Za-z][A-Za-z0-9_]*)\s+RETURN\s+(a|b|r)\s+LIMIT\s+(\d+)$/i;
export function match(db: Store, a: Record<string, unknown>) {
  if (typeof a.query !== "string" || a.query.length > 512)
    invalid("Provide a bounded one-hop MATCH query.");
  const parsed = pattern.exec(a.query.trim());
  if (!parsed) invalid("Expected MATCH (a)-[r:TYPE]->(b) WHERE a.id = $id RETURN b LIMIT 50");
  const [, left, type, right, param, projection, limit] = parsed;
  const inbound = left === "<-";
  if (inbound !== (right === "-")) invalid("Specify exactly one direction.");
  const anchor = id(record(a.params)[param]),
    dir = inbound ? "in" : "out";
  const count = integer(Number(limit), 1, 100, "limit");
  if (projection.toLowerCase() === "r") {
    const page = neighbors(db, { id: anchor, type, direction: dir, limit: count });
    return {
      revision: page.revision,
      items: page.items,
      index: page.index,
      more: page.next !== null,
    };
  }
  const { anchor: source, other, index } = direction({ direction: dir });
  const rows = db.run(
    "SELECT " +
      other +
      " AS peer FROM edges WHERE " +
      source +
      "=? AND type=? ORDER BY " +
      other +
      ",id LIMIT ?",
    anchor,
    id(type, "type"),
    count + 1,
  );
  const projectAnchor = projection.toLowerCase() === "a";
  const ids = rows.slice(0, count).map((row) => (projectAnchor ? anchor : column(row.peer)));
  return {
    revision: db.meta().revision,
    items: entities(db, "vertex", ids),
    index,
    more: rows.length > count,
  };
}
