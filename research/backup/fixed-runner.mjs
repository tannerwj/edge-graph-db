import process from "node:process";
import { exportFixed } from "../../scripts/fixed-backup.mjs";
import { target } from "../recall/staging.mjs";
import { call } from "../../tests/support.mjs";
const t = target(),
  [file, interrupt] = process.argv.slice(2);
let pages = 0;
async function measured(op, args) {
  const r = await call(t.graph, op, args, t.write.token);
  if (!r.ok) throw Object.assign(Error(op + " " + r.error.message), { status: r.status });
  await new Promise((resolve, reject) =>
    process.send(
      {
        peakRSS: process.resourceUsage().maxRSS * 1024,
        op,
        profile: r.profile,
        after: args.after,
        kind: args.kind,
        revision: r.result.revision,
      },
      (err) => (err ? reject(err) : resolve()),
    ),
  );
  if (op === "backupPage" && ++pages === 16 && interrupt === "interrupt")
    process.kill(process.pid, "SIGKILL");
  return r.result;
}

const sha256 = await exportFixed(measured, file, t.base + "/" + t.graph);
process.send({ sha256, peakRSS: process.resourceUsage().maxRSS * 1024 });
