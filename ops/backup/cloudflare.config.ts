import process from "node:process";
import { bindings, defineConfig, triggers } from "cf/config";
const name = process.env.BACKUP_WORKER,
  target = process.env.GRAPH_WORKER,
  graph = process.env.BACKUP_GRAPH,
  bucket = process.env.BACKUP_BUCKET;
if (!name || !target || !graph || !bucket)
  throw Error("Set BACKUP_WORKER, GRAPH_WORKER, BACKUP_GRAPH and BACKUP_BUCKET.");
export default defineConfig({
  accountId: process.env.CLOUDFLARE_ACCOUNT_ID,
  worker: {
    name,
    entrypoint: "./worker.mjs",
    workersDev: false,
    previewUrls: false,
    compatibilityDate: "2026-12-01",
    compatibilityFlags: ["nodejs_compat"],
    observability: { enabled: true },
    triggers: [triggers.scheduled({ schedule: process.env.BACKUP_CRON || "0 * * * *" })],
    env: {
      DB: bindings.worker({ worker: target }),
      GRAPH: bindings.text(graph),
      ARCHIVES: bindings.r2({ name: bucket }),
      GRAPH_KEY: bindings.secret(),
    },
  },
});
