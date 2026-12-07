import { archive } from "./archive.mjs";
async function publishLatest(bucket, key, receipt) {
  for (let i = 0; i < 5; i++) {
    const previous = await bucket.get(key);
    if (previous && (await previous.json()).snapshotTime >= receipt.snapshotTime) return;
    const onlyIf = previous ? { etagMatches: previous.etag } : { etagDoesNotMatch: "*" };
    if (
      await bucket.put(key, JSON.stringify(receipt), {
        onlyIf,
        httpMetadata: { contentType: "application/json" },
      })
    )
      return;
  }
  throw Error("Concurrent backup receipt publication");
}
export default {
  async scheduled(event, env) {
    const id = "scheduled-" + event.scheduledTime + "-" + crypto.randomUUID();
    const call = async (op, args) => {
      const r = await env.DB.execute(env.GRAPH, op, args, env.GRAPH_KEY);
      if (!r.ok)
        throw Error("Scheduled backup " + op + " returned " + r.status + " " + r.error.code);
      return r.result;
    };
    const result = await archive(call, env.ARCHIVES, id, env.GRAPH + "/archives/" + id + ".json");
    const receipt = { ...result, graph: env.GRAPH, published: Date.now() };
    await publishLatest(env.ARCHIVES, env.GRAPH + "/latest.json", receipt);
    console.log("backup_published", result.revision, result.vertices, result.edges);
  },
  fetch() {
    return new Response(null, { status: 404 });
  },
};
