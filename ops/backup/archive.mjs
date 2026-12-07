import { createHash } from "node:crypto";
const enc = new TextEncoder();
async function sink(upload) {
  const slab = new Uint8Array(5 * 1024 * 1024),
    parts = [];
  let used = 0;
  async function flush() {
    parts.push(await upload.uploadPart(parts.length + 1, slab.subarray(0, used)));
    used = 0;
  }
  return {
    async write(text) {
      const bytes = enc.encode(text);
      let offset = 0;
      while (offset < bytes.length) {
        const n = Math.min(slab.length - used, bytes.length - offset);
        slab.set(bytes.subarray(offset, offset + n), used);
        used += n;
        offset += n;
        if (used === slab.length) await flush();
      }
    },
    async finish() {
      if (used) await flush();
      await upload.complete(parts);
    },
  };
}
async function writeArrays(call, head, id, out, hash) {
  for (const kind of ["vertices", "edges"]) {
    let after,
      count = 0;
    hash.update(kind === "vertices" ? "[" : ",[");
    await out.write(',"' + kind + '":[');
    do {
      const page = await call("backupPage", {
        id,
        revision: head.revision,
        kind,
        ...(after === undefined ? {} : { after }),
        limit: 1024,
      });
      if (page.items.length) {
        const text = (count ? "," : "") + JSON.stringify(page.items).slice(1, -1);
        hash.update(text);
        await out.write(text);
        count += page.items.length;
      }
      after = page.next;
    } while (after !== null);
    if (count !== head[kind]) throw Error("Archive count mismatch");
    hash.update("]");
    await out.write("]");
  }
}
export async function archive(call, bucket, id, key) {
  const head = await call("beginBackup", { id });
  try {
    const upload = await bucket.createMultipartUpload(key, {
      httpMetadata: { contentType: "application/json" },
    });
    try {
      const out = await sink(upload),
        hash = createHash("sha256").update("[");
      await out.write('{"format":"edge-graph/1","revision":' + head.revision);
      await writeArrays(call, head, id, out, hash);
      const sha256 = hash.update("]").digest("hex");
      await out.write(',"sha256":"' + sha256 + '"}\n');
      await out.finish();
      return {
        key,
        sha256,
        revision: head.revision,
        vertices: head.vertices,
        edges: head.edges,
        snapshotTime: head.expiresAt - 3600000,
      };
    } catch (e) {
      await upload.abort();
      throw e;
    }
  } finally {
    await call("endBackup", { id });
  }
}
