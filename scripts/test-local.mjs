import { spawn } from "node:child_process";
import { createServer } from "node:net";
import { setTimeout as wait } from "node:timers/promises";
import { once } from "node:events";

const socket = createServer();
socket.listen(0, "127.0.0.1");
await once(socket, "listening");
const port = socket.address().port;
await new Promise((resolve) => socket.close(resolve));
const base = "http://localhost:" + port;
const button = process.argv[2] === "--button";
const binary = button ? "wrangler" : "cf";
const flags = button ? ["--local", "--ip", "127.0.0.1"] : ["--strictPort"];
const dev = spawn("node_modules/.bin/" + binary, ["dev", "--port", String(port), ...flags], {
  stdio: ["ignore","ignore","inherit"],
  detached: true,
});
const env = { ...process.env, GRAPH_URL: base, GRAPH_KEY_FILE: ".local/local.json" };
delete env.GRAPH_ACCESS_FILE;
delete env.GRAPH_KEY;
try {
  let ready = false;
  for (let i = 0; i < 80 && dev.exitCode === null; i++) {
    try {
      ready = (await (await fetch(base + "/health")).json()).ready === true;
    } catch {}
    if (ready) break;
    await wait(250);
  }
  if (!ready) throw Error("Local Worker is not ready. Run scripts/setup.mjs first.");
  for (const script of button ? ["smoke", "test:browser"] : ["test", "test:browser"]) {
    const child = spawn("npm", ["run", script], { env, stdio: "inherit" });
    const [code] = await once(child, "exit");
    if (code !== 0) throw Error(script + " failed");
  }
} finally {
  if (dev.exitCode === null && typeof dev.pid === "number") process.kill(-dev.pid, "SIGTERM");
}
