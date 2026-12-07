import { accessHeaders } from "../scripts/access.mjs";
import { readFileSync } from "node:fs";
export const base = process.env.GRAPH_URL || "http://localhost:8791";
export const access = accessHeaders(base);
export function request(url, init = {}) {
  if (new URL(url).origin !== new URL(base).origin) throw Error("Test request origin changed.");
  return fetch(url, { ...init, redirect: "manual", headers: { ...access, ...init.headers } });
}
export const testKey = () =>
  process.env.GRAPH_KEY ||
  JSON.parse(readFileSync(process.env.GRAPH_KEY_FILE || ".local/local.json", "utf8")).OWNER_KEY;
export async function call(graph, op, args = {}, token = testKey()) {
  const response = await request(base + "/v1/graphs/" + encodeURIComponent(graph) + "/" + op, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + token },
    body: JSON.stringify(args),
  });
  return { ...(await response.json()), status: response.status };
}
