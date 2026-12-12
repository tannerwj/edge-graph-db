import assert from "node:assert/strict";
import { Buffer } from "node:buffer";
import process from "node:process";
import { randomUUID } from "node:crypto";
import { Client } from "@modelcontextprotocol/sdk/client/index.js";
import { StreamableHTTPClientTransport } from "@modelcontextprotocol/sdk/client/streamableHttp.js";
import { local, hosted } from "../verify-runtime.mjs";
import { affected, packageId, records, releaseId, services } from "./inventory.mjs";

const mode = process.argv[2];
assert.ok(["baseline", "batch", "improved", "impact"].includes(mode));
const improved = mode !== "baseline";
const inline = mode === "impact";
const env = process.env.MCP_PERSONA_STAGING
  ? await hosted(process.env.MCP_PERSONA_STAGING)
  : await local();
const cleanup = new AsyncDisposableStack();
cleanup.defer(() => env.close());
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
  cleanup.defer(() => database("revokeKey", { id: grant.id }));
  const client = new Client({ name, version: "1" });
  cleanup.defer(() => client.close());
  await client.connect(
    new StreamableHTTPClientTransport(env.mcpUrl, {
      fetch: env.mcpFetch,
      requestInit: { headers: { ...env.mcpHeaders, Authorization: "Bearer " + grant.token } },
    }),
  );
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
    visit(value.items, value);
    after = value.next;
  } while (after !== null);
  return revision;
}
async function checkOwners(call, ids, revision) {
  const missing = new Set();
  for (let i = 0; i < ids.length; i += 64) {
    const result = (
      await call("relationship_presence", {
        ids: ids.slice(i, i + 64),
        type: "OWNED_BY",
        revision,
      })
    ).result;
    for (const item of result.items) {
      assert.notEqual(item.state, "missing");
      if (item.state === "unconnected") missing.add(item.id);
    }
  }
  return missing;
}

async function incident(client) {
  const { call, counts } = measure(client);
  const evidence = [];
  const serviceIds = new Set();
  let missing = new Set();
  if (!improved) await call("walk", { id: packageId, steps, budget: 512 }, "budget");
  const revision = await pages(
    call,
    "path_page",
    {
      id: packageId,
      steps,
      limit: inline || mode === "improved" ? 96 : 32,
      ...(inline ? { check: { type: "OWNED_BY" } } : {}),
    },
    (paths, page) => {
      for (const path of paths) {
        evidence.push(JSON.stringify([path.vertices, path.edges]));
        serviceIds.add(path.vertices[1]);
      }
      if (inline) {
        const endpoints = new Set(paths.map((path) => path.vertices[1]));
        assert.equal(new Set(page.unconnected).size, page.unconnected.length);
        for (const id of page.unconnected) {
          assert.ok(endpoints.has(id));
          missing.add(id);
        }
      }
    },
  );
  const expected = services.filter((s) => affected.has(s.id));
  const expectedPaths = expected.flatMap((s) =>
    s.deployments.map((slot) =>
      JSON.stringify([
        [s.prod, s.id],
        [s.prod + "." + packageId, s.id + "." + slot],
      ]),
    ),
  );
  assert.equal(evidence.length, expectedPaths.length);
  assert.deepEqual(new Set(evidence), new Set(expectedPaths));
  assert.deepEqual(serviceIds, new Set(expected.map((s) => s.id)));
  if (!improved) {
    const owned = new Set();
    await pages(
      call,
      "path_page",
      { id: packageId, steps: [...steps, { type: "OWNED_BY" }], revision, limit: 32 },
      (paths) => {
        for (const p of paths) owned.add(p.vertices[1]);
      },
    );
    missing = new Set([...serviceIds].filter((id) => !owned.has(id)));
  } else if (!inline) {
    missing = await checkOwners(call, [...serviceIds], revision);
  }
  assert.deepEqual(missing, new Set(expected.filter((s) => !s.owners.length).map((s) => s.id)));
  if (inline) assert.equal(counts.calls, Math.ceil(expectedPaths.length / 96));
  return {
    ...counts,
    evidence: evidence.length,
    affected: serviceIds.size,
    missingOwners: missing.size,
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
  const controller = original.items[0];
  assert.deepEqual(controller.labels, ["Controller"], "Expected the synthetic controller");
  assert.equal(controller.properties.operator, "platform");
  assert.ok(["stable", "canary"].includes(controller.properties.track));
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
  const result = { ...counts, stalePreviewIssued, preservedConcurrentEdit: true };
  if (inline) {
    // Count lost-response recovery separately from the seven-call release.
    const recovery = measure(client);
    const status = await recovery.call("transaction_status", { operations, preview });
    assert.deepEqual(status.result, { state: "committed", revision: applied.result.revision });
    assert.equal(status.profile.rowsWritten, 0);
    await other("transaction_status", { operations, preview }, "invalid_preview");
    result.recovery = recovery.counts;
  }
  return result;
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
  if (mode === "improved" || inline) {
    const prompt = await reader.getPrompt({ name: "investigate_impact" });
    assert.ok(
      prompt.messages[0].content.text.includes(inline ? "unconnected" : "relationship_presence"),
    );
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
  // Keep an investigation open while the two release operators edit the graph.
  // These checks run outside the measured workflows.
  const observer = measure(reader);
  const query = { id: packageId, steps, check: { type: "OWNED_BY" }, limit: 4 };
  const first = inline ? (await observer.call("path_page", query)).result : null;
  const findings = await incident(reader);
  const inventory = await audit(auditor);
  const deployment = await release(writer, operator);
  if (first) {
    assert.ok(first.next);
    await observer.call(
      "path_page",
      { ...query, after: first.next, revision: first.revision },
      "conflict",
    );
    const restarted = (await observer.call("path_page", query)).result;
    assert.equal(restarted.revision, first.revision + 2);
    assert.deepEqual(restarted.items, first.items);
    assert.deepEqual(restarted.unconnected, first.unconnected);
  }
  console.log(
    JSON.stringify({
      mode,
      vertices: stats.vertices,
      edges: stats.edges,
      incident: findings,
      audit: inventory,
      release: deployment,
      ...(first && { staleCursorRejected: true, crossGrantReceiptRejected: true }),
    }),
  );
} finally {
  await cleanup.disposeAsync();
}
