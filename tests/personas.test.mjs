import test from "node:test";
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { promisify } from "node:util";
import { base, call, testKey } from "./support.mjs";

const baseline = process.env.PERSONA_BASELINE === "1";
const prefix = "persona-" + crypto.randomUUID();
const cli = promisify(execFile);
const vertex = (id, labels, properties = {}) => ({ op: "putVertex", id, labels, properties });
const edge = (id, from, type, to, properties = {}) => ({
  op: "putEdge",
  id,
  from,
  type,
  to,
  properties,
});
function ok(reply) {
  assert.equal(reply.status, 200, JSON.stringify(reply.error));
  return reply.result;
}
async function seed(graph, ops) {
  for (let i = 0; i < ops.length; i += 100)
    ok(
      await call(graph, "transact", { requestId: "seed-" + i, operations: ops.slice(i, i + 100) }),
    );
}
function measured(graph) {
  const counts = { calls: 0, rows: 0 };
  async function read(op, args) {
    const response = await call(graph, op, args);
    const result = ok(response);
    counts.calls++;
    counts.rows += response.profile.rowsRead;
    return result;
  }
  return { read, counts };
}

await test("on-call engineer finds the owning teams of services using a package", async (t) => {
  const graph = prefix + "-incident";
  await seed(graph, [
    vertex("sdk", ["Package"]),
    vertex("pay", ["Service"]),
    vertex("cart", ["Service"]),
    vertex("finops", ["Team"], { pager: "fin-primary" }),
    vertex("notified", ["Team"], { pager: "unrelated" }),
    edge("a", "pay", "USES", "sdk"),
    edge("b", "cart", "USES", "sdk"),
    edge("c", "pay", "OWNED_BY", "finops"),
    edge("d", "cart", "OWNED_BY", "finops"),
    edge("e", "pay", "NOTIFIES", "notified"),
  ]);
  const { read, counts } = measured(graph);
  const result = await read("walk", {
    id: "sdk",
    steps: [{ type: "USES", direction: "in" }, { type: "OWNED_BY" }],
    budget: 4,
  });
  assert.deepEqual(result.endpoints, ["finops"]);
  const contacts = await read("getMany", { ids: result.endpoints, revision: result.revision });
  assert.deepEqual(
    contacts.items.map((v) => v.properties.pager),
    ["fin-primary"],
  );
  t.diagnostic(JSON.stringify(counts));
});

await test("marketplace renders offer prices with the current product cards", async (t) => {
  const graph = prefix + "-shop";
  await seed(graph, [
    vertex("shop", ["Store"]),
    vertex("tea", ["Item"], { name: "Tea" }),
    vertex("jam", ["Item"], { name: "Jam" }),
    edge("tin", "shop", "SELLS", "tea", { price: 8 }),
    edge("bag", "shop", "SELLS", "tea", { price: 3 }),
    edge("jar", "shop", "SELLS", "jam", { price: 5 }),
  ]);
  const { read, counts } = measured(graph);
  const args = { id: "shop", type: "SELLS" };
  const page = await read("neighbors", baseline ? args : { ...args, includeVertices: true });
  const cards = baseline
    ? (
        await read("getMany", {
          ids: [...new Set(page.items.map((e) => e.to))],
          revision: page.revision,
        })
      ).items
    : page.vertices;
  assert.deepEqual(
    cards.map((v) => v.id),
    ["jam", "tea"],
  );
  const byId = new Map(cards.map((v) => [v.id, v.properties.name]));
  assert.deepEqual(
    page.items.map((e) => [byId.get(e.to), e.properties.price]),
    [
      ["Jam", 5],
      ["Tea", 3],
      ["Tea", 8],
    ],
  );
  t.diagnostic(JSON.stringify(counts));
  ok(
    await call(graph, "transact", {
      requestId: "rename",
      operations: [vertex("tea", ["Item"], { name: "Green tea" })],
    }),
  );
  assert.equal(
    (await call(graph, "getMany", { ids: ["tea"], revision: page.revision })).status,
    409,
  );
  if (!baseline) {
    assert.equal(cards[1].properties.name, "Tea");
    const reverse = ok(
      await call(graph, "neighbors", {
        id: "tea",
        direction: "in",
        type: "SELLS",
        limit: 1,
        includeVertices: true,
      }),
    );
    assert.deepEqual(
      reverse.vertices.map((v) => v.id),
      ["shop"],
    );
    assert.ok(reverse.next);
    const last = ok(
      await call(graph, "neighbors", {
        id: "tea",
        direction: "in",
        type: "SELLS",
        limit: 1,
        includeVertices: true,
        after: reverse.next,
        revision: reverse.revision,
      }),
    );
    assert.deepEqual(
      last.items.map((e) => e.id),
      ["tin"],
    );
    assert.equal(last.next, null);
    assert.deepEqual(
      ok(await call(graph, "neighbors", { id: "absent", type: "SELLS", includeVertices: true }))
        .vertices,
      [],
    );
    assert.equal(
      (await call(graph, "neighbors", { ...args, includeVertices: "true" })).status,
      400,
    );
    assert.equal(Object.hasOwn(ok(await call(graph, "neighbors", args)), "vertices"), false);
  }
});

await test("directory operator pages only active contacts in a mixed customer graph", async (t) => {
  const graph = prefix + "-directory";
  const ops = [];
  for (let i = 0; i < 210; i++) {
    const n = String(i).padStart(3, "0");
    ops.push(
      vertex("a" + n, ["Company"], { active: true }),
      vertex("b" + n, ["Contact"], { active: false }),
    );
  }
  ops.push(
    vertex("c1", ["Contact", "Buyer"], { active: true }),
    vertex("c2", ["Contact"], { active: true }),
    vertex("c3", ["Contact"], { active: "true" }),
  );
  await seed(graph, ops);
  const { read, counts } = measured(graph);
  let page;
  const ids = [];
  do {
    page = await read("find", {
      property: "active",
      value: true,
      limit: 100,
      ...(baseline ? {} : { label: "Contact" }),
      after: page?.next,
      revision: page?.revision,
    });
    ids.push(
      ...page.items.filter((v) => !baseline || v.labels.includes("Contact")).map((v) => v.id),
    );
  } while (page.next);
  assert.deepEqual(ids, ["c1", "c2"]);
  t.diagnostic(JSON.stringify(counts));
  if (!baseline) {
    const args = { property: "active", value: true, label: "Contact", limit: 1 };
    const first = ok(await call(graph, "find", args));
    assert.deepEqual(
      first.items.map((v) => v.id),
      ["c1"],
    );
    assert.equal(first.next, "c1");
    const second = ok(
      await call(graph, "find", { ...args, after: first.next, revision: first.revision }),
    );
    assert.deepEqual(
      second.items.map((v) => v.id),
      ["c2"],
    );
    assert.equal(second.next, null);
    ok(
      await call(graph, "transact", {
        requestId: "relabel",
        operations: [vertex("c1", ["Company"], { active: true })],
      }),
    );
    assert.equal(
      (await call(graph, "find", { ...args, after: first.next, revision: first.revision })).status,
      409,
    );
    assert.deepEqual(
      ok(await call(graph, "find", args)).items.map((v) => v.id),
      ["c2"],
    );
    assert.deepEqual(ok(await call(graph, "find", { ...args, label: "Missing" })).items, []);
  }
});

await test("recovery operator restores relationships into a clean graph using the CLI", async () => {
  const graph = prefix + "-recovery";
  await seed(graph, [
    vertex("svc", ["Service"], { enabled: true }),
    vertex("pkg", ["Package"]),
    edge("dep", "svc", "USES", "pkg", { required: true }),
  ]);
  const work = await mkdtemp(path.join(tmpdir(), "edge-recovery-"));
  const env = { ...process.env, GRAPH_URL: base, GRAPH_KEY: testKey() };
  const run = (...args) => cli(process.execPath, ["scripts/graph.mjs", ...args], { env });
  try {
    const file = path.join(work, "backup.json");
    await run("export", graph, file);
    const snapshot = JSON.parse(await readFile(file, "utf8"));
    const destination = graph + "-restored";
    const fixed = path.join(work, "fixed.json");
    await assert.rejects(run("export", graph, fixed, "--fixed", "--page-size", "0"), /page size/);
    await run("export", graph, fixed, "--fixed", "--page-size", "1");
    assert.deepEqual(JSON.parse(await readFile(fixed, "utf8")), snapshot);
    await run("restore", destination, fixed);
    const restored = path.join(work, "restored.json");
    await run("export", destination, restored);
    assert.deepEqual(JSON.parse(await readFile(restored, "utf8")), snapshot);
    const reverse = ok(
      await call(destination, "neighbors", { id: "pkg", type: "USES", direction: "in" }),
    );
    assert.deepEqual(
      reverse.items.map((e) => [e.from, e.properties.required]),
      [["svc", true]],
    );
  } finally {
    await rm(work, { recursive: true, force: true });
  }
});

await test("responder streams revision-pinned evidence using a saved read grant", async (t) => {
  const graph = prefix + "-evidence";
  await seed(graph, [
    vertex("root"),
    vertex("dead"),
    vertex("live"),
    vertex("service"),
    edge("first", "root", "USES", "dead"),
    edge("second", "root", "USES", "live"),
    edge("third", "live", "RUNS", "service"),
  ]);
  const grant = (await call(graph, "issueKey", { role: "read", name: "responder" })).result;
  t.after(() => call(graph, "revokeKey", { id: grant.id }));
  const work = await mkdtemp(".local/responder-");
  t.after(() => rm(work, { recursive: true, force: true }));
  const keyFile = path.join(work, "grant.json");
  await writeFile(keyFile, JSON.stringify(grant), { mode: 0o600 });
  const env = { ...process.env, GRAPH_URL: base, GRAPH_KEY_FILE: keyFile };
  delete env.GRAPH_KEY;
  const run = (...args) => cli(process.execPath, ["scripts/graph.mjs", ...args], { env });
  const args = {
    id: "root",
    steps: [{ type: "USES" }, { type: "RUNS" }],
    check: { type: "OWNED_BY" },
    budget: 1,
  };
  const request = (query) => run("paths", graph, JSON.stringify(query));
  const output = await request(args);
  const pages = output.stdout
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  assert.ok(pages.length > 1);
  assert.equal(pages[0].items.length, 0);
  assert.equal(pages.at(-1).next, null);
  assert.ok(pages.every((p) => p.revision === 1));
  assert.deepEqual(
    pages.flatMap((p) => p.unconnected),
    ["service"],
  );
  assert.deepEqual(
    pages.flatMap((p) => p.items),
    [{ vertices: ["live", "service"], edges: ["second", "third"] }],
  );
  await assert.rejects(run("query", graph, "keys"), /denied/);
  await call(graph, "transact", { requestId: "new", operations: [vertex("after")] });
  await assert.rejects(request({ ...args, after: pages[0].next, revision: 1 }), /conflict/);
});
