import { bindings, defineConfig, exports } from "cf/config";
export default defineConfig({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  worker: {
    name: "edge-graph-db-rpc-verification",
    entrypoint: "./consumer.ts",
    workersDev: false,
    previewUrls: false,
    compatibilityDate: "2026-12-01",
    observability: { enabled: true },
    exports: { Verify: exports.workflow({ name: "edge-graph-rpc-verification" }) },
    env: {
      DB: bindings.worker({ worker: process.env.RPC_TARGET || "edge-graph-db-staging" }),
      GRAPH_KEY: bindings.secret(),
      BENCH_KEY: bindings.secret(),
      BENCH_GRAPH: bindings.text(process.env.BENCH_GRAPH || "benchmark"),
      GRAPH_ID: bindings.text(process.env.RPC_GRAPH_ID || "rpc-verification"),
    },
  },
});
