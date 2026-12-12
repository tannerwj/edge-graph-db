import test from "node:test";
import assert from "node:assert/strict";
import { call } from "./support.mjs";
const graph = "walk-test-" + crypto.randomUUID();
const put = (id) => ({ op: "putVertex", id });
const link = (id, from, to) => ({ op: "putEdge", id, from, to, type: "USES" });
const ok = (r) => {
  assert.equal(r.status, 200, JSON.stringify(r.error));
  return r.result;
};
const edge = (key, from, to, type) => ({ ...link(key, from, to), type });
await test("typed steps use one budget and deduplicate at each depth", async () => {
  const name = graph + "-walk";
  ok(
    await call(name, "transact", {
      requestId: "fixture",
      operations: [
        ...["pkg", "api", "worker", "team"].map((key) => put(key)),
        edge("a", "api", "pkg", "DEPENDS_ON"),
        edge("b", "api", "pkg", "DEPENDS_ON"),
        edge("c", "worker", "pkg", "DEPENDS_ON"),
        edge("d", "api", "team", "OWNED_BY"),
        edge("e", "worker", "team", "OWNED_BY"),
        edge("f", "team", "pkg", "MAINTAINS"),
        edge("g", "pkg", "pkg", "ALIAS"),
      ],
    }),
  );
  const steps = [{ type: "DEPENDS_ON", direction: "in" }, { type: "OWNED_BY" }];
  const args = { id: "pkg", steps, budget: 5 };
  const expected = [
    { hop: 1, type: "DEPENDS_ON", direction: "in", edgesExamined: 3, verticesReached: 2 },
    { hop: 2, type: "OWNED_BY", direction: "out", edgesExamined: 2, verticesReached: 1 },
  ];
  const grant = ok(await call(name, "issueKey", { role: "read", name: "walk-reader" }));
  assert.deepEqual(ok(await call(name, "walk", args, grant.token)), {
    revision: 1,
    hops: expected,
    budget: 5,
    expanded: 5,
    endpoints: ["team"],
  });
  const failed = await call(name, "walk", { ...args, budget: 4 });
  assert.equal(failed.status, 422);
  assert.deepEqual(failed.error.details, { revision: 1, budget: 4, expanded: 5, hops: expected });
  assert.equal(failed.result, undefined);
  const cycle = ok(
    await call(name, "walk", {
      id: "pkg",
      steps: [...steps, { type: "MAINTAINS" }, { type: "ALIAS" }],
    }),
  );
  assert.deepEqual(cycle.endpoints, ["pkg"]);
  assert.equal(cycle.expanded, 7);
  const empty = ok(await call(name, "walk", { id: "pkg", steps: [{ type: "OTHER" }, ...steps] }));
  assert.deepEqual(empty.endpoints, []);
  assert.equal(empty.hops.length, 1);
  assert.equal(empty.hops[0].edgesExamined, 0);
  for (const invalid of [
    [],
    Array(7).fill(steps[0]),
    [{}],
    [null],
    [{ type: "x", direction: "both" }],
  ]) {
    assert.equal((await call(name, "walk", { id: "pkg", steps: invalid })).status, 400);
  }
  assert.equal((await call(name, "walk", { ...args, type: "OTHER" })).status, 400);
  assert.equal((await call(name, "walk", { ...args, id: "missing" })).status, 404);
  assert.equal((await call(graph, "walk", args, grant.token)).status, 403);
  ok(await call(name, "revokeKey", { id: grant.id }));
  assert.equal((await call(name, "walk", args, grant.token)).status, 403);
});

await test("targeted BFS stops on discovery and reports the budget boundary", async () => {
  const name = graph + "-hub";
  const peers = Array.from({ length: 32 }, (_, i) => "v" + String(i).padStart(2, "0"));
  ok(
    await call(name, "transact", {
      requestId: "hub",
      operations: [
        put("hub"),
        ...peers.map((key) => put(key)),
        ...peers.map((key) => link(key, "hub", key)),
      ],
    }),
  );
  const args = { id: "hub", type: "USES", depth: 1, budget: 32 };
  const full = await call(name, "traverse", args);
  assert.deepEqual(
    ok(full).vertices.map((v) => v.id),
    ["hub", ...peers],
  );
  assert.deepEqual(full.result.hops, [
    { hop: 1, type: "USES", direction: "out", edgesExamined: 32, verticesReached: 32 },
  ]);
  const early = await call(name, "traverse", { ...args, target: peers[0] });
  assert.deepEqual(ok(early).path, ["hub", peers[0]]);
  assert.equal(early.result.expanded, 1);
  assert.equal(early.result.hops[0].verticesReached, 1);
  assert.ok(early.profile.rowsRead < full.profile.rowsRead);
  const self = ok(await call(name, "traverse", { ...args, target: "hub" }));
  assert.deepEqual(self.path, ["hub"]);
  assert.deepEqual(self.hops, []);
  assert.deepEqual(ok(await call(name, "traverse", { ...args, target: peers[31] })).path, [
    "hub",
    peers[31],
  ]);
  assert.equal(ok(await call(name, "traverse", { ...args, target: "missing" })).path, null);
  const failure = await call(name, "traverse", { ...args, target: peers[1], budget: 1 });
  assert.equal(failure.status, 422);
  assert.deepEqual(failure.error.details.hops, [
    { hop: 1, type: "USES", direction: "out", edgesExamined: 2, verticesReached: 1 },
  ]);
});

await test("batched incoming walks retain discovery order across descending frontier IDs", async () => {
  const name = graph + "-order";
  const pairs = [
    ["start", "a"],
    ["start", "b"],
    ["a", "y"],
    ["a", "z"],
    ["b", "c"],
    ["b", "d"],
    ["j", "y"],
    ["h", "z"],
    ["a", "c"],
    ["f", "d"],
  ];
  ok(
    await call(name, "transact", {
      requestId: "fixture",
      operations: [
        ...[...new Set(pairs.flat())].map(put),
        ...pairs.map(([from, to], i) => edge("e" + i, from, to, i < 6 ? "NEXT" : "LAST")),
      ],
    }),
  );
  const args = {
    id: "start",
    steps: [{ type: "NEXT" }, { type: "NEXT" }, { type: "LAST", direction: "in" }],
  };
  const complete = ok(await call(name, "walk", { ...args, budget: 10 }));
  assert.deepEqual(complete.endpoints, ["j", "h", "a", "f"]);
  const failed = await call(name, "walk", { ...args, budget: 8 });
  assert.equal(failed.status, 422);
  assert.deepEqual(failed.error.details.hops[2], {
    hop: 3,
    direction: "in",
    type: "LAST",
    edgesExamined: 3,
    verticesReached: 2,
  });
});

await test("path pages resume through empty branches, cycles and parallel edges at one revision", async () => {
  const name = graph + "-paths";
  const rules = [{ type: "IN", direction: "in" }, { type: "OUT" }, { type: "SELF" }];
  const args = { id: "root", steps: rules };
  ok(
    await call(name, "transact", {
      requestId: "seed",
      operations: [
        ...["root", "a", "b", "c", "d"].map(put),
        edge("dead", "a", "root", "IN"),
        edge("p1", "b", "root", "IN"),
        edge("p2", "b", "root", "IN"),
        edge("q1", "b", "c", "OUT"),
        edge("q2", "b", "d", "OUT"),
        edge("s1", "c", "c", "SELF"),
        edge("s2", "c", "c", "SELF"),
      ],
    }),
  );
  const reader = ok(await call(name, "issueKey", { name: "reader", role: "read" }));
  const page = (options) => call(name, "pathPage", { ...args, ...options }, reader.token);
  const expected = ["p1", "p2"].flatMap((p) =>
    ["s1", "s2"].map((s) => ({ vertices: ["b", "c", "c"], edges: [p, "q1", s] })),
  );
  assert.deepEqual(ok(await page({})).items, expected);
  let after,
    empty = 0,
    pages = 0;
  const collected = [];
  do {
    const part = { budget: 1, limit: 1, after, revision: 1 };
    const r = ok(await page(part));
    assert.equal(r.work, 1);
    assert.deepEqual(ok(await page(part)), r);
    assert.equal(r.revision, 1);
    collected.push(...r.items);
    if (!r.items.length && r.next) empty++;
    assert.ok(++pages < 40);
    after = r.next;
  } while (after);
  assert.deepEqual(collected, expected);
  assert.ok(empty > 0);
  const reversed = ok(await page({ steps: rules.slice(0, 2) }));
  assert.deepEqual(
    reversed.items,
    ["p1", "p2"].flatMap((p) =>
      ["c", "d"].map((v, i) => ({
        vertices: ["b", v],
        edges: [p, "q" + (i + 1)],
      })),
    ),
  );
  const first = ok(await page({ limit: 1 }));
  assert.deepEqual(
    ok(await page({ after: first.next, revision: 1, limit: 3 })).items,
    expected.slice(1),
  );
  assert.equal((await page({ after: first.next })).status, 400);
  assert.equal(
    (await page({ after: first.next, revision: 1, steps: [{ type: "OTHER" }] })).status,
    400,
  );
  const invalid = structuredClone(first.next);
  invalid.positions[0].vertex = "c";
  assert.equal((await page({ after: invalid, revision: 1 })).status, 400);
  assert.equal((await page({ id: "unknown" })).status, 404);
  assert.equal((await page({ limit: 1025 })).status, 400);
  assert.equal((await page({ budget: 0 })).status, 400);
  assert.equal((await call(name + "-other", "pathPage", args, reader.token)).status, 403);
  ok(await call(name, "transact", { requestId: "change", operations: [put("new")] }));
  assert.equal((await page({ after: first.next, revision: 1 })).status, 409);
  ok(await call(name, "revokeKey", { id: reader.id }));
  assert.equal((await page({})).status, 403);
});

await test("path pages preserve a sparse prefix and resume past a branching parent", async () => {
  const name = graph + "-mixed";
  const parents = ["a", "b", "c", "d"];
  const links = [
    ["b", "one"],
    ["c", "first"],
    ["c", "second"],
    ["d", "last"],
  ];
  ok(
    await call(name, "transact", {
      requestId: "mixed",
      operations: [
        ...["root", "end", ...parents].map(put),
        ...parents.map((key) => link(key, "root", key)),
        ...links.map(([from, key]) => edge(key, from, "end", "FINISH")),
      ],
    }),
  );
  const args = { id: "root", steps: [{ type: "USES" }, { type: "FINISH" }] };
  const expected = links.map(([parent, key]) => ({
    vertices: [parent, "end"],
    edges: [parent, key],
  }));
  const response = await call(name, "pathPage", args);
  const all = ok(response);
  assert.deepEqual(all.items, expected);
  // Start, parent scan, and a single continuation for the two-edge branch.
  assert.ok(response.profile.sqlCalls <= 3, JSON.stringify(response.profile));
  assert.equal(all.work, 13);
  assert.equal(all.next, null);
  const first = ok(await call(name, "pathPage", { ...args, budget: 8 }));
  assert.deepEqual(first.items, expected.slice(0, 3));
  const rest = ok(
    await call(name, "pathPage", {
      ...args,
      after: first.next,
      revision: first.revision,
    }),
  );
  assert.deepEqual(rest.items, expected.slice(3));
  assert.equal(first.work + rest.work, all.work);
  assert.equal(rest.next, null);
});

await test("path pages check each distinct endpoint at the evidence revision", async () => {
  const name = graph + "-coverage";
  const check = { type: "OWNS", direction: "in" };
  const args = { id: "root", steps: [{ type: "USES" }], check };
  ok(
    await call(name, "transact", {
      requestId: "seed",
      operations: [
        ...["root", "a", "b", "c", "team"].map(put),
        link("1", "root", "a"),
        link("2", "root", "a"),
        link("3", "root", "b"),
        link("4", "root", "c"),
        edge("a-out", "a", "team", "OWNS"),
        edge("b-in", "team", "b", "OWNS"),
        edge("b-in-2", "team", "b", "OWNS"),
      ],
    }),
  );
  const reader = ok(await call(name, "issueKey", { role: "read", name: "audit" }));
  const page = (options) => call(name, "pathPage", { ...args, ...options }, reader.token);
  const first = ok(await page({ limit: 3 }));
  assert.deepEqual(first.unconnected, ["a"]);
  assert.deepEqual(
    first.items.map((item) => item.edges[0]),
    ["1", "2", "3"],
  );
  const more = { after: first.next, revision: first.revision };
  assert.deepEqual(ok(await page(more)).unconnected, ["c"]);
  assert.equal((await page({ ...more, check: { type: "OWNS" } })).status, 400);
  assert.equal((await page({ ...more, check: undefined })).status, 400);
  assert.equal((await page({ check: { type: "OWNS", direction: "both" } })).status, 400);
  assert.equal((await page({ check: {} })).status, 400);
  const plain = ok(await page({ check: undefined }));
  assert.equal("unconnected" in plain, false);
  const outbound = ok(await page({ check: { type: "OWNS" } }));
  assert.deepEqual(outbound.unconnected, ["b", "c"]);
  assert.deepEqual(outbound.items, plain.items);
  assert.equal(outbound.work, plain.work);
  const empty = ok(await page({ steps: [...args.steps, { type: "MISSING" }], budget: 1 }));
  assert.deepEqual(empty.unconnected, []);
  assert.ok(empty.next);
  ok(
    await call(name, "transact", {
      requestId: "assignment",
      operations: [edge("c-in", "team", "c", "OWNS")],
    }),
  );
  assert.equal((await page(more)).status, 409);
  assert.deepEqual(ok(await page({})).unconnected, ["a"]);
});

await test("endpoint checks span several SQL batches without changing page order", async () => {
  const name = graph + "-coverage-batches";
  const ids = Array.from({ length: 201 }, (_, i) => "v" + String(i).padStart(3, "0"));
  const operations = [
    put("root"),
    ...ids.map(put),
    ...ids.map((key) => link(key, "root", key)),
    ...ids.filter((_, i) => i % 2).map((key) => edge("owns-" + key, key, "root", "OWNED_BY")),
  ];
  for (let i = 0; i < operations.length; i += 128)
    ok(
      await call(name, "transact", {
        requestId: "seed-" + i,
        operations: operations.slice(i, i + 128),
      }),
    );
  const result = ok(
    await call(name, "pathPage", {
      id: "root",
      steps: [{ type: "USES" }],
      limit: 1024,
      check: { type: "OWNED_BY" },
    }),
  );
  assert.deepEqual(
    result.unconnected,
    ids.filter((_, i) => i % 2 === 0),
  );
  assert.equal(result.items.length, ids.length);
  assert.equal(result.next, null);
});

await test("shortest paths batch ordered parents and still stop at first discovery", async () => {
  const name = graph + "-wide";
  const peers = Array.from({ length: 65 }, (_, i) => "v" + String(i).padStart(2, "0"));
  const operations = [
    ...["root", "end", ...peers].map(put),
    ...peers.map((key) => link("root-" + key, "root", key)),
    ...peers.map((key) => link("leaf-" + key, key, key)),
    link("find", peers[63], "end"),
    link("also", peers[64], "end"),
  ];
  for (let i = 0; i < operations.length; i += 100)
    ok(
      await call(name, "transact", {
        requestId: "seed-" + i,
        operations: operations.slice(i, i + 100),
      }),
    );
  const args = { id: "root", target: "end", depth: 2, type: "USES", budget: 129 };
  const result = await call(name, "traverse", args);
  assert.deepEqual(ok(result).path, ["root", "v63", "end"]);
  assert.equal(result.result.expanded, 129);
  const failed = await call(name, "traverse", { ...args, budget: 128 });
  assert.equal(failed.status, 422);
  assert.equal(failed.error.details.expanded, 129);
  // One start check, one initial expansion and sixteen four-parent batches.
  assert.ok(result.profile.sqlCalls <= 18, JSON.stringify(result.profile));
  assert.ok(result.profile.rowsRead <= 195, JSON.stringify(result.profile));
});
