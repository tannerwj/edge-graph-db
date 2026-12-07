import { existsSync, readFileSync } from "node:fs";
import { bindings, defineConfig, exports } from "cf/config";

export default defineConfig(({ mode }) => {
  const base = process.env.GRAPH_WORKER_NAME || "edge-graph-db";
  const separateSigning =
    process.env.GRAPH_SEPARATE_SIGNING_KEY === "1" ||
    (mode === "development" &&
      existsSync(".dev.vars") &&
      /^GRANT_SIGNING_KEY=.+$/m.test(readFileSync(".dev.vars", "utf8")));
  const name = mode === "staging" ? base + "-staging" : base;
  return {
    accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
    worker: {
      name,
      entrypoint: "./src/index.ts",
      compatibilityDate: "2026-12-01",
      workersDev: true,
      previewUrls: false,
      assets: { runWorkerFirst: true },
      observability: { enabled: true, traces: { enabled: true, headSamplingRate: 0.1 } },
      exports: { Graph: exports.durableObject({ storage: "sqlite" }) },
      env: {
        GRAPHS: bindings.durableObject({ worker: name, exportName: "Graph" }),
        ASSETS: bindings.assets(),
        VERSION: bindings.versionMetadata(),
        ...(separateSigning ? { GRANT_SIGNING_KEY: bindings.secret() } : {}),
        OWNER_KEY: bindings.secret(),
      },
    },
  };
});
