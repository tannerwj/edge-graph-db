import { Fault } from "./input";
const encode = (s: string) => new TextEncoder().encode(s);
export function deny(): never {
  throw new Fault(403, "denied", "This credential does not grant access.");
}
async function signature(root: string, graph: string, key: string) {
  const mac = await crypto.subtle.importKey(
    "raw",
    encode(root),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = await crypto.subtle.sign("HMAC", mac, encode("edge-graph/v1/" + graph + "/" + key));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
function equal(a: string, b: string) {
  const left = encode(a),
    right = encode(b);
  return left.length === right.length && crypto.subtle.timingSafeEqual(left, right);
}
export async function grantToken(root: string, graph: string, key: string) {
  return ["eg1", key, await signature(root, graph, key)].join(".");
}
export async function authenticate(
  root: string | undefined,
  graph: string,
  token: string,
  signingKey?: string,
) {
  if (!root || root.length < 32)
    throw new Fault(503, "unconfigured", "Configure an owner key to enable the database.");
  if (signingKey !== undefined && signingKey.length < 32)
    throw new Fault(503, "unconfigured", "Invalid grant signing key.");
  if (!token) throw new Fault(401, "unauthorized", "Supply a bearer credential.");
  if (token.length > 256) deny();
  if (equal(root, token)) return "owner";
  const match = /^eg1\.([0-9a-f-]{36})\.([0-9a-f]{64})$/.exec(token);
  if (!match) deny();
  if (signingKey && equal(await signature(signingKey, graph, match[1]), match[2])) return match[1];
  if (!equal(await signature(root, graph, match[1]), match[2])) deny();
  return match[1];
}
