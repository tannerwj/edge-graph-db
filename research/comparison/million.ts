import { DurableObject } from "cloudflare:workers";
import { Store, schema, vertex } from "../../src/store";
import { match } from "../../src/lookup";
import { neighbors } from "../../src/query";

export class Million extends DurableObject {
  seed() {
    const sql = this.ctx.storage.sql;
    this.ctx.storage.transactionSync(() => {
      sql.exec(schema);
      sql.exec(
        "WITH RECURSIVE n(i) AS (VALUES(0) UNION ALL SELECT i+1 FROM n WHERE i<999) INSERT INTO vertices SELECT printf('v%04d',i),'[]','{}' FROM n",
      );
    });
    for (let source = 0; source < 1000; source++) {
      const id = "v" + String(source).padStart(4, "0");
      sql.exec(
        "INSERT INTO edges SELECT ? || '.' || id, ?, 'USES', CASE WHEN ?<500 THEN id ELSE 'v0000' END, '{}' FROM vertices",
        id,
        id,
        source,
      );
    }
    return new Store(sql).meta();
  }
  query(shape: string, plan: string) {
    const db = new Store(this.ctx.storage.sql);
    const id = shape === "distinct" ? "v0000" : "v0500";
    if (plan === "pair") {
      const page = neighbors(db, { id, type: "USES", peer: "v0999", limit: 50 });
      return { ids: page.items.map((e) => e.id), rows: db.rowsRead, more: page.next !== null };
    }
    if (plan === "join") {
      const revision = db.meta().revision;
      const rows = db.run(
        "SELECT v.* FROM edges e JOIN vertices v ON v.id=e.dst WHERE e.src=? AND e.type=? ORDER BY e.dst,e.id LIMIT 51",
        id,
        "USES",
      );
      const items = rows.slice(0, 50).map(vertex);
      return { ids: items.map((v) => v.id), rows: db.rowsRead, more: rows.length > 50, revision };
    }
    if (plan === "in") {
      const revision = db.meta().revision;
      const peers = db.run(
        "SELECT dst FROM edges WHERE src=? AND type=? ORDER BY dst,id LIMIT 51",
        id,
        "USES",
      );
      const ids = peers.slice(0, 50).map((r) => String(r.dst));
      const unique = [...new Set(ids)];
      const rows = db.run(
        "SELECT * FROM vertices WHERE id IN (" + unique.map(() => "?").join(",") + ")",
        ...unique,
      );
      const byId = new Map(rows.map(vertex).map((v) => [v.id, v]));
      return {
        ids: ids.map((key) => byId.get(key)?.id),
        rows: db.rowsRead,
        more: peers.length > 50,
        revision,
      };
    }
    const page = match(db, {
      query: "MATCH (a)-[r:USES]->(b) WHERE a.id = $k RETURN b LIMIT 50",
      params: { k: id },
    });
    return {
      ids: page.items.map((v) => v?.id),
      rows: db.rowsRead,
      more: page.more,
      revision: page.revision,
    };
  }
}
export default {
  async fetch(req: Request, env: { DB: DurableObjectNamespace<Million> }) {
    const [shape, plan] = new URL(req.url).pathname.slice(1).split("/");
    const db = env.DB.getByName("benchmark");
    return Response.json(shape === "seed" ? await db.seed() : await db.query(shape, plan));
  },
};
