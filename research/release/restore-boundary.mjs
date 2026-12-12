import assert from "node:assert/strict";
import { fork } from "node:child_process";
import { once } from "node:events";
import { createHash, randomUUID } from "node:crypto";
import { mkdtemp, open, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import process from "node:process";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";
import { client } from "../../scripts/graph.mjs";
import { restoreFile } from "../../scripts/restore.mjs";
delete process.env.GRAPH_ACCESS_FILE;
const vertices = 32768,
  edges = 491649;
const key = (n) => String(n).padStart(6, "0");
function entity(kind, n) {
  if (kind === "vertices")
    return { id: "v" + key(n), labels: ["Service"], properties: n === 0 ? { region: "west" } : {} };
  return {
    id: "e" + key(n),
    from: "v" + key(n % vertices),
    type: "CALLS",
    to: "v" + key((n + 1) % vertices),
    properties: {},
  };
}
async function fixture(file) {
  const hash = createHash("sha256").update("["),
    out = await open(file, "wx", 0o600);
  try {
    await out.writeFile('{"format":"edge-graph/1","revision":17');
    for (const kind of ["vertices", "edges"]) {
      hash.update(kind === "vertices" ? "[" : ",[");
      await out.writeFile(',"' + kind + '":[');
      const count = kind === "vertices" ? vertices : edges;
      for (let n = 0; n < count; n += 128) {
        const parts = Array.from({ length: Math.min(128, count - n) }, (_, i) =>
          JSON.stringify(entity(kind, n + i)),
        );
        const text = (n ? "," : "") + parts.join(",");
        hash.update(text);
        await out.writeFile(text);
      }
      hash.update("]");
      await out.writeFile("]");
    }
    const sha256 = hash.update("]").digest("hex");
    await out.writeFile(',"sha256":"' + sha256 + '"}\n');
    return sha256;
  } finally {
    await out.close();
  }
}
async function worker(mode, file) {
  const call = client(process.env.GRAPH_URL, "boundary", process.env.GRAPH_KEY);
  const writes = [];
  const first = [];
  const result = await restoreFile(async (op, args) => {
    const r = await call(op, args);
    if (op === "transact") {
      writes.push(args.ifRevision);
      if (r.revision <= 2) first.push(structuredClone(args));
      if (mode === "interrupt" && r.revision === 4096)
        assert.deepEqual(await call("transactionStatus", first[0]), {
          state: "committed",
          revision: 1,
        });
      if (r.revision === 2) process.send({ first });
      if (mode === "interrupt" && args.ifRevision === 4096) process.kill(process.pid, "SIGKILL");
    }
    return r;
  }, file);
  process.send({ result, writes, peakMiB: process.resourceUsage().maxRSS / 1024 });
}
async function run() {
  const dir = await mkdtemp(join(tmpdir(), "graph-release-")),
    file = join(dir, "fleet.json"),
    token = randomUUID();
  const bundle = await readFile(".cloudflare/output/v1/workers/default/bundle/index.js", "utf8");
  const mf = new Miniflare(
    convertV4MiniflareOptions({
      modules: true,
      script: bundle,
      compatibilityDate: "2026-12-01",
      bindings: { OWNER_KEY: token },
      durableObjects: { GRAPHS: { className: "Graph", useSQLite: true } },
    }),
  );
  try {
    const sha = await fixture(file),
      url = (await mf.ready).origin,
      call = client(url, "boundary", token);
    const start = Date.now();
    for (const mode of ["interrupt", "finish"]) {
      const child = fork(new URL(import.meta.url), [mode, file], {
        env: { ...process.env, GRAPH_URL: url, GRAPH_KEY: token },
        stdio: ["ignore", "inherit", "inherit", "ipc"],
      });
      let report;
      child.on("message", (m) => {
        report = m;
      });
      const [code, signal] = await once(child, "exit");
      if (mode === "interrupt") {
        assert.equal(signal, "SIGKILL");
        assert.equal((await call("stats", {})).revision, 4097);
        // Receipt pruning must expire exactly the oldest commit.
        assert.deepEqual(await call("transactionStatus", report.first[0]), { state: "unknown" });
        assert.deepEqual(await call("transactionStatus", report.first[1]), {
          state: "committed",
          revision: 2,
        });
      } else {
        assert.equal(code, 0);
        assert.deepEqual(report.writes, [4096, 4097]);
        assert.deepEqual(report.result, { sha256: sha, vertices, edges, revision: 4098 });
        const found = await call("find", { property: "region", value: "west", label: "Service" });
        assert.equal(found.items[0].id, "v000000");
        const rev = await call("neighbors", {
          id: "v000001",
          direction: "in",
          type: "CALLS",
          peer: "v000000",
        });
        assert.equal(rev.items.length, 16);
        console.log(
          JSON.stringify({ ...report, sha256: sha, elapsedMs: Date.now() - start, indexChecks: 2 }),
        );
      }
    }
  } finally {
    await mf.dispose();
    await rm(dir, { recursive: true, force: true });
  }
}
if (process.argv[2]) await worker(process.argv[2], process.argv[3]);
else await run();
