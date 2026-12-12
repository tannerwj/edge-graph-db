import { record } from "./input";
export const schema = `
CREATE TABLE IF NOT EXISTS meta (singleton INTEGER PRIMARY KEY, revision INTEGER NOT NULL, vertices INTEGER NOT NULL, edges INTEGER NOT NULL);
INSERT OR IGNORE INTO meta VALUES (1,0,0,0);
CREATE TABLE IF NOT EXISTS vertices (id TEXT PRIMARY KEY, labels TEXT NOT NULL, properties TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS labels (label TEXT, vertex TEXT, PRIMARY KEY(label,vertex)) WITHOUT ROWID;
CREATE TABLE IF NOT EXISTS edges (id TEXT PRIMARY KEY, src TEXT NOT NULL, type TEXT NOT NULL, dst TEXT NOT NULL, properties TEXT NOT NULL);
CREATE INDEX IF NOT EXISTS outgoing ON edges(src,type,dst,id);
CREATE INDEX IF NOT EXISTS incoming ON edges(dst,type,src,id);
CREATE TABLE IF NOT EXISTS scalar (vertex TEXT, key TEXT, value TEXT NOT NULL, PRIMARY KEY(vertex,key)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS scalar_lookup ON scalar(key,value,vertex);
CREATE TABLE IF NOT EXISTS receipts (principal TEXT, key TEXT, digest TEXT NOT NULL, revision INTEGER NOT NULL, PRIMARY KEY(principal,key)) WITHOUT ROWID;
CREATE INDEX IF NOT EXISTS receipt_age ON receipts(revision);
CREATE TABLE IF NOT EXISTS changes (revision INTEGER PRIMARY KEY, events TEXT NOT NULL);
CREATE TABLE IF NOT EXISTS backup_slot (slot INTEGER PRIMARY KEY CHECK(slot=1), id TEXT NOT NULL, principal TEXT NOT NULL, revision INTEGER NOT NULL, vertices INTEGER NOT NULL, edges INTEGER NOT NULL, expires INTEGER NOT NULL);
CREATE TABLE IF NOT EXISTS grants (id TEXT PRIMARY KEY, name TEXT NOT NULL, role TEXT NOT NULL);
CREATE TRIGGER IF NOT EXISTS add_vertex AFTER INSERT ON vertices BEGIN UPDATE meta SET vertices=vertices+1; END;
CREATE TRIGGER IF NOT EXISTS drop_vertex AFTER DELETE ON vertices BEGIN UPDATE meta SET vertices=vertices-1; END;
CREATE TRIGGER IF NOT EXISTS add_edge AFTER INSERT ON edges BEGIN UPDATE meta SET edges=edges+1; END;
CREATE TRIGGER IF NOT EXISTS drop_edge AFTER DELETE ON edges BEGIN UPDATE meta SET edges=edges-1; END;
`;

function metadata(row: Row) {
  return {
    revision: Number(row.revision),
    vertices: Number(row.vertices),
    edges: Number(row.edges),
  };
}
export type Snapshot = { meta?: ReturnType<typeof metadata> };

export class Store {
  constructor(
    readonly sql: SqlStorage,
    private readonly snapshot?: Snapshot,
    readonly profile = { rowsRead: 0, rowsWritten: 0, sqlCalls: 0 },
  ) {}
  get rowsRead() {
    return this.profile.rowsRead;
  }
  run(query: string, ...values: (string | number | null)[]) {
    this.profile.sqlCalls++;
    const cursor = this.sql.exec(query, ...values);
    const rows = cursor.toArray();
    this.profile.rowsRead += cursor.rowsRead;
    this.profile.rowsWritten += cursor.rowsWritten;
    return rows;
  }
  *stream(query: string, ...values: (string | number | null)[]) {
    this.profile.sqlCalls++;
    const cursor = this.sql.exec(query, ...values);
    try {
      yield* cursor;
    } finally {
      this.profile.rowsRead += cursor.rowsRead;
      this.profile.rowsWritten += cursor.rowsWritten;
    }
  }
  meta() {
    if (this.snapshot?.meta) return this.snapshot.meta;
    const result = metadata(
      this.run("SELECT revision,vertices,edges FROM meta WHERE singleton=1")[0],
    );
    if (this.snapshot) this.snapshot.meta = result;
    return result;
  }
  advance(revision: number) {
    const row = this.run(
      "UPDATE meta SET revision=? WHERE singleton=1 RETURNING revision,vertices,edges",
      revision,
    )[0];
    if (this.snapshot) this.snapshot.meta = metadata(row);
  }
}

export type Row = Record<string, SqlStorageValue>;
export function column(value: unknown): string {
  if (typeof value !== "string") throw new Error("Invalid stored text column");
  return value;
}
export function storedLabels(value: SqlStorageValue): string[] {
  const labels: unknown = JSON.parse(column(value));
  if (!Array.isArray(labels) || !labels.every((s): s is string => typeof s === "string"))
    throw new Error("Invalid stored labels");
  return labels;
}
export function vertex(row: Row) {
  return {
    id: column(row.id),
    labels: storedLabels(row.labels),
    properties: record(JSON.parse(column(row.properties))),
  };
}
export function edge(row: Row) {
  return {
    id: column(row.id),
    from: column(row.src),
    type: column(row.type),
    to: column(row.dst),
    properties: record(JSON.parse(column(row.properties))),
  };
}
