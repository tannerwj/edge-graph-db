import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { local, hosted } from "./verify-runtime.mjs";
import process from "node:process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { inventory, impact, recalled } from "../../research/recall/model.mjs";
import metadata from "./package.json" with { type: "json" };

const env = process.env.MCP_VERIFY_STAGING
  ? await hosted(process.env.MCP_VERIFY_STAGING)
  : await local();
const cleanup = new AsyncDisposableStack();
cleanup.defer(() => env.close());
async function db(op, args, token = env.owner, graph = env.graph) {
  const res = await env.dbFetch("/v1/graphs/" + graph + "/" + op, {
    method: "POST",
    headers: { Authorization: "Bearer " + token, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  return res.json();
}
async function grant(role, graph = env.graph) {
  const issued = await db("issueKey", { name: "verify", role }, env.owner, graph);
  assert.equal(issued.ok, true);
  cleanup.defer(async () => {
    const revoked = await db("revokeKey", { id: issued.result.id }, env.owner, graph);
    assert.equal(revoked.ok, true);
  });
  return issued.result;
}
async function connect(token, customFetch) {
  const client = new Client({ name: "edge-graph-verification", version: "1.0.0" });
  const transport = new StreamableHTTPClientTransport(env.mcpUrl, {
    fetch: customFetch ?? env.mcpFetch,
    requestInit: { headers: { ...env.mcpHeaders, Authorization: "Bearer " + token } },
  });
  cleanup.defer(() => client.close());
  await client.connect(transport);
  assert.equal(client.getServerVersion().version, metadata.version);
  return client;
}
async function tool(client, name, args = {}, expectedError) {
  const answer = await client.callTool({ name, arguments: args });
  const value = JSON.parse(answer.content[0].text);
  if (expectedError) {
    assert.equal(answer.isError, true);
    assert.equal(value.error.code, expectedError);
  } else assert.equal(value.ok, true, JSON.stringify(value.error));
  return value;
}
const edge = (from, type, to) => ({ op: "putEdge", id: from + "." + type, from, type, to });
function fixture() {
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
async function investigate(reader, expected, missing) {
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
async function writes(writer, other, reader, readKey) {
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
try {
  const health = await (await env.dbFetch("/health")).json();
  assert.equal(health.version, metadata.version);
  const initial = await db("stats", {});
  assert.equal(initial.result.revision, 0, "Use a fresh verification graph");
  const { operations, expected, missing } = fixture();
  for (let i = 0; i < operations.length; i += 128)
    assert.equal(
      (await db("transact", { requestId: randomUUID(), operations: operations.slice(i, i + 128) }))
        .ok,
      true,
    );
  const readGrant = await grant("read"),
    readKey = readGrant.token;
  const sibling = await grant("read", env.graph + "-other");
  const raw = (token, origin, message = { jsonrpc: "2.0", id: 8, method: "tools/list" }) =>
    (env.mcpFetch ?? fetch)(env.mcpUrl, {
      method: "POST",
      redirect: "manual",
      headers: {
        ...env.mcpHeaders,
        Authorization: "Bearer " + token,
        ...(origin ? { Origin: origin } : {}),
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
      },
      body: typeof message === "string" ? message : JSON.stringify(message),
    });
  const statsCall = {
    jsonrpc: "2.0",
    id: 11,
    method: "tools/call",
    params: { name: "graph_stats", arguments: {} },
  };
  const invalidCall = { ...statsCall, params: { name: "neighbors", arguments: {} } };
  assert.equal((await raw(env.owner)).status, 401);
  assert.equal((await raw(env.owner, undefined, statsCall)).status, 401);
  assert.equal((await raw(sibling.token, undefined, statsCall)).status, 403);
  assert.equal((await raw(sibling.token, undefined, invalidCall)).status, 403);
  assert.equal((await raw(readKey, "https://example.org", statsCall)).status, 403);
  const oversized = await raw(readKey, undefined, { ...statsCall, extra: "é".repeat(32768) });
  assert.equal(oversized.status, 413);
  const exact = JSON.stringify(statsCall).padEnd(65536);
  assert.equal((await raw(readKey, undefined, exact)).status, 200);
  assert.equal((await raw(readKey, undefined, exact + " ")).status, 413);
  assert.equal((await raw(sibling.token, undefined, exact + " ")).status, 403);
  assert.equal((await raw(sibling.token, undefined, "{")).status, 403);
  assert.equal((await raw(readKey, undefined, [statsCall])).status, 200);
  const validRead = await raw(readKey, undefined, statsCall);
  assert.equal(validRead.headers.get("cache-control"), "no-store");
  const stats = JSON.parse((await validRead.json()).result.content[0].text);
  assert.equal(stats.ok, true);
  assert.equal(stats.profile.accessRowsRead, 0);
  assert.ok(stats.profile.rowsRead >= 1);
  assert.equal((await raw(sibling.token)).status, 403);
  assert.equal((await raw(readKey, "https://example.org")).status, 403);
  const stamp = (await raw(readKey)).headers.get("X-Edge-Graph-MCP-Version");
  if (process.env.MCP_VERIFY_STAGING) assert.ok(stamp);
  const writeKey = (await grant("write")).token;
  if (env.readonlyFetch) {
    const readonly = await connect(writeKey, env.readonlyFetch);
    const { tools } = await readonly.listTools();
    assert.equal(tools.length, 12);
    assert.ok(tools.every((entry) => entry.annotations.readOnlyHint));
    const denied = await readonly.callTool({
      name: "preview_transaction",
      arguments: { operations: [{ op: "putVertex", id: "candidate" }] },
    });
    assert.equal(denied.isError, true);
    assert.match(denied.content[0].text, /Tool preview_transaction not found/);
  }
  const reader = await connect(readKey),
    writer = await connect(writeKey),
    other = await connect((await grant("write")).token);
  assert.equal((await reader.listTools()).tools.length, 12);
  assert.equal((await writer.listTools()).tools.length, 14);
  await assert.rejects(async () => {
    const answer = await reader.callTool({ name: "apply_transaction", arguments: {} });
    if (answer.isError) throw Error("Unavailable to reader");
  });
  const { resources } = await reader.listResources();
  const guide = await reader.readResource({ uri: resources[0].uri });
  assert.ok(guide.contents[0].text.includes(env.graph));
  assert.ok((await reader.getPrompt({ name: "investigate_impact" })).messages.length);
  const lookup = await tool(reader, "find_vertices", { property: "key", value: recalled });
  assert.equal(lookup.result.items[0].id, recalled);
  assert.ok((await tool(reader, "list_vertices", { label: "Service" })).result.next);
  assert.ok((await tool(reader, "list_edges")).result.next);
  const sample = [...expected.keys()][0];
  const neighbor = (
    await tool(reader, "neighbors", { id: sample, type: "RUNS_PROD", includeVertices: true })
  ).result.vertices[0];
  assert.deepEqual(
    (await tool(reader, "shortest_path", { id: sample, target: neighbor.id, type: "RUNS_PROD" }))
      .result.path,
    [sample, neighbor.id],
  );
  const probes = [sample, "absent-service", sample, recalled];
  const flags = await tool(reader, "relationship_presence", { ids: probes, type: "RUNS_PROD" });
  assert.deepEqual(
    flags.result.items,
    probes.map((id, n) => ({ id, state: ["connected", "missing", "connected", "unconnected"][n] })),
  );
  const inbound = await tool(reader, "relationship_presence", {
    ids: [neighbor.id],
    type: "RUNS_PROD",
    direction: "in",
  });
  assert.equal(inbound.result.items[0].state, "connected");
  const ids = await tool(reader, "vertex_ids", { label: "Service", limit: 1 });
  assert.deepEqual(ids.result.items, [sample]);
  assert.ok(ids.result.next);
  const all = await tool(reader, "vertex_ids", { limit: 3 });
  assert.deepEqual(
    all.result.items,
    (await tool(reader, "list_vertices", { limit: 3 })).result.items.map((v) => v.id),
  );
  const second = await tool(reader, "vertex_ids", {
    label: "Service",
    limit: 1,
    revision: ids.result.revision,
    after: ids.result.next,
  });
  assert.notEqual(second.result.items[0], sample);
  await tool(reader, "vertex_ids", { property: "key" }, "invalid");
  await tool(reader, "vertex_ids", { value: null }, "invalid");
  await tool(reader, "vertex_ids", { after: ids.result.next }, "invalid");
  await tool(
    reader,
    "relationship_presence",
    { ids: [sample], type: "RUNS_PROD", revision: 0 },
    "conflict",
  );
  await tool(reader, "vertex_ids", { value: sample, property: "key", revision: 0 }, "conflict");
  await investigate(reader, expected, missing);
  const lease = await db("beginBackup", { id: randomUUID() }, writeKey);
  assert.equal(lease.ok, true);
  try {
    await writes(writer, other, reader, readKey);
    const frozen = await db(
      "backupPage",
      { id: lease.result.id, revision: lease.result.revision, kind: "vertices", limit: 200 },
      writeKey,
    );
    assert.equal(frozen.ok, true);
    assert.equal(frozen.result.items.length, lease.result.vertices);
    assert.equal(
      frozen.result.items.some((v) => v.id === "candidate"),
      false,
    );
  } finally {
    assert.equal((await db("endBackup", { id: lease.result.id }, writeKey)).ok, true);
  }
  assert.equal((await db("revokeKey", { id: readGrant.id })).ok, true);
  assert.equal((await raw(readKey)).status, 403);
  assert.equal((await raw(readKey, undefined, statsCall)).status, 403);
  assert.equal((await raw(readKey, undefined, invalidCall)).status, 403);
  assert.equal((await raw(readKey, undefined, [statsCall])).status, 403);
  console.log(
    JSON.stringify({
      databaseVersion: health.version,
      databaseDeployment: health.deployment,
      mcpDeployment: stamp,
      scopedAccess: true,
      rollback: true,
      replay: true,
      stalePreviewRejected: true,
    }),
  );
} finally {
  await cleanup.disposeAsync();
}
