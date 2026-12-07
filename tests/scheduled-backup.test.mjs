import assert from "node:assert/strict";
import test from "node:test";
import worker from "../ops/backup/worker.mjs";
function fixture() {
  const seen = [],
    puts = [],
    now = Date.now();
  const env = {
    GRAPH: "g",
    GRAPH_KEY: "scoped-test-credential",
    DB: {
      async execute(graph, op, args, key) {
        assert.equal(graph, "g");
        assert.equal(key, env.GRAPH_KEY);
        seen.push(op);
        if (op === "beginBackup")
          return {
            ok: true,
            result: { vertices: 0, edges: 0, revision: 4, expiresAt: now + 3600000 },
          };
        if (op === "backupPage") {
          assert.ok(!("after" in args));
          return { ok: true, result: { items: [], next: null } };
        }
        assert.equal(op, "endBackup");
        return { ok: true, result: {} };
      },
    },
    ARCHIVES: {
      async createMultipartUpload() {
        return {
          async uploadPart() {
            seen.push("upload");
            return { partNumber: 1, etag: "a" };
          },
          async complete() {
            seen.push("complete");
          },
          async abort() {
            seen.push("abort");
          },
        };
      },
      async get() {
        return null;
      },
      async put(key, value, options) {
        puts.push({ key, receipt: JSON.parse(value), options });
        return { etag: "b" };
      },
    },
  };
  return { env, seen, puts, now };
}
await test("a failed multipart upload releases the fixed backup and preserves the published receipt", async () => {
  const { env, seen, puts, now } = fixture();
  env.ARCHIVES.createMultipartUpload = async () => ({
    async uploadPart() {
      throw Error("upload failed");
    },
    async abort() {
      seen.push("abort");
    },
  });
  await assert.rejects(worker.scheduled({ scheduledTime: now }, env), /upload failed/);
  assert.deepEqual(seen, ["beginBackup", "backupPage", "backupPage", "abort", "endBackup"]);
  assert.equal(puts.length, 0);
});
await test("an older scheduled completion cannot replace a newer recovery point", async () => {
  const { env, seen, puts, now } = fixture();
  let gets = 0;
  env.ARCHIVES.get = async () =>
    ++gets === 1
      ? null
      : {
          etag: "latest",
          async json() {
            return { snapshotTime: now + 1 };
          },
        };
  env.ARCHIVES.put = async (key, value, options) => {
    puts.push({ key, value, options });
    return null;
  };
  await worker.scheduled({ scheduledTime: now }, env);
  assert.ok(seen.indexOf("complete") < seen.indexOf("endBackup"));
  assert.equal(gets, 2);
  assert.equal(puts.length, 1);
  assert.deepEqual(puts[0].options.onlyIf, { etagDoesNotMatch: "*" });
});
