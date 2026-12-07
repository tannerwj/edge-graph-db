import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { performance } from "node:perf_hooks";
import { base, call, request } from "../../tests/support.mjs";
import { workload } from "./workload.mjs";

assert.ok(new URL(base).hostname.split(".")[0].endsWith("-staging"));
const health = await request(base + "/health");
const { deployment } = await health.json();
const samples = {};
const answers = {};
const ingress = health.headers.get("cf-ray")?.split("-").at(-1);
for (let round = 0; round < 23; round++) {
  const graph = "bench-" + crypto.randomUUID();
  let grant;
  await workload(async (name, op, args, token, status = 200) => {
    const started = performance.now();
    let r;
    if (op === "sample" || op === "example/stats") {
      const res = await request(
        base + (op === "sample" ? "/example" : "/example/stats"),
        op === "sample" ? {} : { method: "POST", body: "{}" },
      );
      const data = await res.json();
      r = op === "sample" ? { result: data, status: res.status } : { ...data, status: res.status };
    } else r = await call(graph, op, args, token === "owner" ? undefined : token);
    const ms = performance.now() - started;
    assert.equal(r.status, status, name + " " + JSON.stringify(r.error));
    if (op === "issueKey") grant = r.result.id;
    const stable = JSON.stringify(r.result ?? r.error, (k, v) => {
      if (k === "storageBytes" || k === "token") return undefined;
      return v === grant && typeof v === "string" ? "reader-grant" : v;
    });
    const digest = createHash("sha256").update(stable).digest("hex");
    answers[name] ??= digest;
    assert.equal(answers[name], digest, name);
    if (round >= 3) (samples[name] ??= []).push({ ms, ...r.profile });
    return r.result;
  });
}
function summary(measured) {
  return Object.fromEntries(
    Object.entries(measured).map(([name, rows]) => {
      const times = rows.map((r) => r.ms).sort((a, b) => a - b);
      return [
        name,
        {
          count: rows.length,
          p50Ms: +times[9].toFixed(1),
          p95Ms: +times[18].toFixed(1),
          rowsRead: [...new Set(rows.map((r) => r.rowsRead).filter(Number.isFinite))],
          rowsWritten: [...new Set(rows.map((r) => r.rowsWritten).filter(Number.isFinite))],
        },
      ];
    }),
  );
}
console.log(
  JSON.stringify(
    { date: new Date().toISOString(), deployment, ingress, answers, samples: summary(samples) },
    null,
    2,
  ),
);
