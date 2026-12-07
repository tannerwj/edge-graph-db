import { randomBytes } from "node:crypto";
import { mkdir, readFile, writeFile } from "node:fs/promises";
const accountId = process.argv[2];
if (accountId !== undefined && !/^[0-9a-f]{32}$/.test(accountId))
  throw Error("Supply the account ID verified with cf auth whoami.");
await mkdir(".local", { mode: 0o700, recursive: true });
async function create(path, value) {
  try {
    await writeFile(path, value, { mode: 0o600, flag: "wx" });
  } catch (err) {
    if (err.code !== "EEXIST") throw err;
  }
}
if (accountId) {
  await create(".local/account.json", JSON.stringify({ accountId }) + "\n");
  if (JSON.parse(await readFile(".local/account.json", "utf8")).accountId !== accountId)
    throw Error("This checkout is pinned to another account.");
}
for (const stage of accountId ? ["local", "staging", "production"] : ["local"]) {
  await create(
    ".local/" + stage + ".json",
    JSON.stringify({
      OWNER_KEY: randomBytes(32).toString("base64url"),
      GRANT_SIGNING_KEY: randomBytes(32).toString("base64url"),
    }) + "\n",
  );
}
const local = JSON.parse(await readFile(".local/local.json", "utf8"));
await create(
  ".dev.vars",
  Object.entries(local)
    .map(([k, v]) => k + "=" + v)
    .join("\n") + "\n",
);
console.log("Owner credentials are in .local/. Existing credentials were preserved.");
