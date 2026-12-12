import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import test from "node:test";
import { promisify } from "node:util";

const exec = promisify(execFile);
const json = async (file) => JSON.parse(await readFile(file, "utf8"));

await test("both Worker packages and lockfiles report one release version", async () => {
  const { version } = await json("package.json");
  assert.ok(version);
  for (const folder of [".", "ops/mcp"]) {
    const lock = await json(join(folder, "package-lock.json"));
    assert.equal((await json(join(folder, "package.json"))).version, version);
    assert.equal(lock.version, version);
    assert.equal(lock.packages[""].version, version);
  }
});

async function installation(t) {
  const cwd = await mkdtemp(join(tmpdir(), "edge-distribution-"));
  t.after(() => rm(cwd, { recursive: true, force: true }));
  const run = (command, args, environment = {}) =>
    exec(command, args, {
      cwd,
      env: { PATH: process.env.PATH, HOME: cwd, GIT_CEILING_DIRECTORIES: tmpdir(), ...environment },
    });
  const deploy = (...args) => run(process.execPath, [resolve("scripts/deploy.mjs"), ...args]);
  await mkdir(join(cwd, ".local"));
  await writeFile(join(cwd, ".local/account.json"), JSON.stringify({ accountId: "test" }));
  await writeFile(join(cwd, ".local/staging.json"), JSON.stringify({ OWNER_KEY: "x".repeat(32) }));
  await writeFile(
    join(cwd, "package.json"),
    JSON.stringify({
      scripts: { typecheck: "node -v", gates: "node -v", secrets: "node -v" },
    }),
  );
  // Only a local fixture can receive deployment commands from this process.
  await mkdir(join(cwd, "node_modules/.bin"), { recursive: true });
  await writeFile(
    join(cwd, "node_modules/.bin/cf"),
    `#!/usr/bin/env node
const fs = require("node:fs");
if (process.argv[2] === "auth") {
  console.log(JSON.stringify({ accounts: [{ id: "test" }] }));
} else {
  fs.appendFileSync("calls", process.argv.slice(2).join(" ") + "\\n");
  const dir = ".cloudflare/output/v1/workers/default";
  fs.mkdirSync(dir, { recursive: true });
  const name = "edge-graph-db-staging";
  fs.writeFileSync(dir + "/worker.config.json", JSON.stringify({
    name, exports: { Graph: { storage: "sqlite" } }, env: { GRAPHS: { worker: name } }
  }));
}
`,
    { mode: 0o700 },
  );
  return { cwd, run, deploy };
}

await test("a source download can validate a deployment without uploading it", async (t) => {
  const { cwd, deploy } = await installation(t);
  await deploy("staging", "--dry-run");
  await assert.rejects(deploy("staging", "--dryrun"), /Usage/);
  assert.equal(
    await readFile(join(cwd, "calls"), "utf8"),
    "deploy --dry-run --mode staging --secrets-file .local/staging.json\n",
  );
});

await test("npm dry-run mode never uploads or enters the button deployment", async (t) => {
  const { cwd, run } = await installation(t);
  await run(process.execPath, [resolve("scripts/deploy.mjs")], {
    npm_config_dry_run: "true",
    WORKERS_CI: "1",
  });
  assert.equal(
    await readFile(join(cwd, "calls"), "utf8"),
    "deploy --dry-run --mode staging --secrets-file .local/staging.json\n",
  );
});

await test("deploy refuses tracked credentials before building", async (t) => {
  const { cwd, run, deploy } = await installation(t);
  await run("git", ["init", "-b", "master"]);
  await run("git", ["add", ".local/account.json"]);
  await assert.rejects(deploy("staging", "--dry-run"), /Private configuration/);
  await assert.rejects(readFile(join(cwd, "calls")), { code: "ENOENT" });
});
