import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import { JSONParser } from "@streamparser/json";

const kinds = ["vertices", "edges"];
function invalid() {
  throw Error("Invalid backup format or checksum.");
}
function checksum(records) {
  const hash = createHash("sha256").update("[");
  for (const kind of kinds) {
    hash.update(kind === "vertices" ? "[" : ",[");
    let separator = "";
    for (const text of records(kind)) {
      hash.update(separator).update(text);
      separator = ",";
    }
    hash.update("]");
  }
  return hash.update("]").digest("hex");
}
async function stageFile(db, file) {
  db.exec(
    "PRAGMA journal_mode=OFF; PRAGMA cache_size=-4096; CREATE TABLE entities(kind TEXT,i INTEGER,body TEXT,PRIMARY KEY(kind,i)) WITHOUT ROWID; BEGIN",
  );
  const insert = db.prepare("INSERT INTO entities VALUES(?,?,?)");
  const counts = { vertices: 0, edges: 0 },
    fields = new Map();
  const parser = new JSONParser({ paths: ["$.*", "$.vertices.*", "$.edges.*"] });
  parser.onValue = ({ key, value, parent, stack }) => {
    if (stack.length === 2) {
      const kind = stack[1].key;
      if (!Array.isArray(parent) || !value || typeof value !== "object" || Array.isArray(value))
        invalid();
      insert.run(kind, counts[kind]++, JSON.stringify(value));
      parent.length = 0;
    } else {
      if (fields.has(key)) invalid();
      fields.set(key, value);
    }
  };
  for await (const chunk of createReadStream(file)) parser.write(chunk);
  if (!parser.isEnded) parser.end();
  if (!kinds.every((k) => Array.isArray(fields.get(k))) || fields.get("format") !== "edge-graph/1")
    invalid();
  db.exec("COMMIT");
  const rows = db.prepare("SELECT body FROM entities WHERE kind=? ORDER BY i");
  function* records(kind) {
    for (const row of rows.iterate(kind)) yield row.body;
  }
  const sha256 = checksum(records);
  if (sha256 !== fields.get("sha256")) invalid();
  return { records, sha256, ...counts };
}
function* batches(records) {
  let operations = [],
    bytes = 0;
  for (const kind of kinds) {
    for (const text of records(kind)) {
      const op = { ...JSON.parse(text), op: kind === "vertices" ? "putVertex" : "putEdge" };
      const size = Buffer.byteLength(JSON.stringify(op)) + 1;
      if (operations.length === 128 || (operations.length && bytes + size > 220000)) {
        yield operations;
        operations = [];
        bytes = 0;
      }
      operations.push(op);
      bytes += size;
    }
  }
  if (operations.length) yield operations;
}
async function verify(call, archive, revision) {
  const stats = await call("stats", {});
  if (stats.revision !== revision || kinds.some((k) => stats[k] !== archive[k]))
    throw Error("Restored counts or revision differ.");
  const hash = createHash("sha256").update("[");
  for (const kind of kinds) {
    hash.update(kind === "vertices" ? "[" : ",[");
    let after,
      count = 0;
    do {
      const page = await call(kind, { after, revision, limit: 100 });
      if (page.revision !== revision) throw Error("Restored graph changed during verification.");
      for (const item of page.items) hash.update(count++ ? "," : "").update(JSON.stringify(item));
      after = page.next;
    } while (after !== null);
    if (count !== archive[kind]) throw Error("Incomplete restore verification.");
    hash.update("]");
  }
  const sha256 = hash.update("]").digest("hex");
  if (sha256 !== archive.sha256) throw Error("Restored data does not match.");
  return { vertices: stats.vertices, edges: stats.edges, revision, sha256 };
}
async function importArchive(call, archive) {
  const { revision } = await call("stats", {});
  let i = 0;
  for (const operations of batches(archive.records)) {
    if (i >= revision - 1)
      await call("transact", {
        requestId: "restore-" + archive.sha256.slice(0, 32) + "-" + i,
        ifRevision: i,
        operations,
      });
    i++;
  }
  if (i < revision) throw Error("Restore conflict: destination has unrelated commits.");
  return verify(call, archive, i);
}
export async function restoreFile(call, file) {
  const db = new DatabaseSync("");
  try {
    return await importArchive(call, await stageFile(db, file));
  } finally {
    db.close();
  }
}
export async function restore(call, data) {
  if (data.format !== "edge-graph/1" || !kinds.every((k) => Array.isArray(data[k]))) invalid();
  function* records(kind) {
    for (const item of data[kind]) yield JSON.stringify(item);
  }
  if (checksum(records) !== data.sha256) invalid();
  return importArchive(call, {
    records,
    sha256: data.sha256,
    vertices: data.vertices.length,
    edges: data.edges.length,
  });
}
