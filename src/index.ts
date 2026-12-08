import { version } from "../package.json";
import { WorkerEntrypoint } from "cloudflare:workers";
import { authenticate, grantToken } from "./auth";
import { Graph, failure } from "./graph";
import { body, canonical, digest, Fault, id, record } from "./input";
export { Graph };
interface Env {
  OWNER_KEY?: string;
  GRANT_SIGNING_KEY?: string;
  GRAPHS: DurableObjectNamespace<Graph>;
  ASSETS: Fetcher;
  VERSION?: { id: string };
}
const examples = new WeakMap<Env["GRAPHS"], string>();
async function publicSample(graphs: Env["GRAPHS"]) {
  const cached = examples.get(graphs);
  if (cached !== undefined) return cached;
  const snapshot = await graphs.getByName("~public-example").sample();
  examples.set(graphs, snapshot);
  return snapshot;
}
const headers = {
  "Strict-Transport-Security": "max-age=31536000; includeSubDomains",
  "X-Content-Type-Options": "nosniff",
  "X-Frame-Options": "DENY",
  "Referrer-Policy": "strict-origin-when-cross-origin",
  "Permissions-Policy": "camera=(), microphone=(), geolocation=()",
  "Cross-Origin-Opener-Policy": "same-origin",
  "Content-Security-Policy":
    "default-src 'self'; script-src 'self'; style-src 'self'; connect-src 'self'; img-src 'self' data:; frame-ancestors 'none'; object-src 'none'; base-uri 'none'; form-action 'self'",
  "Cache-Control": "no-store",
};
export default class EdgeGraph extends WorkerEntrypoint<Env> {
  async execute(graph: string, operation: string, args: Record<string, unknown>, token: string) {
    try {
      id(graph, "graph");
      id(operation, "operation");
      record(args);
      const principal = await authenticate(
        this.env.OWNER_KEY,
        graph,
        token,
        this.env.GRANT_SIGNING_KEY,
      );
      const normalized = canonical(args);
      if (new TextEncoder().encode(normalized).length > 256 * 1024)
        throw new Fault(413, "too_large", "Request exceeds 256 KiB.");
      const hash = operation === "transact" ? await digest(normalized) : "";
      const answer = await this.env.GRAPHS.getByName(graph).run(principal, operation, args, hash);
      if (!answer.ok) return answer;
      const result = record(JSON.parse(answer.payload));
      if (operation === "issueKey")
        result.token = await grantToken(
          this.env.GRANT_SIGNING_KEY ?? this.env.OWNER_KEY ?? "",
          graph,
          id(result.id),
        );
      return { ok: true as const, result, profile: answer.profile };
    } catch (error) {
      return failure(error);
    }
  }
  private async sampleQuery(path: string, req: Request) {
    const op = path.slice(9);
    if (
      ![
        "stats",
        "vertices",
        "edges",
        "find",
        "match",
        "get",
        "getMany",
        "neighbors",
        "traverse",
        "walk",
        "pathPage",
        "vertexIds",
        "relationshipPresence",
        "changes",
      ].includes(op)
    )
      throw new Fault(403, "denied", "The public example is read-only.");
    const stub = this.env.GRAPHS.getByName("~public-example");
    const answer = await stub.run("example", op, await body(req), "");
    return Response.json(
      answer.ok
        ? { ok: true, result: JSON.parse(answer.payload), profile: answer.profile }
        : answer,
      { status: answer.ok ? 200 : answer.status },
    );
  }
  private health() {
    return Response.json({
      service: "edge-graph-db",
      version,
      deployment: this.env.VERSION?.id ?? "local",
      ready: Boolean(this.env.OWNER_KEY && this.env.OWNER_KEY.length >= 32),
    });
  }
  private async readiness() {
    let ready = false;
    if (
      (this.env.OWNER_KEY?.length ?? 0) >= 32 &&
      (this.env.GRANT_SIGNING_KEY?.length ?? 32) >= 32
    ) {
      try {
        ready = await this.env.GRAPHS.getByName("~readiness").probe();
      } catch {
        console.error("storage_readiness_failed");
      }
    }
    return Response.json(
      { ready, deployment: this.env.VERSION?.id ?? "local" },
      { status: ready ? 200 : 503 },
    );
  }
  private async route(req: Request) {
    const path = new URL(req.url).pathname;
    if (path === "/ready" && req.method === "GET") return this.readiness();
    if (path === "/health" && req.method === "GET") return this.health();
    if (path === "/example" && req.method === "GET")
      return new Response(await publicSample(this.env.GRAPHS), {
        headers: { "Content-Type": "application/json" },
      });
    if (path.startsWith("/example/") && req.method === "POST") return this.sampleQuery(path, req);
    if (!path.startsWith("/v1/")) return this.env.ASSETS.fetch(req);
    const route = /^\/v1\/graphs\/([^/]+)\/([^/]+)$/.exec(path);
    if (!route) throw new Fault(404, "missing", "Unknown API route.");
    if (req.method !== "POST")
      return Response.json(
        { ok: false, error: { code: "method", message: "Use POST." } },
        { status: 405, headers: { Allow: "POST" } },
      );
    const token = req.headers.get("Authorization")?.match(/^Bearer (.+)$/i)?.[1] ?? "";
    if (!token) throw new Fault(401, "unauthorized", "Supply a bearer credential.");
    const answer = await this.execute(route[1], route[2], await body(req), token);
    return Response.json(answer, { status: answer.ok ? 200 : answer.status });
  }
  override async fetch(req: Request) {
    let res: Response;
    try {
      res = await this.route(req);
    } catch (err) {
      const result = failure(err);
      res = Response.json(result, { status: result.status });
    }
    const output = new Response(res.body, res);
    for (const [k, v] of Object.entries(headers)) output.headers.set(k, v);
    return output;
  }
}
