function latency(times) {
  times.sort((a, b) => a - b);
  const p = (q) => times[Math.ceil(times.length * q) - 1];
  return { n: times.length, p50: p(0.5), p95: p(0.95), p99: p(0.99) };
}
async function lookup(call, n) {
  if (n % 2 === 0) {
    const r = await call("neighbors", {
      id: "core-v1",
      direction: "in",
      type: "CONTAINS",
      limit: 100,
    });
    if (r.items.length !== 100 || r.items.some((e) => e.to !== "core-v1"))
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
async function wave(call, start, rate) {
  const pending = new Set(),
    ms = [],
    errors = {};
  let full = 0,
    late = 0;
  for (let i = 0; i < rate * 5; i++) {
    const due = start + Math.floor((i * 1000) / rate),
      gap = due - Date.now();
    if (gap > 0) await scheduler.wait(gap);
    if (Date.now() - due > 100) {
      late++;
      continue;
    }
    if (pending.size >= 32) {
      full++;
      continue;
    }
    const p = lookup(call, i)
      .then(() => ms.push(Date.now() - due))
      .catch((e) => {
        const key = e.message.slice(0, 100);
        errors[key] = (errors[key] ?? 0) + 1;
      })
      .finally(() => pending.delete(p));
    pending.add(p);
  }
  await Promise.all(pending);
  return { offered: rate * 5, full, late, errors, ms };
}
export async function burst(event, step, env, call, egress) {
  const { rate, startAt } = event.payload;
  if (![10, 30, 90].includes(rate) || !Number.isSafeInteger(startAt))
    throw Error("Unsupported burst");
  const results = [];
  for (let i = 0; i < 6; i++) {
    const row = await step.do(
      "burst " + i,
      { timeout: "2 minutes", retries: { limit: 0, delay: "1 second" } },
      () => wave(call, startAt + i * 7000, rate),
    );
    results.push(row);
  }
  const report = {
    egress,
    rate,
    startAt,
    offered: rate * 30,
    late: results.reduce((n, x) => n + x.late, 0),
    full: results.reduce((n, x) => n + x.full, 0),
    errors: results.flatMap((x) => Object.entries(x.errors)),
    ms: latency(results.flatMap((x) => x.ms)),
  };
  await step.do("record burst", () =>
    env.ARCHIVES.put("metrics/" + event.instanceId + ".json", JSON.stringify(report)).then(
      () => true,
    ),
  );
  return report;
}
