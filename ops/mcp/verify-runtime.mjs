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
export async function hosted(configFile) {
  const { dbUrl, mcpUrl, graph, ownerFile, dbAccess, mcpAccess } = await json(configFile);
  if (
    !new URL(dbUrl).hostname.split(".")[0].endsWith("-staging") ||
    !new URL(mcpUrl).hostname.split(".")[0].endsWith("-staging")
  )
    throw Error("Hosted verification requires two dedicated staging Workers.");
  const access = async (file) => {
    if (!file) return {};
    const { token } = await json(file);
    return {
      "CF-Access-Client-Id": token.client_id,
      "CF-Access-Client-Secret": token.client_secret,
    };
  };
  const dbHeaders = await access(dbAccess);
  return {
    graph,
    owner: (await json(ownerFile)).OWNER_KEY,
    mcpUrl: new URL(mcpUrl),
    mcpHeaders: await access(mcpAccess),
    dbFetch: (path, init) =>
      fetch(new URL(path, dbUrl), {
        ...init,
        redirect: "error",
        headers: { ...init?.headers, ...dbHeaders },
      }),
    close: () => {},
  };
}
