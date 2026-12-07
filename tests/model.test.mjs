import process from "node:process";
import test from "node:test";
import assert from "node:assert/strict";
import { base, call, testKey } from "./support.mjs";
import { client, snapshot } from "../scripts/graph.mjs";

function generator(seed) {
  let state = seed;
  return (n) => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return Math.floor((state / 4294967296) * n);
  };
}
const seed = Number(process.env.MODEL_SEED ?? 78341);
assert.ok(Number.isSafeInteger(seed) && seed >= 0 && seed <= 0xffffffff, "Invalid MODEL_SEED");
const put = (operations) => ({ requestId: crypto.randomUUID(), operations });
function sorted(map) {
  return [...map.values()].sort((a, b) => (a.id < b.id ? -1 : 1));
}
await test("a seeded application history matches an independent graph after commits, retries and failed writes", async () => {
  const graph = "model-" + crypto.randomUUID(),
    api = client(base, graph, testKey()),
    rand = generator(seed);
  const vs = new Map(),
    es = new Map();

  const v = (i) => ({ id: "v" + i, labels: ["Service"], properties: { group: rand(4) } });
  const touched = new Set();
  try {
    for (let i = 0; i < 12; i++) {
      const item = v(i);
      vs.set(item.id, item);
    }
    await api("transact", put([...vs.values()].map((x) => ({ ...x, op: "putVertex" }))));
    for (let i = 0; i < 100; i++) {
      const id = "e" + rand(18),
        from = "v" + rand(12),
        to = "v" + rand(12),
        item = { id, from, type: "USES", to, properties: { i } };
      touched.add(id);
      const update = v(rand(12)),
        drop = rand(4) === 0;
      const ops = [
        { op: "putVertex", ...update },
        drop ? { op: "deleteEdge", id } : { op: "putEdge", ...item },
      ];
      if (i % 7 === 0) {
        const body = put([...ops, { op: "putEdge", id: "bad", from, to: "missing", type: "USES" }]);
        assert.equal((await call(graph, "transact", body)).status, 409);
      } else {
        const body = put(ops);
        await api("transact", body);
        if (i % 3 === 0) assert.equal((await api("transact", body)).replayed, true);
        vs.set(update.id, update);
        if (drop) es.delete(id);
        else es.set(id, item);
      }
      if (i % 10 === 0 || i === 99) {
        const copy = await snapshot(api);
        assert.deepEqual(copy.vertices, sorted(vs));
        assert.deepEqual(copy.edges, sorted(es));
        const indexed = await api("find", { label: "Service", property: "group", value: 2 });
        assert.deepEqual(
          indexed.items,
          sorted(vs).filter((x) => x.properties.group === 2),
        );
        const incoming = await api("neighbors", { id: to, type: "USES", direction: "in" });
        assert.deepEqual(
          incoming.items.map((e) => e.id).sort((a, b) => a.localeCompare(b)),
          sorted(es)
            .filter((e) => e.to === to)
            .map((e) => e.id)
            .sort((a, b) => a.localeCompare(b)),
        );
      }
    }
  } finally {
    await api(
      "transact",
      put(
        [...touched]
          .map((id) => ({ op: "deleteEdge", id }))
          .concat([...vs.keys()].map((id) => ({ op: "deleteVertex", id }))),
      ),
    );
  }
});
