import { accessHeaders } from "../../scripts/access.mjs";
import { randomUUID } from "node:crypto";
import { readFile } from "node:fs/promises";
import { Miniflare, convertV4MiniflareOptions } from "miniflare";

const read = (path) => readFile(path, "utf8");
const json = async (path) => JSON.parse(await read(path));
export async function local() {
  const bundle = ".cloudflare/output/v1/workers/default/bundle/index.js";
  const owner = randomUUID();
  const gateway = await read(new URL(bundle, import.meta.url));
  const runtime = new Miniflare(
    convertV4MiniflareOptions({
      workers: [
        {
          name: "mcp",
          modules: true,
          script: gateway,
          compatibilityDate: "2026-12-07",
          compatibilityFlags: ["nodejs_compat"],
          serviceBindings: { DB: "database" },
          bindings: {
            GRAPH: "inventory",
            GUIDE: "Production inventory",
            MCP_WRITES: "1",
            PREVIEW_SECRET: randomUUID(),
          },
        },
        {
          name: "readonly",
          modules: true,
          script: gateway,
          compatibilityDate: "2026-12-07",
          compatibilityFlags: ["nodejs_compat"],
          serviceBindings: { DB: "database" },
          bindings: { GRAPH: "inventory", MCP_WRITES: "0", PREVIEW_SECRET: randomUUID() },
        },
        {
          name: "database",
          modules: true,
          script: await read(new URL("../../" + bundle, import.meta.url)),
          compatibilityDate: "2026-12-01",
          bindings: { OWNER_KEY: owner, GRANT_SIGNING_KEY: randomUUID() },
          durableObjects: { GRAPHS: { className: "Graph", useSQLite: true } },
        },
      ],
    }),
  );
  try {
    const database = await runtime.getWorker("database"),
      readonly = await runtime.getWorker("readonly");
    return {
      graph: "inventory",
      owner,
      dbFetch: (path, init) => database.fetch("https://db.local" + path, init),
      readonlyFetch: (url, init) => readonly.fetch(url.toString(), init),
      mcpUrl: new URL("/mcp", await runtime.ready),
      mcpHeaders: {},
      close: () => runtime.dispose(),
    };
  } catch (error) {
    await runtime.dispose();
    throw error;
  }
}
function stagingUrl(value, path) {
  const url = new URL(value);
  if (
    url.protocol !== "https:" ||
    !url.hostname.split(".")[0].endsWith("-staging") ||
    url.href !== url.origin + path
  )
    throw Error("Hosted verification requires a dedicated HTTPS staging Worker.");
  return url;
}

export async function hosted(configFile) {
  const config = await json(configFile);
  const { graph, ownerFile, dbAccess, mcpAccess, dbDeployment, mcpDeployment } = config;
  const dbUrl = stagingUrl(config.dbUrl, "/");
  const mcpUrl = stagingUrl(config.mcpUrl, "/mcp");
  if (dbUrl.hostname === mcpUrl.hostname) throw Error("Use separate staging Workers.");
  if (typeof graph !== "string" || !/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/.test(graph))
    throw Error("Invalid staging graph.");
  const dbHeaders = accessHeaders(dbUrl, dbAccess ?? null);
  const mcpHeaders = accessHeaders(mcpUrl, mcpAccess ?? null);

  function dbFetch(path, init) {
    const url = new URL(path, dbUrl);
    if (url.origin !== dbUrl.origin) throw Error("Database origin changed.");
    return fetch(url, {
      ...init,
      redirect: "error",
      headers: { ...init?.headers, ...dbHeaders },
    });
  }
  async function mcpFetch(url, init) {
    if (String(url) !== mcpUrl.href) throw Error("MCP endpoint changed.");
    const response = await fetch(url, { ...init, redirect: "error" });
    if (
      response.ok &&
      mcpDeployment &&
      response.headers.get("X-Edge-Graph-MCP-Version") !== mcpDeployment
    )
      throw Error("Unexpected MCP deployment.");
    return response;
  }
  if (dbDeployment) {
    const health = await (await dbFetch("/health")).json();
    if (!health.ready || health.deployment !== dbDeployment)
      throw Error("Unexpected database deployment.");
  }
  return {
    graph,
    owner: (await json(ownerFile)).OWNER_KEY,
    mcpUrl,
    mcpHeaders,
    mcpFetch,
    dbFetch,
    close: () => {},
  };
}
