const assert = require("node:assert/strict");
const { createRequire } = require("node:module");
const path = require("node:path");
const { performance } = require("node:perf_hooks");
const process = require("node:process");
const scratch = path.resolve(process.argv[2]);
const load = createRequire(path.join(scratch, "package.json"));
const { Miniflare } = load("miniflare");
const { outputFiles } = load("esbuild").buildSync({
  entryPoints: [path.join(path.dirname(process.argv[1]), "million.ts")],
  bundle: true,
  write: false,
  format: "esm",
  platform: "neutral",
  external: ["cloudflare:workers"],
});
async function run() {
  const mf = new Miniflare({
    cf: false,
    modules: true,
    script: outputFiles[0].text,
    compatibilityDate: "2026-03-01",
    durableObjects: { DB: { className: "Million", useSQLite: true } },
  });
  async function dispatch(route) {
    const r = await mf.dispatchFetch("http://local.test/" + route);
    if (!r.ok) throw Error(await r.text());
    return r.json();
  }
  try {
    const stats = await dispatch("seed");
    assert.equal(stats.vertices, 1000);
    assert.equal(stats.edges, 1_000_000);
    const cases = [
      "distinct/batched",
      "distinct/join",
      "parallel/batched",
      "parallel/join",
      "distinct/in",
      "parallel/in",
      "distinct/pair",
      "parallel/pair",
    ];
    const samples = Object.fromEntries(cases.map((k) => [k, { times: [], rows: new Set() }]));
    for (let round = 0; round < 110; round++) {
      for (let offset = 0; offset < cases.length; offset++) {
        const key = cases[(round + offset) % cases.length];
        const start = performance.now();
        const result = await dispatch(key);
        const elapsed = performance.now() - start;
        const distinct = key.startsWith("distinct");
        const pair = key.endsWith("/pair");
        const expected = pair
          ? distinct
            ? ["v0000.v0999"]
            : []
          : Array.from({ length: 50 }, (_, i) => "v" + String(distinct ? i : 0).padStart(4, "0"));
        assert.deepEqual(result.ids, expected);
        assert.equal(result.more, !pair);
        if (round >= 10) {
          samples[key].times.push(elapsed);
          samples[key].rows.add(result.rows);
        }
      }
    }
    const results = Object.fromEntries(
      Object.entries(samples).map(([k, { times, rows }]) => {
        times.sort((a, b) => a - b);
        return [
          k,
          {
            samples: times.length,
            rows: [...rows],
            p50Ms: +times[49].toFixed(3),
            p95Ms: +times[94].toFixed(3),
          },
        ];
      }),
    );
    console.log(JSON.stringify({ stats, results }, null, 2));
  } finally {
    await mf.dispose();
  }
}
run().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
