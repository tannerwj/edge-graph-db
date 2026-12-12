import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { local, hosted } from "./verify-runtime.mjs";
import process from "node:process";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { fixture, investigate, tool, writes } from "./verify-workflows.mjs";
import { recalled } from "../../research/recall/model.mjs";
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
  assert.equal((await writer.listTools()).tools.length, 15);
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
    await writes(writer, other, reader, readKey, db);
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
