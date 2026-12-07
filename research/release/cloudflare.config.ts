import { bindings, defineConfig, exports } from "cf/config";
import process from "node:process";
const name = process.env.DRILL_WORKER,
  graph = process.env.DRILL_GRAPH,
  bucket = process.env.DRILL_BUCKET;
if (!name || !graph || !bucket) throw Error("Set DRILL_WORKER, DRILL_GRAPH and DRILL_BUCKET.");
export default defineConfig({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  worker: {
    name,
    entrypoint: "./soak.mjs",
    workersDev: false,
    previewUrls: false,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    limits: { subrequests: 50000 },
    observability: { enabled: true },
    exports: { Campaign: exports.workflow({ name }) },
    env: {
      GRAPH_DB: bindings.worker({ worker: "edge-graph-db-staging" }),
      GRAPH_ID: bindings.text(graph),
      GRAPH_KEY: bindings.secret(),
      ARCHIVES: bindings.r2({ name: bucket }),
    },
  },
});
