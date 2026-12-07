import assert from "node:assert/strict";

const vertex = (id, labels = [], properties = {}) => ({ op: "putVertex", id, labels, properties });
const edge = (id, from, to) => ({ op: "putEdge", id, from, to, type: "USES" });
const properties = Object.fromEntries(Array.from({ length: 24 }, (_, i) => ["p" + i, i]));
const tags = ["Service", "Edge", "West", "Live"];
const first = vertex("hub", tags, properties);
const ids = Array.from({ length: 40 }, (_, i) => "v" + String(i).padStart(2, "0"));
export async function workload(invoke) {
  const tx = (name, operations, status = 200) =>
    invoke(name, "transact", { requestId: name, operations }, "owner", status);
  await invoke("exampleSnapshot", "sample", {});
  await invoke("exampleStats", "example/stats", {});
  await invoke("coldStats", "stats", {});
  await tx("seedVertices", [first, ...ids.map((v) => vertex(v, ["Peer"], { rank: 1 }))]);
  const edges = ids.map((to) => edge("e." + to, "hub", to));
  await tx("insert40Edges", edges);
  await invoke("replayedEdges", "transact", { requestId: "insert40Edges", operations: edges });
  const revision = (await invoke("stats", "stats", {})).revision;
  await invoke("warmStats", "stats", {});
  const { id: key, token } = await invoke("issueReader", "issueKey", {
    name: "reader",
    role: "read",
  });
  await invoke("keyList", "keys", {});
  await invoke("scopedPage", "vertices", { limit: 20 }, token);
  await invoke("vertexPage", "vertices", { limit: 20 });
  await invoke("labelPage", "vertices", { label: "Peer", after: "v01", revision, limit: 20 });
  await invoke("edgePage", "edges", { limit: 20 });
  await invoke("getVertex", "get", { id: "hub" });
  await invoke("getEdge", "get", { kind: "edge", id: "e.v00" });
  await invoke("getMissing", "get", { id: "absent" }, "owner", 404);
  await invoke("getManyVertices", "getMany", {
    ids: ["v01", "absent", "v01", ...ids.slice(0, 16)],
  });
  await invoke("getManyEdges", "getMany", { kind: "edge", ids: ["e.v01", "absent", "e.v01"] });
  await invoke("neighbors", "neighbors", { id: "hub", type: "USES", limit: 20 });
  await invoke("neighborsHydrated", "neighbors", {
    id: "hub",
    type: "USES",
    includeVertices: true,
    limit: 20,
  });
  await invoke("neighborsExactIn", "neighbors", {
    id: "v00",
    type: "USES",
    direction: "in",
    peer: "hub",
  });
  await invoke("neighborsIn", "neighbors", { id: "v00", type: "USES", direction: "in" });
  await invoke("neighborsExactOut", "neighbors", { id: "hub", type: "USES", peer: "v00" });
  await invoke("find", "find", { property: "rank", value: 1, limit: 20 });
  await invoke("findLabel", "find", { property: "rank", value: 1, label: "Peer", limit: 20 });
  for (const projection of ["a", "b", "r"]) {
    await invoke("match" + projection, "match", {
      query: "MATCH (a)-[r:USES]->(b) WHERE a.id = $id RETURN " + projection + " LIMIT 20",
      params: { id: "hub" },
    });
  }
  await invoke("walk", "walk", {
    id: "hub",
    steps: [{ type: "USES" }, { type: "USES", direction: "in" }],
  });
  await invoke("bfs", "traverse", { id: "hub", type: "USES", depth: 2 });
  await invoke("shortest", "traverse", { id: "hub", type: "USES", target: "v00" });
  await invoke("budget", "traverse", { id: "hub", type: "USES", budget: 1 }, "owner", 422);
  await invoke("changes", "changes", { since: 0 });
  await tx("rewriteIdentical", [first]);
  const updated = vertex("hub", [...tags.slice(1), "New"], {
    ...properties,
    p0: "changed",
    p2: null,
    p3: { nested: true },
  });
  await tx("updateIndexed", [updated]);
  await invoke("removedScalar", "find", { property: "p3", value: 3 });
  await invoke("updatedScalar", "find", { property: "p0", value: "changed", label: "New" });
  await tx("invalidEdge", [vertex("temporary"), edge("bad", "temporary", "absent")], 409);
  await tx("incidentSource", [{ op: "deleteVertex", id: "hub" }], 409);
  await tx("incidentDestination", [{ op: "deleteVertex", id: "v01" }], 409);
  await tx("deleteEdgeVertex", [
    { op: "deleteEdge", id: "e.v01" },
    { op: "deleteVertex", id: "v01" },
  ]);
  await invoke("deleted", "get", { id: "v01" }, "owner", 404);
  await invoke("stalePage", "edges", { revision }, "owner", 409);
  await invoke("revokeReader", "revokeKey", { id: key });
  await invoke("revoked", "stats", {}, token, 403);
  const result = await invoke("finalStats", "stats", {});
  assert.equal(result.edges, 39);
  assert.equal(result.vertices, 40);
}
