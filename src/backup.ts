import { deny } from "./auth";
import { conflict, Fault, id, integer, invalid } from "./input";
import { column, edge, Store, vertex } from "./store";

type Args = Record<string, unknown>;
const tables = {
  vertices: ["labels", "properties"],
  edges: ["src", "type", "dst", "properties"],
} as const;
function capture(table: keyof typeof tables) {
  const columns = tables[table],
    copy = "backup_" + table;
  const create = `CREATE TABLE IF NOT EXISTS ${copy}(id TEXT PRIMARY KEY,${columns.map((c) => c + " TEXT").join(",")}) WITHOUT ROWID;`;
  const triggers = ["INSERT", "UPDATE", "DELETE"].map((event) => {
    const inserted = event === "INSERT",
      ref = inserted ? "NEW" : "OLD";
    const values = inserted ? columns.map(() => "NULL") : columns.map((c) => "OLD." + c);
    return `CREATE TRIGGER ${copy}_${event} ${inserted ? "AFTER" : "BEFORE"} ${event} ON ${table}
    BEGIN INSERT INTO ${copy} SELECT ${ref}.id,${values.join(",")}
    WHERE NOT EXISTS (SELECT 1 FROM ${copy} WHERE id=${ref}.id); END;`;
  });
  return create + triggers.join("");
}
function discard(db: Store) {
  for (const name of Object.keys(tables)) {
    for (const event of ["INSERT", "UPDATE", "DELETE"])
      db.sql.exec(`DROP TRIGGER backup_${name}_${event}`);
    db.run("DELETE FROM backup_" + name);
  }
  db.run("DELETE FROM backup_slot");
}
function active(db: Store) {
  const r = db.run("SELECT * FROM backup_slot WHERE slot=1")[0];
  if (!r) return undefined;
  return {
    id: column(r.id),
    principal: column(r.principal),
    revision: Number(r.revision),
    vertices: Number(r.vertices),
    edges: Number(r.edges),
    expiresAt: Number(r.expires),
  };
}
export function expireBackup(db: Store) {
  const slot = active(db);
  if (!slot || slot.expiresAt > Date.now()) return slot?.expiresAt;
  discard(db);
  return undefined;
}
function info(slot: NonNullable<ReturnType<typeof active>>) {
  return {
    id: slot.id,
    revision: slot.revision,
    vertices: slot.vertices,
    edges: slot.edges,
    expiresAt: slot.expiresAt,
  };
}
function begin(db: Store, principal: string, key: string, slot: ReturnType<typeof active>) {
  if (slot && slot.expiresAt > Date.now()) {
    if (slot.id !== key) conflict("A fixed backup is already open.");
    if (principal !== slot.principal && principal !== "owner") deny();
    return info(slot);
  }
  if (slot) discard(db);
  const state = { ...db.meta(), id: key, expiresAt: Date.now() + 3600_000 };
  db.sql.exec(capture("vertices") + capture("edges"));
  db.run(
    "INSERT INTO backup_slot VALUES(1,?,?,?,?,?,?)",
    key,
    principal,
    state.revision,
    state.vertices,
    state.edges,
    state.expiresAt,
  );
  return state;
}
export function backup(db: Store, principal: string, op: string, a: Args) {
  if (!["beginBackup", "endBackup", "backupPage", "backupStatus"].includes(op))
    throw new Fault(404, "unknown_operation", "Unknown graph operation.");
  const slot = active(db);
  if (op === "backupStatus") {
    if (slot && principal !== "owner" && principal !== slot.principal) deny();
    return { backup: slot ? info(slot) : null };
  }
  const key = id(a.id);
  if (op === "beginBackup") return begin(db, principal, key, slot);
  if (!slot || slot.id !== key)
    throw new Fault(410, "expired", "Fixed backup is no longer available.");
  if (principal !== slot.principal && principal !== "owner") deny();
  if (op === "endBackup") {
    discard(db);
    return { released: true };
  }
  if (slot.expiresAt <= Date.now()) throw new Fault(410, "expired", "Fixed backup expired.");
  if (a.revision !== slot.revision) conflict("Wrong fixed backup revision.");
  const kind = a.kind;
  if (kind !== "vertices" && kind !== "edges") invalid("Choose vertices or edges.");
  return page(db, kind, slot, a);
}
function page(
  db: Store,
  kind: keyof typeof tables,
  slot: NonNullable<ReturnType<typeof active>>,
  a: Args,
) {
  const after = a.after === undefined ? "" : id(a.after),
    limit = integer(a.limit ?? 512, 1, 1024, "limit");
  const items: ReturnType<typeof vertex | typeof edge>[] = [];
  if (!slot[kind]) return { revision: slot.revision, items, next: null };
  const columns = ["id", ...tables[kind]].join(",");
  const rows = db.run(
    `SELECT ${columns},0 AS saved FROM ${kind} WHERE id>? UNION ALL
     SELECT ${columns},1 AS saved FROM backup_${kind} WHERE id>? ORDER BY id LIMIT ?`,
    after,
    after,
    limit + 2,
  );
  const decode = kind === "vertices" ? vertex : edge;
  let i = 0;
  while (i < Math.min(limit, rows.length)) {
    let row = rows[i++];
    if (i < rows.length && rows[i].id === row.id) {
      if (rows[i].saved === 1) row = rows[i];
      i++;
    }
    if (row.properties !== null) items.push(decode(row));
  }
  return { revision: slot.revision, items, next: i < rows.length ? column(rows[i - 1].id) : null };
}
