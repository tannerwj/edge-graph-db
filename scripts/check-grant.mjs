import { createHmac, timingSafeEqual } from "node:crypto";
import { readFile } from "node:fs/promises";
import process from "node:process";
import { pathToFileURL } from "node:url";
export function verifyGrant(stage, graph, grant) {
  if (
    typeof stage.GRANT_SIGNING_KEY !== "string" ||
    stage.GRANT_SIGNING_KEY.length < 32 ||
    stage.GRANT_SIGNING_KEY === stage.OWNER_KEY
  )
    throw Error("Configure independent grant signing for this stage.");
  if (
    !/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(graph) ||
    !grant ||
    typeof grant.token !== "string"
  )
    throw Error("Supply a graph ID and the issueKey result.");
  const [prefix, id, signature, ...extra] = grant.token.split(".");
  if (
    prefix !== "eg1" ||
    id !== grant.id ||
    extra.length ||
    !/^[0-9a-f]{64}$/.test(signature ?? "")
  )
    throw Error("Invalid grant format.");
  const expected = createHmac("sha256", stage.GRANT_SIGNING_KEY)
    .update("edge-graph/v1/" + graph + "/" + id)
    .digest();
  if (!timingSafeEqual(expected, Buffer.from(signature, "hex")))
    throw Error("Grant signing key does not match this stage and graph.");
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const data = [];
    for await (const chunk of process.stdin) data.push(chunk);
    verifyGrant(
      JSON.parse(await readFile(process.env.GRAPH_KEY_FILE, "utf8")),
      process.argv[2],
      JSON.parse(Buffer.concat(data).toString()),
    );
    console.log("Verified independent grant signature.");
  } catch (e) {
    console.error(e instanceof SyntaxError ? "Invalid JSON input." : e.message);
    process.exitCode = 1;
  }
}
