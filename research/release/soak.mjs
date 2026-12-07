import { WorkflowEntrypoint } from "cloudflare:workers";
import { burst } from "./burst.mjs";
import { archive } from "../../ops/backup/archive.mjs";
const markers = { wnam: "service-00001", weur: "service-00002", apac: "service-00003" };
function client(env) {
  return async (op, args = {}) => {
    const r = await env.GRAPH_DB.execute(env.GRAPH_ID, op, args, env.GRAPH_KEY);
    if (!r.ok) throw Error(op + " " + r.status + " " + r.error.code);
    return r.result;
  };
}
function percentiles(ms) {
  ms.sort((a, b) => a - b);
  return {
    n: ms.length,
    p50: ms[Math.ceil(ms.length * 0.5) - 1],
    p95: ms[Math.ceil(ms.length * 0.95) - 1],
    p99: ms[Math.ceil(ms.length * 0.99) - 1],
    max: ms.at(-1),
  };
}
async function sample(call, marker, id, n) {
  if (n % 12 === 0) {
    const op = { op: "putVertex", id: marker, labels: ["Service"], properties: { drill: id } };
    await call("transact", { requestId: id, operations: [op] });
    const { item } = await call("get", { id: marker });
    if (item.properties.drill !== id) throw Error("read-after-write mismatch");
  }
  if (n % 2 === 0) {
    const page = await call("neighbors", {
      id: "core-v1",
      direction: "in",
      type: "CONTAINS",
      limit: 100,
    });
    if (page.items.length !== 100 || page.items.some((e) => e.to !== "core-v1"))
      throw Error("hub mismatch");
  } else {
    const r = await call("walk", {
      id: "codec-v1",
      steps: [
        { type: "CONTAINS", direction: "in" },
        { type: "RUNS_PROD", direction: "in" },
      ],
    });
    if (r.endpoints.length !== 72 || new Set(r.endpoints).size !== 72)
      throw Error("recall mismatch");
  }
}
async function window(env, windowId, region, ticks, interval, start) {
  const call = client(env),
    ms = [],
    errors = {};
  let maxDispatchLagMs = 0;
  const actualStart = Date.now();
  for (let i = 0; i < ticks; i++) {
    const due = start + i * interval;
    if (Date.now() < due) await scheduler.wait(due - Date.now());
    try {
      const lag = Date.now() - due;
      maxDispatchLagMs = Math.max(lag, maxDispatchLagMs);
      if (lag >= interval) throw Error("Missed scheduled dispatch");
      await sample(call, markers[region], windowId + "-" + i, i);
      ms.push(Date.now() - due);
    } catch (e) {
      const message = String(e.message).slice(0, 120);
      errors[message] = (errors[message] ?? 0) + 1;
    }
  }
  return {
    start: actualStart,
    scheduledStart: start,
    maxDispatchLagMs,
    end: Date.now(),
    offered: ticks,
    ms: percentiles(ms),
    errors,
  };
}
async function saveArchive(env, run, w) {
  const id = run + "-" + w,
    key = "receipts/" + id + ".json";
  const existing = await env.ARCHIVES.get(key);
  if (existing) return existing.json();
  const receipt = await archive(client(env), env.ARCHIVES, id, "archives/" + id + ".json");
  const saved = { ...receipt, published: Date.now() };
  await env.ARCHIVES.put(key, JSON.stringify(saved));
  return saved;
}
async function measure(event, env, setup, attempt) {
  const { region, short = false, windowIndex = 0, campaign, startAt } = event.payload;
  const run = campaign ? campaign + "-" + region : event.instanceId;
  const ticks = short ? 8 : 60,
    interval = short && !campaign ? 250 : 5000;
  const key = "metrics/" + run + "/" + String(windowIndex).padStart(3, "0") + ".json";
  if (attempt > 1) {
    const saved = await env.ARCHIVES.get(key);
    if (!saved) throw Error("Interrupted window has no saved measurements: " + windowIndex);
    const row = await saved.json();
    if (row.offered !== ticks || !Number.isInteger(row.ms.n) || row.ms.n < 0 || row.ms.n > ticks)
      throw Error("Invalid saved window");
    return { ok: row.ms.n, total: ticks };
  }
  const due = campaign ? startAt + windowIndex * 300000 : Date.now();
  if (due > Date.now()) await scheduler.wait(due - Date.now());
  const row = await window(env, run + "-" + windowIndex, region, ticks, interval, due);
  await env.ARCHIVES.put(key, JSON.stringify({ ...row, egress: setup.egress }));
  if (short && event.payload.testLostAcknowledgement)
    throw Error("Drill: lost acknowledgement after storing measurements");
  return { ok: row.ms.n, total: ticks };
}
export class Campaign extends WorkflowEntrypoint {
  async run(event, step) {
    const { region, short = false, rate, campaign, startAt, windowIndex = 0 } = event.payload;
    if (!Object.hasOwn(markers, region)) throw Error("Invalid region");
    if (campaign) {
      const id = campaign + "-" + region + "-" + String(windowIndex).padStart(3, "0");
      if (
        id !== event.instanceId ||
        !Number.isSafeInteger(startAt) ||
        !Number.isInteger(windowIndex) ||
        windowIndex < 0 ||
        windowIndex >= 288
      )
        throw Error("Invalid window assignment");
      const wakeAt = startAt + windowIndex * 300000 - 180000;
      const wait = await step.do("plan warmup", async () => wakeAt > Date.now() + 1000);
      if (wait) await step.sleepUntil("warm up before window", wakeAt);
    } else if (!rate && !short) throw Error("A soak requires a fixed window assignment");
    const setup = await step.do("locate client", async () => {
      const r = await fetch("https://www.cloudflare.com/cdn-cgi/trace");
      return {
        start: Date.now(),
        egress: (await r.text()).match(/^colo=([A-Z]+)/m)?.[1] ?? "unknown",
      };
    });
    if (rate) return burst(event, step, this.env, client(this.env), setup.egress);
    const result = await step.do(
      "wave " + windowIndex,
      { timeout: "12 minutes", retries: { limit: 2, delay: "2 seconds" } },
      ({ attempt }) => measure(event, this.env, setup, attempt),
    );
    if (result.ok !== result.total) throw Error("Failed checks: " + (result.total - result.ok));
    if (region === "wnam" && windowIndex % 12 === 0)
      await step.do(
        "archive " + windowIndex,
        { timeout: "10 minutes", retries: { limit: 2, delay: "5 seconds" } },
        () =>
          saveArchive(this.env, campaign ? campaign + "-" + region : event.instanceId, windowIndex),
      );
    if (campaign && windowIndex === 287 && !short)
      await step.do("finish full day", async () => {
        const gap = startAt + 86400000 - Date.now();
        if (gap > 0) await scheduler.wait(gap);
        return Date.now();
      });
    return { ...setup, total: result.total, failures: 0, completed: Date.now() };
  }
}
export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};
