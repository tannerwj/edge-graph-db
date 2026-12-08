import { backup, expireBackup } from "./backup";
import { preview } from "./preview";
import { pathPage } from "./path-page";
import { Pages } from "./pages";
import { getMany } from "./entities";
import { relationshipPresence } from "./presence";
import { find, match, vertexIds } from "./lookup";
import { example } from "./example";
import { DurableObject } from "cloudflare:workers";
import { authorize, issue } from "./access";
import { Fault, id, invalid } from "./input";
import { transact } from "./mutate";
import { BudgetExceeded, traverse, walk } from "./traversal";
import { changes, exampleSnapshot, get, list, neighbors } from "./query";
import { schema, Store, type Snapshot } from "./store";

export function failure(error: unknown) {
  if (error instanceof Fault)
    return {
      ok: false as const,
      status: error.status,
      error: {
        code: error.code,
        message: error.message,
        ...(error instanceof BudgetExceeded ? { details: error.details } : {}),
      },
    };
  if (error instanceof Error && "overloaded" in error && error.overloaded === true) {
    console.error("graph_overloaded");
    return {
      ok: false as const,
      status: 503,
      error: { code: "overloaded", message: "Graph is busy. Reduce offered traffic." },
    };
  }
  if (error instanceof Error && "retryable" in error && error.retryable === true) {
    console.error("graph_temporarily_unavailable");
    return {
      ok: false as const,
      status: 503,
      error: { code: "unavailable", message: "Graph temporarily unavailable." },
    };
  }
  console.error("graph_operation_failed", error instanceof Error ? error.name : "unknown");
  return {
    ok: false as const,
    status: 500,
    error: { code: "internal", message: "Graph operation failed." },
  };
}
type Args = Record<string, unknown>;
const queries = new Map<string, (db: Store, args: Args) => Record<string, unknown>>([
  ["relationshipPresence", relationshipPresence],
  ["vertexIds", vertexIds],
  ["find", find],
  ["match", match],
  ["getMany", getMany],
  ["get", get],
  ["neighbors", neighbors],
  ["pathPage", pathPage],
  ["walk", walk],
  ["traverse", traverse],
  ["changes", changes],
]);
function execute(
  db: Store,
  principal: string,
  op: string,
  a: Args,
  hash: string,
): Record<string, unknown> {
  const query = queries.get(op);
  if (query) return query(db, a);
  switch (op) {
    case "stats":
      return { ...db.meta(), storageBytes: db.sql.databaseSize };
    case "vertices":
      return list(db, a, "vertices");
    case "edges":
      return list(db, a, "edges");
    case "transact":
      return transact(db, principal, a, hash);
    case "issueKey":
      return issue(db, a);
    case "keys":
      return { items: db.run("SELECT id,name,role FROM grants ORDER BY id LIMIT 101") };
    case "revokeKey":
      db.run("DELETE FROM grants WHERE id=?", id(a.id));
      return { revoked: true };
    default:
      return backup(db, principal, op, a);
  }
}
export class Graph extends DurableObject<unknown> {
  private readonly pages = new Pages();
  private snapshot: Snapshot = {};
  private sampleJson?: string;
  constructor(ctx: DurableObjectState, env: unknown) {
    super(ctx, env);
    ctx.storage.transactionSync(() => ctx.storage.sql.exec(schema));
  }
  probe() {
    return (
      this.ctx.storage.sql.exec("SELECT revision FROM meta WHERE singleton=1").one().revision !==
      undefined
    );
  }
  private seedSample(db: Store) {
    this.ctx.storage.transactionSync(() =>
      transact(db, "owner", { requestId: "seed-v1", operations: example }, "sample-v1"),
    );
    this.pages.clear();
  }
  sample(): string {
    if (this.sampleJson !== undefined) return this.sampleJson;
    const snapshot = { ...this.snapshot };
    const db = new Store(this.ctx.storage.sql, snapshot);
    this.sampleJson = JSON.stringify(exampleSnapshot(db, () => this.seedSample(db)));
    this.snapshot = snapshot;
    return this.sampleJson;
  }
  private async armBackup(principal: string) {
    const preflight = new Store(this.ctx.storage.sql);
    authorize(preflight, principal, "beginBackup");
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 3600_000);
    return preflight.rowsRead;
  }
  async alarm() {
    const next = this.ctx.storage.transactionSync(() =>
      expireBackup(new Store(this.ctx.storage.sql)),
    );
    if (next !== undefined) await this.ctx.storage.setAlarm(next);
  }
  async run(principal: string, op: string, a: Args, hash: string) {
    try {
      const preflightReads = op === "beginBackup" ? await this.armBackup(principal) : 0;
      const snapshot = { ...this.snapshot };
      const db = new Store(this.ctx.storage.sql, snapshot);
      if (principal === "example") {
        if (db.meta().revision === 0) {
          this.seedSample(db);
          this.snapshot = { ...snapshot };
        }
      } else {
        const role = authorize(db, principal, op);
        if (op === "capabilities" || op === "preview") {
          const result = op === "preview" ? preview(this.ctx.storage, db, a) : { role };
          return {
            ok: true as const,
            payload: JSON.stringify(result),
            profile: {
              rowsRead: db.rowsRead,
              rowsWritten: db.rowsWritten,
            },
          };
        }
      }
      if (op === "issueKey" && Number(db.run("SELECT count(*) AS n FROM grants")[0].n) >= 100)
        invalid("Maximum of 100 active graph keys.");
      const key = this.pages.key(op, a);
      let payload = this.pages.get(key);
      if (payload === undefined) {
        const result = this.ctx.storage.transactionSync(() => execute(db, principal, op, a, hash));
        this.snapshot = snapshot;
        if (op === "transact" && result.replayed === false) {
          this.pages.clear();
          this.sampleJson = undefined;
        }
        payload = JSON.stringify(result);
        this.pages.put(key, payload);
      }
      return {
        ok: true as const,
        payload,
        profile: { rowsRead: preflightReads + db.rowsRead, rowsWritten: db.rowsWritten },
      };
    } catch (error) {
      return failure(error);
    }
  }
}
