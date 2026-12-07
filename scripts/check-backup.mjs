import process from "node:process";
import { pathToFileURL } from "node:url";
export function checkReceipt(receipt, graph, maxMinutes, now = Date.now()) {
  if (!Number.isFinite(maxMinutes) || maxMinutes <= 0)
    throw Error("Choose a positive maximum backup age in minutes.");
  if (
    !receipt ||
    receipt.graph !== graph ||
    !receipt.key?.startsWith(graph + "/archives/") ||
    !/^[a-f0-9]{64}$/.test(receipt.sha256) ||
    ![receipt.revision, receipt.vertices, receipt.edges].every(
      (n) => Number.isSafeInteger(n) && n >= 0,
    ) ||
    !Number.isSafeInteger(receipt.snapshotTime) ||
    receipt.snapshotTime < 0 ||
    !Number.isSafeInteger(receipt.published) ||
    receipt.published < receipt.snapshotTime ||
    receipt.published > now + 60000
  )
    throw Error("Invalid backup receipt or clock.");
  const ageMinutes = (now - receipt.snapshotTime) / 60000;
  if (ageMinutes > maxMinutes)
    throw Error("Backup is stale: snapshot age " + ageMinutes.toFixed(1) + " minutes.");
  return {
    ageMinutes: Number(ageMinutes.toFixed(2)),
    revision: receipt.revision,
    key: receipt.key,
  };
}
if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const parts = [];
    for await (const data of process.stdin) parts.push(data);
    console.log(
      JSON.stringify(
        checkReceipt(
          JSON.parse(Buffer.concat(parts).toString()),
          process.argv[2],
          Number(process.argv[3]),
        ),
      ),
    );
  } catch (e) {
    console.error(e.message);
    process.exitCode = 1;
  }
}
