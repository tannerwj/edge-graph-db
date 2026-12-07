const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const process = require("node:process");

const scratch = path.resolve(process.argv[2]);
const load = createRequire(path.join(scratch, "package.json"));
const { buildSync } = load("esbuild");
const { Miniflare } = load("miniflare");
const worker = path.resolve(path.dirname(process.argv[1]), "worker.ts");
const { outputFiles } = buildSync({
  entryPoints: [worker],
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  external: ["cloudflare:workers"],
  nodePaths: [path.join(scratch, "node_modules")],
});

const limits = { point: 1, degree20: 20, hub: 50, bfs: 41 };
const warmups = 10;
const samples = 100;
const cases = Object.keys(limits).flatMap((task) =>
  (task === "bfs" ? ["edge", "divinci"] : ["bare", "edge", "divinci"]).map((engine) => ({
    key: engine + "/" + task,
    expected: Array.from(
      { length: limits[task] },
      (_, i) => "v" + String(i + (task === "degree20" ? 1 : 0)).padStart(4, "0"),
    ),
    times: [],
    rows: new Set(),
  })),
);

async function run() {
  const runtime = new Miniflare({
    cf: false,
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2026-03-01",
    durableObjects: { DB: { className: "Probe", useSQLite: true } },
  });
  try {
    for (let iteration = 0; iteration < warmups + samples; iteration++) {
      for (let offset = 0; offset < cases.length; offset++) {
        const current = cases[(iteration + offset) % cases.length];
        const start = performance.now();
        const response = await runtime.dispatchFetch("http://local.test/" + current.key);
        if (!response.ok) throw new Error(await response.text());
        const { ids, rows } = await response.json();
        const ms = performance.now() - start;
        assert.deepEqual(ids, current.expected, current.key);
        if (iteration >= warmups) {
          current.times.push(ms);
          current.rows.add(rows);
        }
      }
    }
    const result = Object.fromEntries(
      cases.map(({ key, times, rows }) => {
        times.sort((a, b) => a - b);
        return [
          key,
          {
            samples,
            rowsRead: [...rows],
            p50Ms: +times[49].toFixed(3),
            p95Ms: +times[94].toFixed(3),
          },
        ];
      }),
    );
    console.log(JSON.stringify(result, null, 2));
  } finally {
    await runtime.dispose();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
