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
import { transact, transactionStatus } from "./mutate";
import { BudgetExceeded, traverse, walk } from "./traversal";
import { changes, get, list, neighbors, overview, pageLimit } from "./query";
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
function success(db: Store, payload: string) {
  return { ok: true as const, payload, profile: db.profile };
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
    case "transactionStatus":
      return transactionStatus(db, principal, a, hash);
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
    if (db.meta().revision === 0) this.seedSample(db);
    this.sampleJson = JSON.stringify(overview(db, 50));
    this.snapshot = snapshot;
    return this.sampleJson;
  }
  private overview(db: Store, role: string, args: Args) {
    const limit = pageLimit(args);
    const key = `overview:${role}:${limit}`;
    let payload = this.pages.get(key);
    if (payload === undefined) {
      payload = JSON.stringify({ role, ...overview(db, limit) });
      this.pages.put(key, payload);
    }
    return success(db, payload);
  }
  private async armBackup(principal: string) {
    const preflight = new Store(this.ctx.storage.sql);
    authorize(preflight, principal, "beginBackup");
    if ((await this.ctx.storage.getAlarm()) === null)
      await this.ctx.storage.setAlarm(Date.now() + 3600_000);
    return preflight.profile;
  }
  async alarm() {
    const next = this.ctx.storage.transactionSync(() =>
      expireBackup(new Store(this.ctx.storage.sql)),
    );
    if (next !== undefined) await this.ctx.storage.setAlarm(next);
  }
  async run(principal: string, op: string, a: Args, hash: string) {
    try {
      const profile = op === "beginBackup" ? await this.armBackup(principal) : undefined;
      const snapshot = { ...this.snapshot };
      const db = new Store(this.ctx.storage.sql, snapshot, profile);
      if (principal === "example") {
        if (db.meta().revision === 0) {
          this.seedSample(db);
          this.snapshot = { ...snapshot };
        }
      } else {
        const role = authorize(db, principal, op);
        if (op === "capabilities") return success(db, JSON.stringify({ role }));
        if (op === "preview") return success(db, JSON.stringify(preview(this.ctx.storage, db, a)));
        if (op === "overview") {
          const result = this.overview(db, role, a);
          this.snapshot = snapshot;
          return result;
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
      return success(db, payload);
    } catch (error) {
      return failure(error);
    }
  }
}
