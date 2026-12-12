import { spawnSync } from "node:child_process";
import { lstatSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";

const args = process.argv.slice(2);
const dryRun = args.at(-1) === "--dry-run" || process.env.npm_config_dry_run === "true";
if (!args.length && !dryRun && process.env.WORKERS_CI === "1") {
  const result = spawnSync("node_modules/.bin/wrangler", ["deploy"], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}
if (args.at(-1) === "--dry-run") args.pop();
const stage = args[0] ?? "staging";
if (args.length > 1 || !["staging", "production"].includes(stage))
  throw Error("Usage: npm run deploy -- [staging|production] [--dry-run]");
const { accountId } = JSON.parse(readFileSync(".local/account.json", "utf8"));
if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_ACCOUNT_ID !== accountId)
  throw Error("Environment conflicts with the pinned account.");
const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId };
function run(binary, commandArgs, capture = false) {
  const result = spawnSync(binary, commandArgs, {
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.status !== 0) throw Error(binary + " " + commandArgs[0] + " failed.");
  return result.stdout;
}
// Source archives have no index. Check parent repositories and linked worktrees too.
function inCheckout() {
  if (env.GIT_DIR) return true;
  for (let dir = process.cwd(); ; dir = dirname(dir)) {
    if (lstatSync(join(dir, ".git"), { throwIfNoEntry: false })) return true;
    if (dirname(dir) === dir) return false;
  }
}
if (inCheckout() && run("git", ["ls-files", "--", ".local", ".dev.vars"], true).trim())
  throw Error("Private configuration must not be tracked.");
const secretsFile = ".local/" + stage + ".json";
const stageSecrets = JSON.parse(readFileSync(secretsFile, "utf8"));
if (typeof stageSecrets.OWNER_KEY !== "string" || stageSecrets.OWNER_KEY.length < 32)
  throw Error("Owner key is missing or too short.");
if (
  "GRANT_SIGNING_KEY" in stageSecrets &&
  (typeof stageSecrets.GRANT_SIGNING_KEY !== "string" || stageSecrets.GRANT_SIGNING_KEY.length < 32)
)
  throw Error("Grant signing key is too short.");
env.GRAPH_SEPARATE_SIGNING_KEY = stageSecrets.GRANT_SIGNING_KEY ? "1" : "0";
const cf = "node_modules/.bin/cf";
const identity = JSON.parse(run(cf, ["auth", "whoami"], true));
if (!identity.accounts?.some((a) => a.id === accountId))
  throw Error("Credential cannot access the pinned account.");
const name = (env.GRAPH_WORKER_NAME || "edge-graph-db") + (stage === "staging" ? "-staging" : "");
run("npm", ["run", "typecheck"]);
run("npm", ["run", "gates"]);
run("npm", ["run", "secrets"]);
const options = ["--mode", stage, "--secrets-file", secretsFile];
run(cf, ["deploy", "--dry-run", ...options]);
const built = JSON.parse(
  readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8"),
);
if (
  built.name !== name ||
  built.exports?.Graph?.storage !== "sqlite" ||
  built.env?.GRAPHS?.worker !== name
)
  throw Error("Unexpected Worker or storage binding.");
if (dryRun) console.log("Validated " + name + " and its SQLite binding. No upload performed.");
else run(cf, ["deploy", "--prebuilt", ...options]);
