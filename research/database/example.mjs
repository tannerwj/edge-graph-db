import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { base, request } from "../../tests/support.mjs";

assert.ok(new URL(base).hostname.split(".")[0].endsWith("-staging"));
const samples = { health: [], example: [] };
const colos = new Set();
let deployment, digest;
for (let i = 0; i < 43; i++) {
  for (const route of i % 2 ? ["health", "example"] : ["example", "health"]) {
    const start = performance.now();
    const response = await request(base + "/" + route);
    const data = await response.text();
    const ms = performance.now() - start;
    assert.equal(response.status, 200);
    colos.add(response.headers.get("cf-ray")?.split("-").at(-1));
    if (route === "health") {
      const version = JSON.parse(data).deployment;
      deployment ??= version;
      assert.equal(version, deployment);
    } else {
      assert.deepEqual(JSON.parse(data).stats, { revision: 1, vertices: 8, edges: 9 });
      const sum = createHash("sha256").update(data).digest("hex");
      digest ??= sum;
      assert.equal(sum, digest);
    }
    if (i >= 3) samples[route].push(ms);
  }
}
for (const [route, times] of Object.entries(samples)) {
  times.sort((a, b) => a - b);
  samples[route] = {
    count: times.length,
    p50Ms: +times[19].toFixed(1),
    p95Ms: +times[37].toFixed(1),
  };
}
console.log(JSON.stringify({ deployment, digest, colos: [...colos], samples }, null, 2));
