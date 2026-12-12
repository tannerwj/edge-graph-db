import { once } from "node:events";
import { accessHeaders } from "./access.mjs";
import { readFile, writeFile } from "node:fs/promises";
import { createHash } from "node:crypto";
import { parseArgs } from "node:util";
import { pathToFileURL } from "node:url";

const hash = (value) => createHash("sha256").update(JSON.stringify(value)).digest("hex");
export function client(url, graph, token, observe) {
  const origin = new URL(url);
  if (
    origin.protocol !== "https:" &&
    !(origin.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(origin.hostname))
  )
    throw Error("Use HTTPS or loopback.");
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(graph)) throw Error("Invalid graph ID.");
  const access = accessHeaders(origin);
  return async (op, args) => {
    const res = await fetch(new URL("/v1/graphs/" + graph + "/" + encodeURIComponent(op), origin), {
      method: "POST",
      redirect: "error",
      headers: { ...access, "Content-Type": "application/json", Authorization: "Bearer " + token },
      body: JSON.stringify(args),
    });
    const value = await res.json();
    if (!value.ok) {
      const details = value.error.details ? "\n" + JSON.stringify(value.error.details) : "";
      throw Object.assign(Error(value.error.code + ": " + value.error.message + details), {
        status: res.status,
        code: value.error.code,
      });
    }
    observe?.(op, value.profile);
    return value.result;
  };
}
async function pages(call, op, revision) {
  const rows = [];
  let after;
  do {
    const page = await call(op, { revision, after, limit: 100 });
    rows.push(...page.items);
    after = page.next;
  } while (after !== null);
  return rows;
}
export async function snapshot(call) {
  const { revision, vertices, edges } = await call("stats", {});
  const [v, e] = await Promise.all([
    pages(call, "vertices", revision),
    pages(call, "edges", revision),
  ]);
  if (v.length !== vertices || e.length !== edges) throw Error("Snapshot count mismatch.");
  return { format: "edge-graph/1", revision, vertices: v, edges: e, sha256: hash([v, e]) };
}
export { restore } from "./restore.mjs";
// Emit a complete page per line. The last cursor is also the resume point
// if the connection breaks before the next page arrives.
async function paths(call, query) {
  let { revision, after } = query;
  do {
    const page = await call("pathPage", { ...query, after, revision });
    if (revision !== undefined && revision !== page.revision)
      throw Error("Graph changed while paging. Restart the investigation.");
    if (query.check && !Array.isArray(page.unconnected))
      throw Error("The database did not return the requested relationship check.");
    if (!process.stdout.write(JSON.stringify(page) + "\n")) await once(process.stdout, "drain");
    revision = page.revision;
    after = page.next;
  } while (after !== null);
}

async function credential() {
  if (process.env.GRAPH_KEY) return process.env.GRAPH_KEY;
  if (!process.env.GRAPH_KEY_FILE) return undefined;
  const file = JSON.parse(await readFile(process.env.GRAPH_KEY_FILE, "utf8"));
  return file.token ?? file.OWNER_KEY;
}

async function main() {
  const [action, graph, param, input] = process.argv.slice(2);
  if (!["query", "paths", "export", "restore"].includes(action) || !graph || !param)
    throw Error(
      "Usage: graph.mjs query GRAPH OP [JSON] | paths GRAPH JSON | export GRAPH NEW_FILE [--fixed [--page-size N]] | restore NEW_GRAPH FILE",
    );
  const token = await credential();
  if (!token || !process.env.GRAPH_URL)
    throw Error("Set GRAPH_URL and GRAPH_KEY or GRAPH_KEY_FILE.");
  const call = client(process.env.GRAPH_URL, graph, token);
  if (action === "paths") await paths(call, JSON.parse(param));
  if (action === "query")
    console.log(JSON.stringify(await call(param, JSON.parse(input || "{}")), null, 2));
  if (action === "export") {
    const { values } = parseArgs({
      args: process.argv.slice(5),
      options: { fixed: { type: "boolean" }, "page-size": { type: "string" } },
    });
    if (values.fixed) {
      const { exportFixed } = await import("./fixed-backup.mjs");
      console.log(
        await exportFixed(
          call,
          param,
          new URL(process.env.GRAPH_URL).origin + "/" + graph,
          values["page-size"] === undefined ? undefined : Number(values["page-size"]),
        ),
      );
      return;
    }
    if (values["page-size"] !== undefined) throw Error("--page-size requires --fixed.");
    const data = await snapshot(call);
    await writeFile(param, JSON.stringify(data) + "\n", { flag: "wx", mode: 0o600 });
    console.log(data.sha256);
  }
  if (action === "restore") {
    const { restoreFile } = await import("./restore.mjs");
    console.log(await restoreFile(call, param));
  }
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href)
  main().catch((err) => {
    console.error(err.message);
    process.exitCode = 1;
  });
