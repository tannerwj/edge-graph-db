import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { checkReceipt } from "../scripts/check-backup.mjs";
import { restoreFile } from "../scripts/restore.mjs";
await test("malformed and damaged restore archives cause zero remote calls", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "invalid-restore-"));
  try {
    let calls = 0;
    for (const data of [
      '{"format":',
      JSON.stringify({ format: "edge-graph/1", edges: [], vertices: [], sha256: "a".repeat(64) }),
    ]) {
      const file = path.join(dir, "archive.json");
      await writeFile(file, data);
      await assert.rejects(
        restoreFile(() => {
          calls++;
          throw Error("unexpected call");
        }, file),
      );
      assert.equal(calls, 0);
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
await test("backup freshness uses the snapshot time and validates evidence before accepting it", () => {
  const now = 4_000_000,
    r = {
      graph: "g",
      key: "g/archives/one",
      sha256: "a".repeat(64),
      revision: 0,
      vertices: 2,
      edges: 1,
      snapshotTime: now - 60000,
      published: now,
    };
  assert.equal(checkReceipt(r, "g", 2, now).ageMinutes, 1);
  assert.throws(() => checkReceipt({ ...r, snapshotTime: now - 120001 }, "g", 2, now), /stale/);
  for (const input of [
    undefined,
    { ...r, graph: "other" },
    { ...r, sha256: "broken" },
    { ...r, key: "other/archives/one" },
    { ...r, published: 0 },
    { ...r, revision: -1 },
    { ...r, edges: null },
  ])
    assert.throws(() => checkReceipt(input, "g", 2, now));
});

await test("a migrated application grant must match the graph and the independent signing key", async () => {
  const { createHmac, randomUUID } = await import("node:crypto");
  const { verifyGrant } = await import("../scripts/check-grant.mjs");
  const graph = "tenant",
    root = randomUUID(),
    sign = randomUUID(),
    id = randomUUID();
  function issued(key) {
    return {
      id,
      token:
        "eg1." +
        id +
        "." +
        createHmac("sha256", key)
          .update("edge-graph/v1/" + graph + "/" + id)
          .digest("hex"),
    };
  }
  const stage = { OWNER_KEY: root, GRANT_SIGNING_KEY: sign };
  verifyGrant(stage, graph, issued(sign));
  assert.throws(() => verifyGrant(stage, graph, issued(root)));
  assert.throws(() => verifyGrant(stage, graph + "-other", issued(sign)));
  assert.throws(() =>
    verifyGrant({ OWNER_KEY: root, GRANT_SIGNING_KEY: root }, graph, issued(root)),
  );
});

await test("portable restores accept edges-first JSON and batch multilingual properties by UTF-8 bytes", async () => {
  const { createHash, randomUUID } = await import("node:crypto");
  const { base, testKey } = await import("./support.mjs");
  const { client } = await import("../scripts/graph.mjs");
  const dir = await mkdtemp(path.join(tmpdir(), "wide-restore-")),
    file = path.join(dir, "archive.json");
  const vertices = Array.from({ length: 80 }, (_, i) => ({
    id: "v" + String(i).padStart(3, "0"),
    labels: ["Service"],
    properties: { text: "界🙂".repeat(550) },
  }));
  const edges = [
    { id: "e0", from: "v000", type: "USES", to: "v079", properties: { label: "résumé" } },
  ];
  const sha256 = createHash("sha256")
    .update(JSON.stringify([vertices, edges]))
    .digest("hex");
  const api = client(base, "wide-restore-" + randomUUID(), testKey()),
    sizes = [];
  try {
    await writeFile(
      file,
      JSON.stringify({ edges, sha256, revision: 47, vertices, format: "edge-graph/1" }),
    );
    const result = await restoreFile(async (op, args) => {
      if (op === "transact") sizes.push(Buffer.byteLength(JSON.stringify(args)));
      return api(op, args);
    }, file);
    assert.equal(result.sha256, sha256);
    assert.equal(result.revision, 2);
    assert.equal(sizes.length, 2);
    assert.ok(sizes.every((n) => n < 256 * 1024));
    assert.equal(
      (await api("get", { id: "v079" })).item.properties.text,
      vertices[79].properties.text,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
    await api("transact", {
      requestId: "remove-fixture",
      operations: [
        { op: "deleteEdge", id: "e0" },
        ...vertices.map((v) => ({ op: "deleteVertex", id: v.id })),
      ],
    });
  }
});

await test("a fresh local installation signs grants with the configured application key", async (t) => {
  const { base } = await import("./support.mjs");
  if (new URL(base).hostname !== "localhost") return t.skip("local configuration test");
  const { readFile } = await import("node:fs/promises"),
    { client } = await import("../scripts/graph.mjs"),
    { verifyGrant } = await import("../scripts/check-grant.mjs");
  const stage = JSON.parse(await readFile(".local/local.json", "utf8"));
  if (!stage.GRANT_SIGNING_KEY) return t.skip("legacy owner-only installation");
  const graph = "local-sign-" + crypto.randomUUID(),
    api = client(base, graph, stage.OWNER_KEY),
    grant = await api("issueKey", { role: "read", name: "local-signing" });
  try {
    verifyGrant(stage, graph, grant);
  } finally {
    await api("revokeKey", { id: grant.id });
  }
});
