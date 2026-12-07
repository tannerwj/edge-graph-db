import { DurableObject } from "cloudflare:workers";

const vertexCount = 50_001;
const pageSize = 50;
const pageOffset = 40_000;

export class AdjacencyProbe extends DurableObject {
  fetch() {
    const sql = this.ctx.storage.sql;
    sql.exec("CREATE TABLE edges(id INTEGER PRIMARY KEY, src INTEGER, kind INTEGER, dst INTEGER)");
    for (let first = 1; first < vertexCount; first += 1000) {
      sql.exec(
        `WITH RECURSIVE seq(n) AS (
           VALUES (?) UNION ALL SELECT n+1 FROM seq WHERE n < ?
         ) INSERT INTO edges(src,kind,dst)
           SELECT n,1,1+(n % ?) FROM seq UNION ALL SELECT 0,1,n FROM seq`,
        first, first + 999, vertexCount - 1
      );
    }

    function measure(statement, ...params) {
      const cursor = sql.exec(statement, ...params);
      const rows = cursor.toArray();
      return { rows, rowsRead: cursor.rowsRead, rowsWritten: cursor.rowsWritten };
    }

    const inbound = "SELECT src FROM edges WHERE dst=? AND kind=1 ORDER BY src,id";
    const before = measure(inbound, 42);
    sql.exec("CREATE INDEX forward ON edges(src,kind,dst,id)");
    sql.exec("CREATE INDEX reverse ON edges(dst,kind,src,id)");
    const after = measure(inbound, 42);
    const expected = [{ src: 0 }, { src: 41 }];
    if ([before, after].some(result => JSON.stringify(result.rows) !== JSON.stringify(expected))) {
      throw new Error("Incorrect incoming neighbors");
    }

    const page = "SELECT dst,id FROM edges WHERE src=0 AND kind=1";
    const offset = measure(page + " ORDER BY dst,id LIMIT ? OFFSET ?", pageSize, pageOffset);
    const previous = sql.exec(page + " AND dst=?", pageOffset).one();
    const seek = measure(page + " AND (dst,id)>(?,?) ORDER BY dst,id LIMIT ?",
      previous.dst, previous.id, pageSize);
    if (JSON.stringify(seek.rows) !== JSON.stringify(offset.rows) ||
        seek.rows.length !== pageSize || seek.rows[0].dst !== pageOffset + 1) {
      throw new Error("Pagination results disagree");
    }

    const twoHops = `SELECT count(*) AS paths FROM edges a JOIN edges b ON b.src=a.dst
                     WHERE a.src=? AND a.kind=1 AND b.kind=1`;
    const ring = measure(twoHops, 1);
    const hub = measure(twoHops, 0);
    if (ring.rows[0].paths !== 1 || hub.rows[0].paths !== vertexCount - 1) {
      throw new Error("Incorrect two-hop counts");
    }

    const insert = measure("INSERT INTO edges(src,kind,dst) VALUES(1,2,2)");
    return Response.json({
      edgesBeforeInsert: sql.exec("SELECT count(*)-1 AS n FROM edges").one().n,
      reverseScan: before.rowsRead,
      reverseIndexed: after.rowsRead,
      hubOffset: offset.rowsRead,
      hubSeek: seek.rowsRead,
      twoHopRing: ring.rowsRead,
      twoHopHub: hub.rowsRead,
      indexedInsertRowsWritten: insert.rowsWritten
    });
  }
}

export default {
  fetch(request, env) {
    return env.GRAPH.getByName("adjacency").fetch(request);
  }
};
