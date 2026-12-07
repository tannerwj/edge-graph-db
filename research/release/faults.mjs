import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
const token = randomUUID();
const app = await readFile(".cloudflare/output/v1/workers/default/bundle/index.js", "utf8");
const adapter = `
import EdgeGraph from "./app.js";
export default {fetch(request, env, ctx) {
  const fault = request.headers.get("x-drill-fault");
  const stub = {
    probe() {if (fault) throw Error("simulated storage outage"); return true},
    run() {throw Object.assign(Error("simulated RPC error"), {
      overloaded: fault === "overloaded",
      retryable: fault === "transient" || fault === "overloaded"
    })}
  };
  return new EdgeGraph(ctx, {...env, GRAPHS:{ getByName:()=>stub }}).fetch(request)
}}`;
const runtime = new Miniflare(
  convertV4MiniflareOptions({
    modules: [
      { type: "ESModule", path: "index.js", contents: adapter },
      { type: "ESModule", path: "app.js", contents: app },
    ],
    compatibilityDate: "2026-12-01",
    bindings: { OWNER_KEY: token },
  }),
);
try {
  const origin = (await runtime.ready).origin;
  const statuses = [];
  for (const [path, fault, status, code] of [
    ["/ready", "", 200],
    ["/ready", "outage", 503],
    ["/health", "outage", 200],
    ["/v1/graphs/drill/stats", "overloaded", 503, "overloaded"],
    ["/v1/graphs/drill/stats", "transient", 503, "unavailable"],
    ["/v1/graphs/drill/stats", "unexpected", 500, "internal"],
  ]) {
    const res = await fetch(origin + path, {
      method: code ? "POST" : "GET",
      headers: {
        Authorization: "Bearer " + token,
        "x-drill-fault": fault,
        "Content-Type": "application/json",
      },
      ...(code ? { body: "{}" } : {}),
    });
    const body = await res.json();
    assert.equal(res.status, status);
    if (code) assert.equal(body.error.code, code);
    if (path === "/ready") assert.equal(body.ready, status === 200);
    statuses.push({ path, fault, status, code });
  }
  console.log(JSON.stringify(statuses));
} finally {
  await runtime.dispose();
}
