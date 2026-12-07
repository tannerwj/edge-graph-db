const { Miniflare } = require("miniflare");
const path = require("node:path");

async function run() {
  const runtime = new Miniflare({
    cf: false,
    modules: true,
    scriptPath: path.join(__dirname, "adjacency-worker.mjs"),
    compatibilityDate: "2026-03-01",
    durableObjects: { GRAPH: { className: "AdjacencyProbe", useSQLite: true } }
  });
  try {
    const response = await runtime.dispatchFetch("http://local.test/");
    if (!response.ok) throw new Error(await response.text());
    console.log(await response.json());
  } finally {
    await runtime.dispose();
  }
}

run().catch(error => {
  console.error(error);
  process.exitCode = 1;
});
