import { createHash, randomUUID } from "node:crypto";
import { createReadStream } from "node:fs";
import { link, open, rm, stat } from "node:fs/promises";
import { DatabaseSync } from "node:sqlite";

const digest = () => createHash("sha256");
const kinds = ["vertices", "edges"];

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    return false;
  }
}
async function fileHash(file) {
  const hash = digest();
  for await (const bytes of createReadStream(file)) hash.update(bytes);
  return hash.digest("hex");
}
function job(db, identity) {
  db.exec("PRAGMA locking_mode=EXCLUSIVE; BEGIN IMMEDIATE");
  const { application_id: app } = db.prepare("PRAGMA application_id").get();
  if (app !== 0x45474231) {
    if (app !== 0 || db.prepare("SELECT 1 FROM sqlite_schema LIMIT 1").get())
      throw Error("Unrecognized checkpoint file.");
    db.exec("PRAGMA application_id=0x45474231");
  }
  db.exec(`CREATE TABLE IF NOT EXISTS export_job (
    singleton INTEGER PRIMARY KEY, identity TEXT, id TEXT, header TEXT, checksum TEXT, file_hash TEXT);
    CREATE TABLE IF NOT EXISTS export_pages (
    kind TEXT, seq INTEGER, fragment TEXT, n INTEGER, cursor TEXT, PRIMARY KEY(kind,seq)) WITHOUT ROWID;`);
  db.prepare("INSERT OR IGNORE INTO export_job(singleton,identity,id) VALUES(1,?,?)").run(
    identity,
    randomUUID(),
  );
  const row = db.prepare("SELECT * FROM export_job WHERE singleton=1").get();
  if (row.identity !== identity) throw Error("Checkpoint belongs to another graph or origin.");
  db.exec("COMMIT");
  return row;
}
async function download(db, call, header, kind, limit) {
  let page = db
    .prepare("SELECT seq,cursor FROM export_pages WHERE kind=? ORDER BY seq DESC LIMIT 1")
    .get(kind);
  const insert = db.prepare("INSERT INTO export_pages VALUES(?,?,?,?,?)");
  while (page?.cursor !== null) {
    const after = page?.cursor;
    const { items, next, revision } = await call("backupPage", {
      id: header.id,
      revision: header.revision,
      kind,
      after,
      limit,
    });
    if (
      revision !== header.revision ||
      (next !== null && (typeof next !== "string" || next <= (after ?? "")))
    )
      throw Error("Invalid fixed backup page.");
    page = { seq: (page?.seq ?? 0) + 1, cursor: next };
    insert.run(kind, page.seq, JSON.stringify(items).slice(1, -1), items.length, next);
  }
  const { total } = db.prepare("SELECT sum(n) AS total FROM export_pages WHERE kind=?").get(kind);
  if (total !== header[kind]) throw Error("Fixed backup count mismatch.");
}
function* array(db, kind, hash) {
  let separator = "[";
  for (const { fragment } of db
    .prepare("SELECT fragment FROM export_pages WHERE kind=? AND n>0 ORDER BY seq")
    .iterate(kind)) {
    const chunk = separator + fragment;
    hash.update(chunk);
    yield chunk;
    separator = ",";
  }
  const end = separator === "[" ? "[]" : "]";
  hash.update(end);
  yield end;
}
function* encode(db, header, result) {
  const hash = digest();
  hash.update("[");
  yield '{"format":"edge-graph/1","revision":' + header.revision + ',"vertices":';
  yield* array(db, "vertices", hash);
  yield ',"edges":';
  hash.update(",");
  yield* array(db, "edges", hash);
  result.checksum = hash.update("]").digest("hex");
  yield ',"sha256":"' + result.checksum + '"}\n';
}
async function publish(db, file, header) {
  const temp = file + "." + header.id + ".part";
  await rm(temp, { force: true });
  const out = await open(temp, "wx", 0o600);
  const result = {};
  try {
    try {
      await out.writeFile(encode(db, header, result));
      await out.sync();
    } finally {
      await out.close();
    }
    const sum = await fileHash(temp);
    db.prepare("UPDATE export_job SET checksum=?,file_hash=? WHERE singleton=1").run(
      result.checksum,
      sum,
    );
    await link(temp, file);
    return result.checksum;
  } finally {
    await rm(temp, { force: true });
  }
}
async function resume(db, call, file, identity, limit) {
  const row = job(db, identity);
  let checksum = row.checksum;
  if (await exists(file)) {
    if (!row.file_hash || (await fileHash(file)) !== row.file_hash)
      throw Error("Output file already exists with different contents.");
    await rm(file + "." + row.id + ".part", { force: true });
  } else {
    const header = row.header ? JSON.parse(row.header) : await call("beginBackup", { id: row.id });
    if (header.id !== row.id) throw Error("Backup ID mismatch.");
    db.prepare("UPDATE export_job SET header=? WHERE singleton=1").run(JSON.stringify(header));
    for (const kind of kinds) await download(db, call, header, kind, limit);
    checksum = await publish(db, file, header);
  }
  try {
    await call("endBackup", { id: row.id });
  } catch (e) {
    if (e.status !== 410) throw e;
  }
  return checksum;
}
export async function exportFixed(call, file, identity, limit = 1024) {
  if (!Number.isInteger(limit) || limit < 1 || limit > 1024)
    throw Error("Fixed page size must be an integer from 1 to 1024.");
  const checkpoint = file + ".partial.sqlite";
  if (!(await exists(checkpoint)) && (await exists(file)))
    throw Error("Output file already exists.");
  await (await open(checkpoint, "a", 0o600)).close();
  const db = new DatabaseSync(checkpoint);
  let result;
  try {
    result = await resume(db, call, file, identity, limit);
  } finally {
    db.close();
  }
  await rm(checkpoint, { force: true });
  return result;
}
