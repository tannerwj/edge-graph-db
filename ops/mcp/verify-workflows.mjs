import assert from "node:assert/strict";
import { inventory, impact, recalled } from "../../research/recall/model.mjs";

export async function tool(client, name, args = {}, expectedError) {
  const answer = await client.callTool({ name, arguments: args });
  const value = JSON.parse(answer.content[0].text);
  if (expectedError) {
    assert.equal(answer.isError, true);
    assert.equal(value.error.code, expectedError);
  } else assert.equal(value.ok, true, JSON.stringify(value.error));
  return value;
}
const edge = (from, type, to) => ({ op: "putEdge", id: from + "." + type, from, type, to });
export function fixture() {
  const tables = inventory(16),
    expected = impact(tables, recalled);
  assert.equal(expected.size, 72);
  const imageIds = tables.images.filter((x) => x.components.includes(recalled)).map((x) => x.id);
  const services = tables.services.slice(0, 74);
  const ids = new Set([recalled, ...imageIds, ...services.flatMap((s) => [s.id, s.prod, s.owner])]);
  const vertices = [...ids].map((id) => ({
    op: "putVertex",
    id,
    labels: [id.startsWith("service") ? "Service" : "Asset"],
    properties: { key: id },
  }));
  const missing = services[0].id;
  const edges = [
    ...imageIds.map((id) => edge(id, "CONTAINS", recalled)),
    ...services.flatMap((s) => [
      edge(s.id, "RUNS_PROD", s.prod),
      ...(s.id === missing ? [] : [edge(s.id, "OWNED_BY", s.owner)]),
    ]),
  ];
  return { operations: [...vertices, ...edges], expected, missing };
}
export async function investigate(reader, expected, missing) {
  const steps = [
    { type: "CONTAINS", direction: "in" },
    { type: "RUNS_PROD", direction: "in" },
  ];
  const args = { id: recalled, steps };
  const start = performance.now();
  const walk = await tool(reader, "walk", args);
  assert.deepEqual(new Set(walk.result.endpoints), new Set(expected.keys()));
  const hit = await tool(reader, "walk", { ...args, budget: 3 }, "budget");
  assert.equal(hit.error.details.expanded, 4);
  let after,
    revision,
    pages = 0,
    rowsRead = 0,
    accessRowsRead = 0,
    bytes = 0;
  const evidence = new Map();
  do {
    const response = await tool(reader, "path_page", {
      ...args,
      limit: 11,
      budget: 25,
      ...(after ? { after, revision } : {}),
    });
    const page = response.result;
    if (revision !== undefined) assert.equal(page.revision, revision);
    revision = page.revision;
    after = page.next;
    pages++;
    rowsRead += response.profile.rowsRead;
    accessRowsRead += response.profile.accessRowsRead;
    bytes += Buffer.byteLength(JSON.stringify(response));
    for (const p of page.items) {
      assert.equal(p.edges.length, 2);
      evidence.set(p.vertices[1], p.edges);
    }
  } while (after);
  assert.equal(accessRowsRead, 0);
  assert.deepEqual(new Set(evidence.keys()), new Set(expected.keys()));
  const owners = await tool(reader, "neighbors", { id: missing, type: "OWNED_BY", revision });
  assert.equal(owners.result.items.length, 0);
  const actualOwners = new Map();
  let ownerCursor;
  do {
    const page = (
      await tool(reader, "path_page", {
        id: recalled,
        revision,
        steps: [...steps, { type: "OWNED_BY" }],
        limit: 32,
        ...(ownerCursor ? { after: ownerCursor } : {}),
      })
    ).result;
    for (const path of page.items) actualOwners.set(path.vertices[1], path.vertices[2]);
    ownerCursor = page.next;
  } while (ownerCursor);
  assert.deepEqual(actualOwners, new Map([...expected].filter(([id]) => id !== missing)));
  assert.deepEqual(
    [...evidence.keys()].filter((id) => !actualOwners.has(id)),
    [missing],
  );
  console.log(
    JSON.stringify({
      distinctServices: evidence.size,
      evidencePages: pages,
      pageQueryRowsRead: rowsRead,
      pageAccessRowsRead: accessRowsRead,
      pageResultBytes: bytes,
      investigationMs: Math.round(performance.now() - start),
      revision,
      missingOwner: missing,
    }),
  );
}
export async function writes(writer, other, reader, readKey, db) {
  const ops = [
    { op: "putVertex", id: "candidate" },
    { op: "putEdge", id: "candidate-edge", from: "candidate", to: recalled, type: "USES" },
  ];
  const prepare = async (operations) =>
    (await tool(writer, "preview_transaction", { operations })).preview;
  const initial = (await tool(reader, "graph_stats")).result;
  assert.equal((await db("preview", { operations: ops }, readKey)).status, 403);
  await tool(
    writer,
    "preview_transaction",
    { operations: [...ops, { op: "deleteVertex", id: recalled }] },
    "conflict",
  );
  const review = await tool(writer, "preview_transaction", { operations: ops });
  assert.equal(review.profile.accessRowsRead, 1);
  assert.equal(review.result.before.vertices[0], null);
  assert.equal(review.result.after.edges[0].from, "candidate");
  const snap = (await tool(reader, "graph_stats")).result;
  for (const field of ["revision", "vertices", "edges"]) assert.equal(snap[field], initial[field]);
  assert.deepEqual((await tool(reader, "get_entities", { ids: ["candidate"] })).result.items, [
    null,
  ]);
  const params = { preview: review.preview, operations: ops };
  assert.deepEqual((await tool(writer, "transaction_status", params)).result, { state: "unknown" });
  await tool(other, "transaction_status", params, "invalid_preview");
  await tool(
    writer,
    "transaction_status",
    { ...params, operations: ops.slice(0, 1) },
    "invalid_preview",
  );
  const denied = await reader
    .callTool({ name: "apply_transaction", arguments: params })
    .catch(() => ({ isError: true }));
  assert.equal(denied.isError, true);
  await tool(other, "apply_transaction", params, "invalid_preview");
  await tool(
    writer,
    "apply_transaction",
    { ...params, operations: ops.slice(0, 1) },
    "invalid_preview",
  );
  const stale = await prepare([{ op: "putVertex", id: "candidate-2" }]);
  const page = (
    await tool(reader, "path_page", {
      id: recalled,
      steps: [{ type: "CONTAINS", direction: "in" }],
      limit: 1,
    })
  ).result;
  assert.ok(page.next);
  const applied = await tool(writer, "apply_transaction", params);
  assert.equal(applied.result.replayed, false);
  const status = await tool(writer, "transaction_status", params);
  assert.deepEqual(status.result, { state: "committed", revision: applied.result.revision });
  assert.equal(status.profile.rowsWritten, 0);
  assert.equal((await tool(writer, "apply_transaction", params)).result.replayed, true);
  await tool(
    writer,
    "apply_transaction",
    { preview: stale, operations: [{ op: "putVertex", id: "candidate-2" }] },
    "conflict",
  );
  await tool(
    reader,
    "path_page",
    {
      id: recalled,
      steps: [{ type: "CONTAINS", direction: "in" }],
      after: page.next,
      revision: page.revision,
    },
    "conflict",
  );
  const changes = (await tool(reader, "changes", { since: initial.revision })).result;
  assert.equal(changes.items.length, 1);
  assert.equal(changes.items[0].events.length, 2);
}
