import { readFileSync } from "node:fs";
export function accessHeaders(url) {
  if (!process.env.GRAPH_ACCESS_FILE) return {};
  const data = JSON.parse(readFileSync(process.env.GRAPH_ACCESS_FILE, "utf8"));
  const target = new URL(url);
  if (target.protocol !== "https:" || target.host !== data.domain)
    throw Error("Access credential hostname does not match.");
  return {
    "CF-Access-Client-Id": data.token.client_id,
    "CF-Access-Client-Secret": data.token.client_secret,
  };
}
