import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import process from "node:process";
import { setTimeout as wait } from "node:timers/promises";
const [prefix, mode, perRegion] = process.argv.slice(2);
assert.match(prefix ?? "", /^[a-z][a-z0-9-]{0,60}$/);
const rate = Number(perRegion);
assert.ok(
  (mode === "soak" && perRegion === undefined) || (mode === "pulse" && [10, 30, 90].includes(rate)),
  "Choose soak or pulse 10|30|90.",
);
const worker = process.env.DRILL_WORKER,
  bucket = process.env.DRILL_BUCKET,
  graph = process.env.DRILL_GRAPH;
const built = JSON.parse(
  readFileSync("research/release/.cloudflare/output/v1/workers/default/worker.config.json", "utf8"),
);
assert.ok(worker && bucket && graph);
assert.equal(built.name, worker);
assert.equal(built.workersDev, false);
assert.equal(built.env.ARCHIVES.name, bucket);
assert.equal(built.env.GRAPH_ID.value, graph);
assert.match(built.env.GRAPH_DB.worker, /-staging$/);
const account = JSON.parse(readFileSync(".local/account.json", "utf8")).accountId;
assert.equal(
  process.env.CLOUDFLARE_ACCOUNT_ID,
  account,
  "Activate the verified account before starting a campaign.",
);
const regions = ["wnam", "weur", "apac"];
const prior = new Map();
function cf(args) {
  return JSON.parse(
    execFileSync("node_modules/.bin/cf", ["workflows", "instances", ...args], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    }),
  );
}
if (mode === "soak") {
  await scheduleDay();
} else {
  for (const region of regions) {
    try {
      const found = cf(["get", prefix + "-" + region, "--workflow-name", worker]);
      assert.equal(found.params.region, region);
      assert.equal(found.params.rate, rate);
      assert.ok(!found.params.short);
      prior.set(region, found);
    } catch (e) {
      if (!e.stderr?.includes("404 Not Found")) throw e;
    }
  }
  const startAt = prior.values().next().value?.params.startAt ?? Date.now() + 25000;
  for (const region of regions) {
    const id = prefix + "-" + region;
    if (prior.has(region)) {
      console.log(JSON.stringify({ id, status: prior.get(region).status }));
      continue;
    }
    if (Date.now() >= startAt)
      throw Error("Pulse start passed. Use a fresh prefix after this wave finishes.");
    const params = { region, rate, startAt };
    const result = cf([
      "create",
      worker,
      "--body",
      JSON.stringify({ instance_id: id, location_hint: region, params }),
    ]);
    console.log(
      JSON.stringify({ id: result.id, status: result.status, version: result.version_id }),
    );
  }
}

async function scheduleDay() {
  const dir = ".local/release-study",
    path = dir + "/" + prefix + "-schedule.json";
  mkdirSync(dir, { recursive: true, mode: 0o700 });
  let plan;
  try {
    plan = JSON.parse(readFileSync(path, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
    const startAt = Math.ceil((Date.now() + 120000) / 60000) * 60000;
    plan = { prefix, worker, bucket, graph, account, startAt, hoursSubmitted: [] };
    writeFileSync(path, JSON.stringify(plan), { flag: "wx", mode: 0o600 });
  }
  assert.deepEqual(
    [plan.prefix, plan.worker, plan.bucket, plan.graph, plan.account],
    [prefix, worker, bucket, graph, account],
  );
  for (let hour = 0; hour < 24; hour++) {
    if (plan.hoursSubmitted.includes(hour)) continue;
    const batch = [];
    for (let i = hour * 12; i < (hour + 1) * 12; i++)
      for (const region of regions) {
        batch.push({
          instance_id: prefix + "-" + region + "-" + String(i).padStart(3, "0"),
          location_hint: region,
          params: { campaign: prefix, startAt: plan.startAt, windowIndex: i, region },
        });
      }
    submit(batch, plan.startAt + hour * 3600000);
    plan.hoursSubmitted.push(hour);
    writeFileSync(path + ".tmp", JSON.stringify(plan), { mode: 0o600 });
    renameSync(path + ".tmp", path);
    await wait(500);
  }
  console.log(
    JSON.stringify({
      prefix,
      start: new Date(plan.startAt).toISOString(),
      windowsPerRegion: 288,
      regions: regions.length,
    }),
  );
}
function submit(batch, firstDeadline) {
  if (Date.now() < firstDeadline) {
    try {
      const rows = cf(["batch", "create", worker, "--body", JSON.stringify(batch)]);
      assert.deepEqual(
        rows.map((x) => x.id).sort((a, b) => a.localeCompare(b)),
        batch.map((x) => x.instance_id).sort((a, b) => a.localeCompare(b)),
      );
      return;
    } catch {
    }
  }
  for (const spec of batch) {
    let existing;
    try {
      existing = cf(["get", spec.instance_id, "--workflow-name", worker]);
    } catch (e) {
      if (!e.stderr?.includes("404 Not Found")) throw e;
    }
    if (existing) assert.deepEqual(existing.params, spec.params);
    else {
      const due = spec.params.startAt + spec.params.windowIndex * 300000;
      assert.ok(Date.now() < due, "Unscheduled window deadline has passed: " + spec.instance_id);
      const created = cf(["create", worker, "--body", JSON.stringify(spec)]);
      assert.equal(created.id, spec.instance_id);
    }
  }
}
