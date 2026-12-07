export function nodeId(n) {
  return "v" + String(n).padStart(4, "0");
}

export function ringOperations() {
  const vertices = [
    { op: "putVertex", id: "hub" },
    ...Array.from({ length: 1000 }, (_, i) => ({ op: "putVertex", id: nodeId(i) })),
  ];
  const edges = [];
  for (let i = 0; i < 1000; i++) {
    edges.push({ op: "putEdge", id: "hub-" + i, from: "hub", to: nodeId(i), type: "USES" });
    for (let d = 1; d <= 20; d++)
      edges.push({
        op: "putEdge",
        id: "e" + i + "-" + d,
        from: nodeId(i),
        to: nodeId((i + d) % 1000),
        type: "USES",
      });
  }
  return [...vertices, ...edges];
}
