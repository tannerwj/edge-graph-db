import test from "node:test";
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { client, restore, snapshot } from "../scripts/graph.mjs";
import { exportFixed } from "../scripts/fixed-backup.mjs";
import { base, call, request, testKey } from "./support.mjs";

const graphName = () => "backup-" + crypto.randomUUID();
const mutation = (operations) => ({ requestId: crypto.randomUUID(), operations });
const vertex = (id, n) => ({
  op: "putVertex",
  id,
  labels: ["Tag"],
  properties: { n, nested: ["a", { n }] },
});
const edge = (id, from, to) => ({
  op: "putEdge",
  id,
  from,
  to,
  type: "LINK",
  properties: { weight: [1, 2] },
});
async function grant(graph, role) {
  return (await call(graph, "issueKey", { name: role, role })).result;
}
await test("fixed pages preserve the opening graph across deletes, inserts, UPSERTs and rollback", async () => {
  const graph = graphName(),
    own = client(base, graph, testKey());
  const writer = await grant(graph, "write"),
    other = await grant(graph, "write"),
    reader = await grant(graph, "read");
  const write = client(base, graph, writer.token);
  await write(
    "transact",
    mutation([
      vertex("a", 1),
      vertex("b", 2),
      vertex("c", 3),
      edge("first", "a", "b"),
      edge("parallel", "a", "b"),
      edge("loop", "b", "b"),
    ]),
  );
  const expected = await snapshot(write),
    id = crypto.randomUUID(),
    revision = expected.revision;
  const slot = await write("beginBackup", { id });
  assert.deepEqual(await write("beginBackup", { id }), slot);
  assert.equal((await own("backupStatus", {})).backup.id, id);
  const args = { id, revision, kind: "vertices", limit: 1 };
  assert.deepEqual((await write("backupPage", args)).items, expected.vertices.slice(0, 1));
  for (const op of ["beginBackup", "backupStatus", "backupPage", "endBackup"]) {
    assert.equal((await call(graph, op, args, reader.token)).status, 403);
    assert.equal((await call(graph, op, args, other.token)).status, 403);
  }
  assert.equal((await call(graphName(), "backupPage", args, writer.token)).status, 403);
  assert.equal(
    (await request(base + "/example/backupPage", { method: "POST", body: "{}" })).status,
    403,
  );
  await assert.rejects(write("beginBackup", { id: crypto.randomUUID() }), /already open/);
  await assert.rejects(write("backupPage", { ...args, revision: revision + 1 }), /revision/);
  await assert.rejects(
    write("transact", mutation([vertex("b", 999), edge("bad", "b", "missing")])),
    /endpoints/,
  );
  await write(
    "transact",
    mutation([
      vertex("a", 4),
      vertex("a", 5),
      { op: "deleteVertex", id: "c" },
      vertex("c", 6),
      vertex("bb", 7),
      edge("parallel", "b", "a"),
      { op: "deleteEdge", id: "first" },
      edge("later", "bb", "a"),
      { op: "deleteEdge", id: "loop" },
      edge("loop", "c", "b"),
    ]),
  );
  for (const kind of ["vertices", "edges"]) {
    const rows = [],
      limit = 1;
    let after;
    do {
      const page = await write("backupPage", { id, revision, kind, limit, after });
      rows.push(...page.items);
      after = page.next;
    } while (after !== null);
    assert.deepEqual(rows, expected[kind]);
  }
  assert.notEqual((await snapshot(write)).sha256, expected.sha256);
  await own("revokeKey", { id: writer.id });
  assert.equal((await call(graph, "backupPage", args, writer.token)).status, 403);
  await own("transact", mutation([edge("fast", "a", "b"), edge("another", "a", "c")]));
  await own("traverse", { id: "a", type: "LINK", target: "b", depth: 1 });
  await own("endBackup", { id });
  assert.equal((await call(graph, "backupPage", args)).status, 410);
  assert.equal((await own("backupStatus", {})).backup, null);
});
await test("disk checkpoint resumes after lost page and release replies and verifies the published file", async (t) => {
  const graph = graphName(),
    api = client(base, graph, testKey()),
    dir = await mkdtemp(join(tmpdir(), "edge-backup-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "backup.json");
  await api(
    "transact",
    mutation([vertex("a", 1), vertex("b", 2), vertex("c", 3), edge("loop", "b", "b")]),
  );
  const expected = await snapshot(api);
  async function interrupted(op, args) {
    const result = await api(op, args);
    if (op === "backupPage" && args.after === "a") throw Error("lost page reply");
    return result;
  }
  await assert.rejects(exportFixed(interrupted, file, graph, 1), /lost page/);
  await assert.rejects(stat(file), { code: "ENOENT" });
  await assert.rejects(exportFixed(api, file, "other", 1), /another graph/);
  await api(
    "transact",
    mutation([vertex("aa", 11), vertex("b", 22), { op: "deleteEdge", id: "loop" }]),
  );
  const cursors = [];
  async function releaseLost(op, args) {
    if (op === "backupPage" && args.kind === "vertices") cursors.push(args.after);
    const result = await api(op, args);
    if (op === "endBackup") throw Error("lost release reply");
    return result;
  }
  await assert.rejects(exportFixed(releaseLost, file, graph, 1), /lost release/);
  assert.deepEqual(cursors, ["a", "aa", "b"]);
  const encoded = await readFile(file);
  assert.deepEqual(JSON.parse(encoded), expected);
  await writeFile(file, "occupied");
  await assert.rejects(exportFixed(api, file, graph), /different contents/);
  assert.equal(await readFile(file, "utf8"), "occupied");
  await writeFile(file, encoded);
  assert.equal(await exportFixed(api, file, graph), expected.sha256);
  await assert.rejects(stat(file + ".partial.sqlite"), { code: "ENOENT" });
  await assert.rejects(exportFixed(api, file, graph), /already exists/);
  const copy = await restore(client(base, graphName(), testKey()), JSON.parse(encoded));
  assert.equal(copy.sha256, expected.sha256);
});
await test("an empty fixed export is a portable backup", async (t) => {
  const graph = graphName(),
    api = client(base, graph, testKey()),
    dir = await mkdtemp(join(tmpdir(), "edge-empty-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "empty.json");
  assert.equal(await exportFixed(api, file, graph), (await snapshot(api)).sha256);
});

await test("a second client cannot reuse a busy checkpoint or silently restart a released revision", async (t) => {
  const graph = graphName(),
    api = client(base, graph, testKey()),
    dir = await mkdtemp(join(tmpdir(), "edge-lease-"));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, "graph.json");
  const opened = Promise.withResolvers(),
    proceed = Promise.withResolvers();
  async function stopped(op, args) {
    if (op === "backupPage") {
      opened.resolve(args.id);
      await proceed.promise;
    }
    return api(op, args);
  }
  const first = exportFixed(stopped, file, graph);
  const id = await opened.promise;
  try {
    await assert.rejects(exportFixed(api, file, graph), /locked|busy/i);
    await api("endBackup", { id });
  } finally {
    proceed.resolve();
  }
  await assert.rejects(first, { status: 410 });
  await assert.rejects(exportFixed(api, file, graph), { status: 410 });
  await assert.rejects(stat(file), { code: "ENOENT" });
  assert.equal((await api("backupStatus", {})).backup, null);
});
