import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import test from "node:test";
import { hosted } from "./verify-runtime.mjs";

await test("staging credentials stay with their expected Workers and builds", async (t) => {
  const dir = await mkdtemp(tmpdir() + "/edge-graph-tests-");
  t.after(() => rm(dir, { recursive: true, force: true }));
  async function file(name, data) {
    const path = dir + "/" + name + ".json";
    await writeFile(path, JSON.stringify(data));
    return path;
  }
  const dbUrl = "https://database-staging.example.org";
  const mcpUrl = "https://gateway-staging.example.org/mcp";
  const config = {
    dbUrl,
    mcpUrl,
    graph: "inventory",
    ownerFile: await file("owner", { OWNER_KEY: "placeholder" }),
    dbAccess: await file("access", {
      domain: new URL(dbUrl).hostname,
      token: { client_id: "test", client_secret: "placeholder" },
    }),
    dbDeployment: "database-build",
    mcpDeployment: "gateway-build",
  };
  const connect = async (override = {}) => hosted(await file("config", { ...config, ...override }));
  const requests = t.mock.method(globalThis, "fetch", async (url, init) => {
    assert.equal(init.redirect, "error");
    if (String(url) === dbUrl + "/health")
      return Response.json({ ready: true, deployment: "database-build" });
    assert.equal(String(url), mcpUrl);
    return new Response(null, { headers: { "X-Edge-Graph-MCP-Version": "gateway-build" } });
  });
  for (const override of [
    { dbUrl: "http://database-staging.example.org" },
    { mcpUrl: "https://gateway.example.org/mcp" },
    { mcpUrl: mcpUrl + "?test" },
    { mcpUrl: dbUrl + "/mcp" },
    { mcpAccess: config.dbAccess },
    { graph: "../another" },
  ])
    await assert.rejects(connect(override));
  assert.equal(requests.mock.callCount(), 0);
  await assert.rejects(connect({ dbDeployment: "other" }), /database deployment/);
  const old = await connect({ mcpDeployment: "other" });
  await assert.rejects(old.mcpFetch(mcpUrl), /MCP deployment/);
  const env = await connect();
  assert.throws(() => env.dbFetch("//example.org"), /origin/);
  await assert.rejects(env.mcpFetch(dbUrl), /endpoint/);
  assert.ok((await env.mcpFetch(env.mcpUrl)).ok);
});
