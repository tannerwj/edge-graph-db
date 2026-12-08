import process from "node:process";
import { readFileSync } from "node:fs";
import { bindings, defineConfig } from "cf/config";

const { MCP_WORKER, GRAPH_WORKER, MCP_GRAPH, MCP_GUIDE_FILE, MCP_WRITES } = process.env;
if (!MCP_WORKER || !GRAPH_WORKER || !MCP_GRAPH || MCP_WORKER === GRAPH_WORKER)
  throw Error("Set MCP_WORKER, GRAPH_WORKER and MCP_GRAPH. Use two distinct Worker names.");
if (MCP_WRITES !== undefined && MCP_WRITES !== "0" && MCP_WRITES !== "1")
  throw Error("Set MCP_WRITES to 0 or 1.");
const guide = MCP_GUIDE_FILE ? readFileSync(MCP_GUIDE_FILE, "utf8") : "";
if (Buffer.byteLength(guide) > 8192) throw Error("Graph guide exceeds 8 KiB.");
export default defineConfig({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  worker: {
    name: MCP_WORKER,
    entrypoint: "./worker.ts",
    workersDev: true,
    previewUrls: false,
    compatibilityDate: "2026-12-07",
    compatibilityFlags: ["nodejs_compat"],
    observability: { enabled: true, traces: { enabled: true, headSamplingRate: 0.1 } },
    env: {
      DB: bindings.worker({ worker: GRAPH_WORKER }),
      GRAPH: bindings.text(MCP_GRAPH),
      MCP_WRITES: bindings.text(MCP_WRITES ?? "0"),
      GUIDE: bindings.text(guide),
      VERSION: bindings.versionMetadata(),
      ...(MCP_WRITES === "1" ? { PREVIEW_SECRET: bindings.secret() } : {}),
    },
  },
});
