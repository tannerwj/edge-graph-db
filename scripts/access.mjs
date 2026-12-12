import { readFileSync } from "node:fs";
export function accessHeaders(url, file = process.env.GRAPH_ACCESS_FILE) {
  if (!file) return {};
  const data = JSON.parse(readFileSync(file, "utf8"));
  const target = new URL(url);
  if (target.protocol !== "https:" || target.host !== data.domain)
    throw Error("Access credential hostname does not match.");
  if (!data.token?.client_id || !data.token.client_secret)
    throw Error("Access credentials are incomplete.");
  return {
    "CF-Access-Client-Id": data.token.client_id,
    "CF-Access-Client-Secret": data.token.client_secret,
  };
}
