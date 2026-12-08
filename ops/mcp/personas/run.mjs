import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import process from "node:process";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { local, hosted } from "../verify-runtime.mjs";
import { affected, packageId, records, releaseId, services } from "./inventory.mjs";

const mode = process.argv[2];
assert.ok(["baseline", "batch", "improved"].includes(mode));
const improved = mode !== "baseline";
const env = process.env.MCP_PERSONA_STAGING
  ? await hosted(process.env.MCP_PERSONA_STAGING)
  : await local();
const clients = [],
  grants = [];
async function database(op, args) {
  const response = await env.dbFetch("/v1/graphs/" + env.graph + "/" + op, {
    method: "POST",
    headers: { Authorization: "Bearer " + env.owner, "Content-Type": "application/json" },
    body: JSON.stringify(args),
  });
  const value = await response.json();
  assert.ok(value.ok, value.error?.message);
  return value.result;
}
async function connect(role, name) {
  const grant = await database("issueKey", { role, name });
  grants.push(grant.id);
  const client = new Client({ name, version: "1" });
  await client.connect(
    new StreamableHTTPClientTransport(env.mcpUrl, {
      requestInit: { headers: { ...env.mcpHeaders, Authorization: "Bearer " + grant.token } },
    }),
  );
  clients.push(client);
  return client;
}
function measure(client) {
  const counts = { calls: 0, payloadBytes: 0, successfulRowsRead: 0 };
  const call = async (name, args, expected) => {
    const response = await client.callTool({ name, arguments: args });
    counts.calls++;
    const body = response.content[0].text;
    counts.payloadBytes += Buffer.byteLength(body);
    const value = JSON.parse(body);
    if (expected) assert.equal(value.error?.code, expected);
    else assert.ok(value.ok, value.error?.message);
    if (value.ok)
      counts.successfulRowsRead += value.profile.rowsRead + value.profile.accessRowsRead;
    return value;
  };
  return { call, counts };
}
const steps = [
  { type: "CONTAINS", direction: "in" },
  { type: "RUNS_PROD", direction: "in" },
];
async function pages(call, name, args, visit) {
  let after,
    revision = args.revision;
  do {
    const value = (
      await call(name, {
        ...args,
        ...(revision === undefined ? {} : { revision }),
        ...(after == null ? {} : { after }),
      })
    ).result;
    if (revision !== undefined) assert.equal(value.revision, revision);
    revision = value.revision;
    visit(value.items);
    after = value.next;
  } while (after !== null);
  return revision;
}
async function incident(client) {
  const { call, counts } = measure(client);
  const evidence = new Set(),
    owned = new Set();
  if (!improved) await call("walk", { id: packageId, steps, budget: 512 }, "budget");
  const rev = await pages(
    call,
    "path_page",
    { id: packageId, steps, limit: mode === "improved" ? 96 : 32 },
    (paths) => {
      for (const p of paths) evidence.add(JSON.stringify([p.vertices, p.edges]));
    },
  );
  const expected = services.filter((s) => affected.has(s.id));
  assert.deepEqual(
    evidence,
    new Set(
      expected.flatMap((s) =>
        s.deployments.map((slot) =>
          JSON.stringify([
            [s.prod, s.id],
            [s.prod + "." + packageId, s.id + "." + slot],
          ]),
        ),
      ),
    ),
  );
  if (improved) {
    const serviceIds = [...new Set([...evidence].map((p) => JSON.parse(p)[0][1]))];
    for (let i = 0; i < serviceIds.length; i += 64) {
      const result = (
        await call("relationship_presence", {
          ids: serviceIds.slice(i, i + 64),
          type: "OWNED_BY",
          revision: rev,
        })
      ).result;
      for (const item of result.items) {
        assert.notEqual(item.state, "missing");
        if (item.state === "connected") owned.add(item.id);
      }
    }
  } else {
    await pages(
      call,
      "path_page",
      { id: packageId, steps: [...steps, { type: "OWNED_BY" }], revision: rev, limit: 32 },
      (paths) => {
        for (const p of paths) owned.add(p.vertices[1]);
      },
    );
  }
  assert.deepEqual(owned, new Set(expected.filter((s) => s.owners.length).map((s) => s.id)));
  return {
    ...counts,
    evidence: evidence.size,
    affected: expected.length,
    missingOwners: expected.length - owned.size,
  };
}
async function audit(client) {
  const { call, counts } = measure(client);
  const ids = [];
  await pages(
    call,
    improved ? "vertex_ids" : "find_vertices",
    { label: "Service", property: "tier", value: 1, limit: improved ? 100 : 8 },
    (items) => ids.push(...(improved ? items : items.map((s) => s.id))),
  );
  assert.deepEqual(
    ids,
    services
      .filter((s) => s.tier === 1)
      .map((s) => s.id)
      .sort(),
  );
  return { ...counts, matches: ids.length };
}
const replace = (item, fields) => [
  { op: "putVertex", ...item, properties: { ...item.properties, ...fields } },
];
async function commit(call, operations) {
  const { preview } = await call("preview_transaction", { operations });
  await call("apply_transaction", { operations, preview });
}
async function release(client, concurrent) {
  const { call, counts } = measure(client),
    other = measure(concurrent).call;
  const read = async () => (await call("get_entities", { ids: [releaseId] })).result;
  const original = await read();
  const ticket = randomUUID();
  await commit(other, replace(original.items[0], { ticket }));
  const track = original.items[0].properties.track === "stable" ? "canary" : "stable";
  const ops = replace(original.items[0], { track });
  let stalePreviewIssued = false;
  if (improved)
    await call(
      "preview_transaction",
      { operations: ops, ifRevision: original.revision },
      "conflict",
    );
  else {
    const preview = await call("preview_transaction", { operations: ops });
    stalePreviewIssued = Boolean(
      preview.preview &&
      preview.result.before.vertices[0].properties.ticket === ticket &&
      preview.result.after.vertices[0].properties.ticket !== ticket,
    );
    assert.equal(stalePreviewIssued, true);
  }
  const fresh = await read(),
    operations = replace(fresh.items[0], { track });
  const { preview } = await call("preview_transaction", {
    operations,
    ...(improved ? { ifRevision: fresh.revision } : {}),
  });
  const applied = await call("apply_transaction", { operations, preview });
  const replay = await call("apply_transaction", { operations, preview });
  assert.equal(replay.result.replayed, true);
  assert.equal(replay.result.revision, applied.result.revision);
  const final = await read();
  assert.deepEqual(final.items[0].properties, { ...original.items[0].properties, ticket, track });
  return { ...counts, stalePreviewIssued, preservedConcurrentEdit: true };
}

try {
  const { vertices, edges } = records(),
    start = await database("stats", {});
  if (!start.revision) {
    const all = [...vertices, ...edges];
    for (let i = 0; i < all.length; i += 128)
      await database("transact", {
        requestId: "inventory-v1-" + i,
        ifRevision: i / 128,
        operations: all.slice(i, i + 128),
      });
  }
  const reference = vertices
    .filter((v) => v.labels.includes("Service"))
    .filter((_, n) => n % 250 === 0);
  const confirmed = await database("getMany", { ids: reference.map((v) => v.id) });
  assert.deepEqual(
    confirmed.items,
    reference.map(({ id, labels, properties }) => ({ id, labels, properties })),
    "Expected the synthetic inventory",
  );
  const stats = await database("stats", {});
  assert.equal(stats.vertices, vertices.length);
  assert.equal(stats.edges, edges.length);
  const reader = await connect("read", "incident"),
    auditor = await connect("read", "inventory-audit"),
    writer = await connect("write", "release"),
    operator = await connect("write", "parallel-release");
  const catalog = (await reader.listTools()).tools.map((t) => t.name);
  assert.ok(!catalog.includes("apply_transaction"));
  assert.ok((await reader.readResource({ uri: "edgegraph://graph/guide" })).contents.length);
  if (mode === "improved") {
    const prompt = await reader.getPrompt({ name: "investigate_impact" });
    assert.ok(prompt.messages[0].content.text.includes("relationship_presence"));
    const back = { type: "RUNS_PROD", direction: "out" };
    const deep = [...steps, back, steps[1], back, steps[1]];
    const response = await measure(reader).call("path_page", {
      id: packageId,
      steps: deep,
      limit: 96,
      budget: 4000,
    });
    assert.equal(response.result.items.length, 32);
    assert.ok(response.result.next);
  }
  console.log(
    JSON.stringify({
      mode,
      vertices: stats.vertices,
      edges: stats.edges,
      incident: await incident(reader),
      audit: await audit(auditor),
      release: await release(writer, operator),
    }),
  );
} finally {
  try {
    for (const id of grants) await database("revokeKey", { id });
    for (const c of clients) await c.close();
  } finally {
    await env.close();
  }
}
