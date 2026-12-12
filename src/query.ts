import { entities } from "./entities";
import { conflict, Fault, id, integer, invalid, record } from "./input";
import { column, edge, Store, vertex } from "./store";
type Args = Record<string, unknown>;

export function pageLimit(a: Args) {
  return integer(a.limit ?? 50, 1, 100, "limit");
}
export function revision(db: Store, a: Args) {
  const current = db.meta().revision;
  if (a.revision !== undefined && a.revision !== current)
    conflict("Graph changed. Restart pagination.");
  return current;
}
export function afterId(a: Args) {
  if (a.after !== undefined && a.revision === undefined)
    invalid("A continuation requires its revision.");
  return a.after === undefined ? "" : id(a.after, "after");
}
export function list(db: Store, a: Args, kind: "vertices" | "edges") {
  return { revision: revision(db, a), ...listPage(db, a, kind) };
}
function listPage(db: Store, a: Args, kind: "vertices" | "edges") {
  const after = afterId(a),
    limit = pageLimit(a);
  const rows =
    kind === "vertices" && a.label !== undefined
      ? db.run(
          "SELECT v.* FROM labels l JOIN vertices v ON v.id=l.vertex WHERE l.label=? AND l.vertex>? ORDER BY l.vertex LIMIT ?",
          id(a.label),
          after,
          limit + 1,
        )
      : db.run("SELECT * FROM " + kind + " WHERE id>? ORDER BY id LIMIT ?", after, limit + 1);
  const page = rows.slice(0, limit);
  return {
    items: kind === "edges" ? page.map(edge) : page.map(vertex),
    next: rows.length > limit ? column(page[limit - 1].id) : null,
  };
}
export function overview(db: Store, limit: number) {
  const stats = db.meta();
  return {
    stats,
    vertices: stats.vertices
      ? db.run("SELECT * FROM vertices ORDER BY id LIMIT ?", limit).map(vertex)
      : [],
    edges: stats.edges ? db.run("SELECT * FROM edges ORDER BY id LIMIT ?", limit).map(edge) : [],
  };
}
export function get(db: Store, a: Args) {
  const kind = a.kind ?? "vertex";
  if (kind !== "vertex" && kind !== "edge") invalid("kind must be vertex or edge.");
  const row = db.run(
    "SELECT * FROM " + (kind === "edge" ? "edges" : "vertices") + " WHERE id=?",
    id(a.id),
  )[0];
  if (!row) throw new Fault(404, "missing", "Entity does not exist.");
  return { revision: db.meta().revision, item: kind === "edge" ? edge(row) : vertex(row) };
}
export function direction(a: Args) {
  const dir = a.direction ?? "out";
  if (dir !== "out" && dir !== "in") invalid("direction must be in or out.");
  return dir === "out"
    ? { anchor: "src", other: "dst", index: "outgoing" }
    : { anchor: "dst", other: "src", index: "incoming" };
}
export function neighbors(db: Store, a: Args) {
  if (a.includeVertices !== undefined && typeof a.includeVertices !== "boolean")
    invalid("includeVertices must be a boolean.");
  const rev = revision(db, a),
    dir = direction(a),
    limit = pageLimit(a);
  if (a.after !== undefined && a.revision === undefined)
    invalid("A continuation requires its revision.");
  const after = a.after === undefined ? null : record(a.after);
  const key = after ? [id(after.vertex), id(after.edge)] : ["", ""];
  const peer = a.peer === undefined ? undefined : id(a.peer, "peer");
  if (peer !== undefined && after && key[0] !== peer)
    invalid("Cursor belongs to a different peer.");
  const predicate = peer === undefined ? "(" + dir.other + ",id)>(?,?)" : dir.other + "=? AND id>?";
  const rows = db.run(
    "SELECT * FROM edges WHERE " +
      dir.anchor +
      "=? AND type=? AND " +
      predicate +
      " ORDER BY " +
      dir.other +
      ",id LIMIT ?",
    id(a.id),
    id(a.type),
    peer ?? key[0],
    key[1],
    limit + 1,
  );
  const page = rows.slice(0, limit),
    last = page.at(-1);
  return {
    revision: rev,
    items: page.map(edge),
    ...(a.includeVertices
      ? {
          vertices: entities(db, "vertex", [...new Set(page.map((row) => column(row[dir.other])))]),
        }
      : {}),
    index: dir.index,
    next: last && rows.length > limit ? { vertex: last[dir.other], edge: last.id } : null,
  };
}
export function changes(db: Store, a: Args) {
  const current = db.meta().revision,
    since = integer(a.since ?? 0, 0, current, "since");
  if (since < current - 4096)
    throw new Fault(410, "expired", "Change cursor expired. Export a new snapshot.");
  const items = db
    .run(
      "SELECT revision,events FROM changes WHERE revision>? ORDER BY revision LIMIT ?",
      since,
      pageLimit(a),
    )
    .map((row) => ({ revision: row.revision, events: JSON.parse(column(row.events)) as unknown }));
  return { revision: current, items };
}
