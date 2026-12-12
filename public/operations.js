const readOps = [
  "stats",
  "vertices",
  "edges",
  "find",
  "vertexIds",
  "relationshipPresence",
  "match",
  "get",
  "getMany",
  "neighbors",
  "traverse",
  "walk",
  "pathPage",
  "changes",
];

export function operationsFor(role) {
  const ops = [...readOps];
  if (role === "write" || role === "owner") ops.push("preview", "transact", "transactionStatus");
  if (role === "owner") ops.push("keys", "issueKey", "revokeKey");
  return ops;
}

export function vertexName(v) {
  return typeof v.properties.name === "string" ? v.properties.name : v.id;
}

export function defaultArgs(op, snapshot, selected) {
  const id = selected || "gateway",
    type = snapshot.edges[0]?.type || "DEPENDS_ON";
  const ids = snapshot.vertices.length ? snapshot.vertices.slice(0, 5).map((v) => v.id) : [id];
  const args = {
    vertexIds: { limit: 25 },
    relationshipPresence: { ids, type, direction: "out" },
    find: {
      property: "name",
      value: vertexName(snapshot.vertices.find((v) => v.id === id) || { properties: {}, id }),
    },
    match: {
      query: "MATCH (a)-[r:DEPENDS_ON]->(b) WHERE a.id = $id RETURN b LIMIT 50",
      params: { id },
    },
    get: { id },
    getMany: { ids },
    neighbors: { id, type, direction: "out", limit: 25, includeVertices: true },
    traverse: { id, type, depth: 2, budget: 500 },
    pathPage: { id, steps: [{ type }, { type, direction: "in" }], limit: 25 },
    walk: {
      id,
      steps: [
        { type, direction: "in" },
        { type, direction: "out" },
      ],
      budget: 500,
    },
    changes: { since: Math.max(0, (snapshot.stats.revision || 0) - 10) },
    issueKey: { name: "reader", role: "read" },
    revokeKey: { id: "key-id" },
  };
  if (op === "transact" || op === "preview") {
    args[op] = {
      ...(op === "transact" ? { requestId: crypto.randomUUID() } : {}),
      ifRevision: snapshot.stats.revision,
      operations: [
        {
          op: "putVertex",
          id: "my-service",
          labels: ["Service"],
          properties: { name: "My service" },
        },
      ],
    };
  }
  return args[op] || {};
}
