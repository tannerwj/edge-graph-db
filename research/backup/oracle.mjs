import { createHash } from "node:crypto";
import { mutations, large, service } from "../recall/model.mjs";

const fixture = mutations(large);
function ordered(rows) {
  return rows.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0));
}
const vertices = ordered(
  fixture.vertices.map(({ id, labels }) => ({
    id,
    labels,
    properties:
      id === service(0) ? { region: "west", channels: ["pager", "email"], enabled: true } : {},
  })),
);
const edges = ordered(
  fixture.edges.map(({ id, from, type, to }) => ({
    id,
    from,
    type,
    to,
    properties: id === "owner-" + service(0) ? { primary: true } : {},
  })),
);
console.log(
  JSON.stringify({
    vertices: vertices.length,
    edges: edges.length,
    sha256: createHash("sha256")
      .update(JSON.stringify([vertices, edges]))
      .digest("hex"),
  }),
);
