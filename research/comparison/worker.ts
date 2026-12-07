import { DurableObject } from "cloudflare:workers";
import { GraphMemory } from "@divinci-ai/do-graph-memory";
import { createDurableObjectAdapter } from "@divinci-ai/do-graph-memory/adapters/durable-object";
import { traverse } from "../../src/traversal";
import { Store, schema } from "../../src/store";
import { get, neighbors } from "../../src/query";

const vertexId = (n: number) => "v" + String(n).padStart(4, "0");
export class Probe extends DurableObject {
  memory;
  ready = false;
  cursors: SqlStorageCursor[] = [];
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    const adapter = createDurableObjectAdapter({
      sql: {
        exec: (query, ...args) => {
          const cursor = ctx.storage.sql.exec(query, ...args);
          this.cursors.push(cursor);
          return cursor;
        },
      },
      transactionSync: (fn) => ctx.storage.transactionSync(fn),
    });
    this.memory = new GraphMemory({ adapter });
  }
  seed(engine: string) {
    if (this.ready) return;
    const db = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      if (engine === "divinci") this.memory.initialize();
      else db.exec(schema);
      const node = (id: string) => {
        if (engine === "divinci")
          this.memory.addNode({ id, type: "semantic", subtype: "fact", label: id, data: {} });
        else db.exec("INSERT INTO vertices VALUES(?,?,?)", id, "[]", "{}");
      };
      const edge = (from: string, to: string) => {
        if (engine === "divinci")
          this.memory.addEdge({ source: from, target: to, relationship: "related_to" });
        else
          db.exec(
            "INSERT INTO edges VALUES(?,?,?,?,?)",
            from + "." + to,
            from,
            "related_to",
            to,
            "{}",
          );
      };
      node("hub");
      for (let i = 0; i < 1000; i++) {
        node(vertexId(i));
        this.cursors = [];
      }
      for (let i = 0; i < 1000; i++) {
        edge("hub", vertexId(i));
        for (let j = 1; j <= 20; j++) edge(vertexId(i), vertexId((i + j) % 1000));
        this.cursors = [];
      }
      if (engine !== "divinci") {
        db.exec("UPDATE meta SET vertices=1001, edges=21000, revision=1 WHERE singleton=1");
      }
    });
    this.ready = true;
  }
  measure(engine: string, task: string) {
    this.seed(engine);
    this.cursors = [];
    let ids: string[];
    const db = new Store(this.ctx.storage.sql);
    const anchor = task === "hub" ? "hub" : vertexId(0);
    if (engine === "divinci") {
      if (task === "point") {
        const node = this.memory.getNode(anchor);
        if (!node) throw new Error("Missing fixture vertex");
        ids = [node.id];
      } else if (task === "bfs")
        ids = this.memory
          .traverse(anchor, {
            direction: "outbound",
            maxDepth: 2,
            limit: 100,
            relationships: ["related_to"],
          })
          .nodes.map((n) => n.id)
          .sort();
      else
        ids = this.memory
          .getEdges(anchor, "outbound")
          .map((e) => e.target)
          .sort()
          .slice(0, 50);
    } else if (engine === "edge") {
      if (task === "point") ids = [get(db, { id: anchor }).item.id];
      else if (task === "bfs") {
        const result = traverse(db, { id: anchor, type: "related_to", depth: 2, budget: 1000 });
        if (!result.vertices) throw new Error("Expected reachable vertices");
        ids = result.vertices.map((n) => n.id).sort();
      } else
        ids = neighbors(db, { id: anchor, type: "related_to", limit: 50 }).items.map((e) => e.to);
    } else {
      if (task === "point")
        ids = db.run("SELECT id FROM vertices WHERE id=?", anchor).map((r) => String(r.id));
      else
        ids = db
          .run(
            "SELECT dst FROM edges WHERE src=? AND type=? ORDER BY dst,id LIMIT 50",
            anchor,
            "related_to",
          )
          .map((r) => String(r.dst));
    }
    const rows =
      engine === "divinci" ? this.cursors.reduce((sum, c) => sum + c.rowsRead, 0) : db.rowsRead;
    return { ids, rows };
  }
}
export default {
  async fetch(req: Request, env: { DB: DurableObjectNamespace<Probe> }) {
    const [engine, task] = new URL(req.url).pathname.slice(1).split("/");
    return Response.json(await env.DB.getByName(engine).measure(engine, task));
  },
};
