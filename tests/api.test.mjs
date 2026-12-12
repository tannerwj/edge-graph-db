import test from "node:test";
import assert from "node:assert/strict";
import { base, call, request } from "./support.mjs";
const graph = "verification-" + crypto.randomUUID();
const put = (id, properties = {}) => ({ op: "putVertex", id, labels: ["Service"], properties });
const link = (id, from, to) => ({ op: "putEdge", id, from, to, type: "USES" });
const tx = (operations, extra = {}) =>
  call(graph, "transact", { requestId: crypto.randomUUID(), operations, ...extra });
const read = (op, args) => call(graph, op, args);
const ok = (r) => {
  assert.equal(r.status, 200, JSON.stringify(r.error));
  return r.result;
};

await test("public API, immutable example and response headers", async () => {
  const health = await request(base + "/health");
  assert.equal((await health.json()).ready, true);
  assert.equal(health.headers.get("x-content-type-options"), "nosniff");
  const sample = await request(base + "/example").then((r) => r.json());
  assert.deepEqual(sample.stats, { revision: 1, vertices: 8, edges: 9 });
  const write = await request(base + "/example/transact", { method: "POST", body: "{}" });
  assert.equal(write.status, 403);
  assert.equal(
    (await request(base + "/v1/graphs/private/stats", { method: "POST", body: "{}" })).status,
    401,
  );
  assert.equal((await call(graph, "stats", {}, "incorrect")).status, 403);
});

await test("graph operations through the deployed interface", async (t) => {
  const seed = {
    requestId: "seed",
    ifRevision: 0,
    operations: [
      put("a", { name: "Gateway", enabled: true }),
      put("b", { name: "Catalog", enabled: "true" }),
      put("c"),
      put("d"),
      link("ab1", "a", "b"),
      link("ab2", "a", "b"),
      link("bc", "b", "c"),
      link("ca", "c", "a"),
      link("aa", "a", "a"),
    ],
  };
  await t.test("atomic creation, exact counters and idempotent retry", async () => {
    assert.deepEqual(ok(await read("transact", seed)), { revision: 1, replayed: false });
    assert.deepEqual(ok(await read("transact", { ...seed, operations: [...seed.operations] })), {
      revision: 1,
      replayed: true,
    });
    assert.equal((await read("transact", { ...seed, operations: [put("other")] })).status, 409);
    const stats = ok(await read("stats"));
    assert.equal(stats.vertices, 4);
    assert.equal(stats.edges, 5);
  });
  await t.test("property values retain type and label lookups are indexed", async () => {
    for (const [value, expected] of [
      [true, "a"],
      ["true", "b"],
    ])
      assert.deepEqual(
        ok(await read("find", { property: "enabled", value })).items.map((v) => v.id),
        [expected],
      );
    assert.equal(ok(await read("vertices", { label: "Service", limit: 2 })).next, "b");
    assert.deepEqual(ok(await read("vertices", { label: "Other" })).items, []);
  });
  await t.test("incoming, outgoing, parallel edges, self-loop and keyset continuity", async () => {
    const p = ok(await read("neighbors", { id: "a", type: "USES", limit: 2 }));
    assert.deepEqual(
      p.items.map((e) => e.id),
      ["aa", "ab1"],
    );
    const next = ok(
      await read("neighbors", {
        id: "a",
        type: "USES",
        limit: 2,
        after: p.next,
        revision: p.revision,
      }),
    );
    assert.deepEqual(
      next.items.map((e) => e.id),
      ["ab2"],
    );
    const incoming = ok(await read("neighbors", { id: "a", type: "USES", direction: "in" }));
    assert.deepEqual(
      incoming.items.map((e) => e.id),
      ["aa", "ca"],
    );
  });
  await t.test(
    "ordered bulk reads include duplicates, missing entries and revision checks",
    async () => {
      const ids = ["b", "absent", "a", "b"];
      const response = await read("getMany", { ids, revision: 1 });
      const b = { id: "b", labels: ["Service"], properties: { name: "Catalog", enabled: "true" } };
      const a = { id: "a", labels: ["Service"], properties: { name: "Gateway", enabled: true } };
      assert.deepEqual(ok(response), { revision: 1, items: [b, null, a, b] });
      assert.deepEqual(ok(await read("getMany", { kind: "edge", ids: ["ab1", "b"] })).items, [
        { id: "ab1", from: "a", to: "b", type: "USES", properties: {} },
        null,
      ]);
      assert.equal((await read("getMany", { ids, revision: 0 })).status, 409);
      for (const args of [
        { ids: [] },
        { ids: Array(101).fill("a") },
        { ids: ["bad id"] },
        { ids, kind: "both" },
      ])
        assert.equal((await read("getMany", args)).status, 400);
      const maximum = Array.from({ length: 100 }, (_, i) => "unknown" + i);
      assert.deepEqual(ok(await read("getMany", { ids: maximum })).items, Array(100).fill(null));
    },
  );
  await t.test("pair lookup pages parallel edges in either direction", async () => {
    for (const [anchor, peer, direction] of [
      ["a", "b", "out"],
      ["b", "a", "in"],
    ]) {
      const args = { id: anchor, peer, direction, type: "USES", limit: 1 };
      const page = ok(await read("neighbors", args));
      assert.deepEqual(
        page.items.map((edge) => edge.id),
        ["ab1"],
      );
      assert.deepEqual(page.next, { vertex: peer, edge: "ab1" });
      const last = ok(
        await read("neighbors", { ...args, after: page.next, revision: page.revision }),
      );
      assert.deepEqual(
        last.items.map((edge) => edge.id),
        ["ab2"],
      );
      assert.equal(last.next, null);
      assert.equal(
        (await read("neighbors", { ...args, peer: "c", after: page.next, revision: 1 })).status,
        400,
      );
    }
    for (const [peer, type, expected] of [
      ["a", "USES", ["aa"]],
      ["missing", "USES", []],
      ["b", "OTHER", []],
    ]) {
      const page = ok(await read("neighbors", { id: "a", peer, type }));
      assert.deepEqual(
        page.items.map((e) => e.id),
        expected,
      );
    }
  });
  await t.test("bounded BFS with cycles and shortest path", async () => {
    const a = { id: "a", type: "USES", depth: 4 };
    assert.deepEqual(ok(await read("traverse", a)).vertices, [
      { id: "a", depth: 0 },
      { id: "b", depth: 1 },
      { id: "c", depth: 2 },
    ]);
    assert.deepEqual(ok(await read("traverse", { ...a, target: "c" })).path, ["a", "b", "c"]);
    assert.equal(ok(await read("traverse", { ...a, target: "d" })).path, null);
    assert.equal((await read("traverse", { ...a, budget: 1 })).error.code, "budget");
  });
  await t.test("one-hop MATCH in either direction preserves multiplicity", async () => {
    for (const [q, ids] of [
      ["(a)-[r:USES]->(b)", ["a", "b", "b"]],
      ["(a)<-[r:USES]-(b)", ["a", "c"]],
    ]) {
      assert.deepEqual(
        ok(
          await read("match", {
            query: "MATCH " + q + " WHERE a.id = $key RETURN b LIMIT 10",
            params: { key: "a" },
          }),
        ).items.map((v) => v.id),
        ids,
      );
    }
    for (const [projection, ids] of [
      ["a", ["a", "a"]],
      ["b", ["a", "b"]],
      ["r", ["aa", "ab1"]],
    ]) {
      const result = ok(
        await read("match", {
          query: "MATCH (a)-[r:USES]->(b) WHERE a.id = $k RETURN " + projection + " LIMIT 2",
          params: { k: "a" },
        }),
      );
      assert.deepEqual(
        result.items.map((item) => item.id),
        ids,
      );
      assert.equal(result.more, true);
    }
    assert.equal((await read("match", { query: "MATCH (a) RETURN a", params: {} })).status, 400);
  });
  await t.test(
    "rollback of mixed batches including secondary index and change records",
    async () => {
      assert.equal(
        (await tx([put("orphan", { name: "rollback" }), link("bad", "orphan", "missing")])).status,
        409,
      );
      assert.equal((await read("get", { id: "orphan" })).status, 404);
      assert.deepEqual(ok(await read("find", { property: "name", value: "rollback" })).items, []);
      assert.equal(ok(await read("changes", { since: 0 })).items.length, 1);
      assert.equal((await tx([{ op: "deleteVertex", id: "a" }])).status, 409);
    },
  );
  await t.test(
    "revision checks serialize concurrent writers and invalidate older pages",
    async () => {
      const results = await Promise.all(
        ["left", "right"].map((key) => tx([put(key)], { ifRevision: 1 })),
      );
      assert.deepEqual(
        results.map((r) => r.status).sort((a, b) => a - b),
        [200, 409],
      );
      assert.equal((await read("vertices", { after: "a", revision: 1 })).status, 409);
      assert.equal((await read("edges", { after: "aa" })).status, 400);
    },
  );
  await t.test("keys isolate graphs, roles and revocations", async () => {
    const { id, token } = ok(await read("issueKey", { name: "reader", role: "read" }));
    assert.equal(ok(await call(graph, "stats", {}, token)).revision, 2);
    for (const op of [
      "preview",
      "transact",
      "beginBackup",
      "backupStatus",
      "backupPage",
      "endBackup",
      "keys",
      "revokeKey",
    ]) {
      assert.equal((await call(graph, op, seed, token)).status, 403, op);
    }
    assert.equal((await call(graph, "unknown", {}, token)).status, 404);
    assert.equal(
      (await call(graph, "issueKey", { name: "more", role: "write" }, token)).status,
      403,
    );
    assert.equal((await call(graph + "-other", "stats", {}, token)).status, 403);
    assert.ok(ok(await read("keys")).items.some((k) => k.id === id && !("token" in k)));
    ok(await read("revokeKey", { id }));
    assert.equal((await call(graph, "stats", {}, token)).status, 403);
    const writer = ok(await read("issueKey", { name: "writer", role: "write" }));
    ok(
      await call(
        graph,
        "transact",
        { requestId: "seed", operations: [put("writer-node")] },
        writer.token,
      ),
    );
    for (const op of ["keys", "issueKey", "revokeKey"]) {
      assert.equal((await call(graph, op, {}, writer.token)).status, 403, op);
    }
    ok(await read("revokeKey", { id: writer.id }));
  });
  await t.test(
    "upserts replace old indexes and edges can be removed before their endpoints",
    async () => {
      ok(
        await tx([
          put("a", { name: "API" }),
          { op: "deleteEdge", id: "ab1" },
          { op: "deleteVertex", id: "d" },
        ]),
      );
      assert.deepEqual(ok(await read("find", { property: "name", value: "Gateway" })).items, []);
      assert.equal(ok(await read("get", { id: "a" })).item.properties.name, "API");
      assert.equal((await read("get", { id: "d" })).status, 404);
      assert.equal(ok(await read("get", { id: "ab2", kind: "edge" })).item.to, "b");
      assert.equal(ok(await read("changes", { since: 3 })).items[0].events.length, 3);
    },
  );
});

await test("portable backup, restore, interrupted retry and independent verification", async () => {
  const { client, restore, snapshot } = await import("../scripts/graph.mjs");
  const { testKey } = await import("./support.mjs");
  const origin = client(base, graph, testKey()),
    target = client(base, graph + "-copy", testKey());
  await origin("transact", {
    requestId: "fill-a",
    operations: Array.from({ length: 100 }, (_, i) => put("bulk-" + i)),
  });
  await origin("transact", {
    requestId: "fill-b",
    operations: Array.from({ length: 40 }, (_, i) => put("tail-" + i)),
  });
  const data = await snapshot(origin);
  assert.ok(data.vertices.length > 128);
  let commits = 0;
  const interrupted = async (op, args) => {
    const result = await target(op, args);
    if (op === "transact" && ++commits === 1) throw Error("simulated lost reply");
    return result;
  };
  await assert.rejects(restore(interrupted, data), /lost reply/);
  assert.equal((await restore(target, data)).sha256, data.sha256);
  assert.deepEqual((await snapshot(target)).edges, data.edges);
  await assert.rejects(restore(origin, data), /conflict/);
  await assert.rejects(restore(target, { ...data, sha256: "invalid" }), /checksum/);
});

await test("invalid payloads are rejected without a commit", async () => {
  const revision = ok(await read("stats")).revision;
  assert.equal((await read("transact", { requestId: "empty", operations: [] })).status, 400);
  const nested = Array.from({ length: 40 }).reduce((value) => [value], "leaf");
  assert.equal((await tx([put("nested", { nested })])).status, 400);
  assert.equal((await tx([put("oversized", { value: "x".repeat(300000) })])).status, 413);
  assert.equal(ok(await read("stats")).revision, revision);
});

await test("endpoint checks respect deletes, recreation and rollback in an ordered transaction", async () => {
  const name = "endpoint-test-" + crypto.randomUUID();
  const write = (requestId, operations) => call(name, "transact", { requestId, operations });
  ok(await write("seed", [put("a"), put("b")]));
  const sequence = [
    link("ab", "a", "b"),
    { op: "deleteEdge", id: "ab" },
    { op: "deleteVertex", id: "b" },
  ];
  const failed = await write("edit", [...sequence, link("bb", "b", "b")]);
  assert.equal(failed.status, 409);
  assert.equal(failed.error.message, "Both edge endpoints must exist.");
  assert.equal(ok(await call(name, "get", { id: "b" })).revision, 1);
  ok(await write("edit", [...sequence, put("b"), link("bb", "b", "b")]));
  assert.equal(ok(await call(name, "stats")).edges, 1);
  const dangling = [link("ab", "a", "b"), link("bad", "a", "absent")];
  assert.equal((await write("new", dangling)).status, 409);
  assert.equal((await call(name, "get", { kind: "edge", id: "ab" })).status, 404);
  assert.equal(ok(await call(name, "stats")).revision, 2);
});

await test("a maximum edge-only batch checks all 256 endpoints and replays once", async () => {
  const name = "endpoint-test-" + crypto.randomUUID();
  const ids = Array.from({ length: 256 }, (_, i) => "v" + i);
  for (const start of [0, 128]) {
    ok(
      await call(name, "transact", {
        requestId: "vertices-" + start,
        operations: ids.slice(start, start + 128).map((id) => put(id)),
      }),
    );
  }
  const operations = ids.slice(0, 128).map((from, i) => link("e" + i, from, ids[i + 128]));
  const args = { requestId: "edges", operations };
  const invalid = [...operations.slice(0, -1), { ...operations.at(-1), to: "missing" }];
  assert.equal((await call(name, "transact", { ...args, operations: invalid })).status, 409);
  assert.equal(ok(await call(name, "stats")).edges, 0);
  assert.deepEqual(ok(await call(name, "transact", args)), { revision: 3, replayed: false });
  assert.deepEqual(ok(await call(name, "transact", args)), { revision: 3, replayed: true });
  assert.equal(ok(await call(name, "stats")).edges, 128);
});
