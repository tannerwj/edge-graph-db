import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash, randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import process from "node:process";
import { promisify } from "node:util";
const exec = promisify(execFile);
const [prefix, mode] = process.argv.slice(2);
assert.match(prefix ?? "", /^[a-z][a-z0-9-]{0,60}$/);
assert.ok(mode === undefined || mode === "--final");
const final = mode === "--final",
  bucket = process.env.DRILL_BUCKET,
  worker = process.env.DRILL_WORKER;
assert.ok(bucket && worker);
const baseline = JSON.parse(
  await readFile(process.env.DRILL_ORACLE || ".local/release-study/dr.json", "utf8"),
);
function digest(entities) {
  return createHash("sha256").update(JSON.stringify(entities)).digest("hex");
}
assert.equal(baseline.sha256, digest([baseline.vertices, baseline.edges]));
function compareBusinessData(doc) {
  assert.equal(doc.vertices.length, baseline.vertices.length);
  assert.equal(digest(doc.edges), digest(baseline.edges), "Relationship data changed");
  for (let i = 0; i < doc.vertices.length; i++) {
    const v = doc.vertices[i],
      expected = baseline.vertices[i];
    const n = /^service-(\d{5})$/.exec(v.id);
    const marker = n && ((+n[1] >= 1 && +n[1] <= 3) || (+n[1] >= 100 && +n[1] < 612));
    if (marker && typeof v.properties.drill === "string") {
      assert.deepEqual(Object.keys(v.properties), ["drill"]);
      assert.deepEqual({ ...v, properties: expected.properties }, expected);
    } else assert.deepEqual(v, expected);
  }
}
const cache = ".local/release-study/verification-cache/";
await mkdir(cache, { recursive: true, mode: 0o700 });
async function cf(args, max = 3 * 1024 * 1024) {
  const { stdout } = await exec("node_modules/.bin/cf", args, { maxBuffer: max });
  return JSON.parse(stdout);
}
async function object(key) {
  return cf(["r2", "objects", "get", key, "--bucket-name", bucket], 96 * 1024 * 1024);
}
async function cached(key, read, keep = () => true) {
  if (final) return read();
  const path = cache + bucket + "-" + key.replaceAll("/", "_");
  try {
    return JSON.parse(await readFile(path, "utf8"));
  } catch (e) {
    if (e.code !== "ENOENT") throw e;
  }
  const value = await read();
  if (!keep(value)) return value;
  const temp = path + "." + randomUUID();
  await writeFile(temp, JSON.stringify(value), { mode: 0o600 });
  await rename(temp, path);
  return value;
}
async function verifyArchive(run, i) {
  const receiptKey = "receipts/" + run + "-" + i + ".json";
  const receipt = await cached(receiptKey, () => object(receiptKey));
  assert.equal(receipt.key, "archives/" + run + "-" + i + ".json");
  return cached(receipt.key + "." + baseline.sha256 + ".verified", async () => {
    const doc = await object(receipt.key);
    const archiveDigest = digest([doc.vertices, doc.edges]);
    assert.equal(archiveDigest, receipt.sha256);
    assert.equal(doc.sha256, archiveDigest);
    assert.equal(doc.format, "edge-graph/1");
    assert.equal(doc.revision, receipt.revision);
    assert.equal(doc.vertices.length, 30020);
    assert.equal(doc.edges.length, 172032);
    compareBusinessData(doc);
    return {
      revision: doc.revision,
      snapshotTime: receipt.snapshotTime,
      published: receipt.published,
      sha256: archiveDigest,
    };
  });
}
function checkFreshness(run, region, start, windows, backups) {
  const latest = windows.at(-1)?.end ?? start;
  assert.ok(Date.now() - latest < 600000, run + " has stopped publishing windows");
  if (region === "wnam")
    assert.ok(
      Date.now() - (backups.at(-1)?.snapshotTime ?? start) < 75 * 60000,
      "Stale hourly backup",
    );
}
function instance(id) {
  return cf(["workflows", "instances", "get", id, "--workflow-name", worker]);
}
async function slotStatus(run, region, start, i) {
  const id = run + "-" + String(i).padStart(3, "0");
  return cached(
    "instance-" + id + ".json",
    async () => {
      const m = await instance(id);
      assert.deepEqual(m.params, { campaign: prefix, startAt: start, windowIndex: i, region });
      assert.ok(!["errored", "terminated", "paused"].includes(m.status), id + " " + m.status);
      if (m.status === "complete") {
        assert.ok(m.success);
        assert.equal(m.output.total, 60);
        assert.equal(m.output.failures, 0);
      } else assert.ok(!final, id + " " + m.status);
      return { status: m.status, end: m.end };
    },
    (m) => m.status === "complete",
  );
}
async function campaignMeta(run, region) {
  let first;
  try {
    first = await instance(run + "-000");
  } catch (e) {
    if (!e.stderr?.includes("404 Not Found")) throw e;
    return instance(run);
  }
  const start = first.params.startAt;
  const latest = Math.min(287, Math.max(0, Math.floor((Date.now() - start) / 300000)));
  const { status, end } = await slotStatus(run, region, start, latest);
  const complete = latest === 287 && status === "complete";
  if (final) {
    assert.ok(complete);
    assert.ok(Date.parse(end) >= start + 86400000);
  }
  return {
    independent: true,
    start: new Date(start).toISOString(),
    status: complete ? "complete" : "running",
    end: complete ? end : null,
  };
}
async function verifySlotTiming(run, region, start, i, row) {
  const due = start + i * 300000;
  assert.equal(row.scheduledStart, due);
  assert.ok(row.start >= due && row.start - due < 5000, run + " missed window " + i);
  assert.ok(
    row.maxDispatchLagMs >= 0 && row.maxDispatchLagMs < 5000,
    run + " missed a dispatch in window " + i,
  );
  assert.ok(row.end >= due + 295000);
  await slotStatus(run, region, start, i);
}
async function loadWindows(run, region, start, independent) {
  const windows = [],
    backups = [];
  for (let i = 0; i < 288; i++) {
    const key = "metrics/" + run + "/" + String(i).padStart(3, "0") + ".json";
    let row;
    try {
      row = await cached(key, () => object(key));
    } catch (e) {
      if (!final && e.stderr?.includes("404 Not Found")) break;
      throw e;
    }
    assert.equal(row.offered, 60);
    assert.equal(row.ms.n, row.offered, run + " failed checks in window " + i);
    assert.deepEqual(row.errors, {}, run + " recorded errors in window " + i);
    const due = start + i * 300000;
    assert.ok(row.start >= due && row.start < due + 300000, run + " missed window " + i);
    if (independent) await verifySlotTiming(run, region, start, i, row);
    else assert.ok(row.end >= row.start + 295000, run + " incomplete sampling interval " + i);
    windows.push(row);
    if (region === "wnam" && i % 12 === 0) {
      try {
        backups.push(await verifyArchive(run, i));
      } catch (e) {
        if (final || !e.stderr?.includes("404 Not Found")) throw e;
      }
    }
  }
  return { windows, backups };
}
async function regionReport(region) {
  const run = prefix + "-" + region;
  const meta = await campaignMeta(run, region);
  const start = Date.parse(meta.start);
  assert.ok(Number.isFinite(start), run);
  if (final && !meta.independent) {
    assert.ok(meta.success && meta.status === "complete", run + " " + meta.status);
    assert.equal(meta.output.total, 17280);
    assert.equal(meta.output.failures, 0);
    assert.ok(meta.output.completed - meta.output.start >= 86400000);
  }
  const { windows, backups } = await loadWindows(run, region, start, meta.independent);
  for (let i = 1; i < backups.length; i++) {
    assert.ok(backups[i].revision > backups[i - 1].revision);
    assert.ok(backups[i].snapshotTime > backups[i - 1].snapshotTime);
  }
  const errors = windows.reduce((n, w) => n + w.offered - w.ms.n, 0);
  const widestBackupGapMs =
    backups.length > 1
      ? Math.max(...backups.slice(1).map((b, i) => b.snapshotTime - backups[i].snapshotTime))
      : null;
  assert.equal(errors, 0, run + " failed checks");
  assert.ok(!["errored", "terminated"].includes(meta.status), run + " " + meta.status);
  if (meta.status === "running") checkFreshness(run, region, start, windows, backups);
  if (final) {
    assert.equal(windows.length, 288);
    if (region === "wnam") {
      assert.equal(backups.length, 24);
      assert.ok(widestBackupGapMs < 75 * 60000);
    }
  }
  return {
    run,
    status: meta.status,
    start: meta.start,
    end: meta.end,
    egress: [...new Set(windows.map((w) => w.egress))],
    windows: windows.length,
    checks: windows.reduce((a, w) => a + w.ms.n, 0),
    errors,
    worstWindowP99Ms: windows.length ? Math.max(...windows.map((w) => w.ms.p99)) : null,
    worstWindowStartLagMs: windows.length
      ? Math.max(...windows.map((w, i) => w.start - start - i * 300000))
      : null,
    maxDispatchLagMs:
      meta.independent && windows.length
        ? Math.max(...windows.map((w) => w.maxDispatchLagMs))
        : null,
    archivesVerified: backups.length,
    widestBackupGapMs,
  };
}
console.log(JSON.stringify(await Promise.all(["wnam", "weur", "apac"].map(regionReport)), null, 2));
