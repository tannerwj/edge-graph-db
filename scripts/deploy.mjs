import { spawnSync } from "node:child_process";
import { readFileSync } from "node:fs";
if (!process.argv[2] && process.env.WORKERS_CI === "1") {
  const result = spawnSync("node_modules/.bin/wrangler", ["deploy"], { stdio: "inherit" });
  process.exit(result.status ?? 1);
}
const stage = process.argv[2] ?? "staging";
if (!["staging", "production"].includes(stage)) throw Error("Choose staging or production.");
const { accountId } = JSON.parse(readFileSync(".local/account.json", "utf8"));
if (process.env.CLOUDFLARE_ACCOUNT_ID && process.env.CLOUDFLARE_ACCOUNT_ID !== accountId)
  throw Error("Environment conflicts with the pinned account.");
const env = { ...process.env, CLOUDFLARE_ACCOUNT_ID: accountId };
function run(binary, args, capture = false) {
  const result = spawnSync(binary, args, {
    env,
    encoding: "utf8",
    stdio: capture ? ["ignore", "pipe", "inherit"] : "inherit",
  });
  if (result.status !== 0) throw Error(binary + " " + args[0] + " failed.");
  return result.stdout;
}
const stageSecrets = JSON.parse(readFileSync(".local/" + stage + ".json", "utf8"));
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
if (run("git", ["ls-files", "--", ".local", ".dev.vars"], true).trim())
  throw Error("Private configuration must not be tracked.");
run("npm", ["run", "typecheck"]);
run("npm", ["run", "gates"]);
run("npm", ["run", "secrets"]);
const args = ["--mode", stage, "--secrets-file", ".local/" + stage + ".json"];
run(cf, ["deploy", "--dry-run", ...args]);
const built = JSON.parse(
  readFileSync(".cloudflare/output/v1/workers/default/worker.config.json", "utf8"),
);
if (
  built.name !== name ||
  built.exports?.Graph?.storage !== "sqlite" ||
  built.env?.GRAPHS?.worker !== name
)
  throw Error("Unexpected Worker or storage binding.");
run(cf, ["deploy", "--prebuilt", ...args]);
