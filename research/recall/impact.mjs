import assert from "node:assert/strict";
import { performance } from "node:perf_hooks";
import { createHash } from "node:crypto";
import { call } from "../../tests/support.mjs";
import { chunks, parallel } from "./model.mjs";

const path = [
  { type: "CONTAINS", direction: "in" },
  { type: "RUNS_PROD", direction: "in" },
];
export const steps = (owners) => (owners ? [...path, { type: "OWNED_BY" }] : path);
export class RevisionChanged extends Error {}

export function meter(t) {
  const started = performance.now();
  let requests = 0,
    rows = 0;
  return {
    async run(op, args) {
      requests++;
      const r = await call(t.graph, op, args, t.read.token);
      if (op === "pathPage" && r.status === 409 && r.error?.code === "conflict")
        throw new RevisionChanged(r.error.message);
      assert.equal(r.status, 200, op + " " + JSON.stringify(r.error));
      rows += r.profile.rowsRead;
      return r.result;
    },
    sample() {
      return { requests, rows, ms: performance.now() - started };
    },
  };
}
function validateIds(ids, expected) {
  assert.equal(ids.length, expected.size);
  assert.equal(new Set(ids).size, ids.length);
  for (const id of ids) assert.ok(expected.has(id), "Unexpected endpoint " + id);
}
async function hydrate(m, services, revision, expected) {
  validateIds(services, expected);
  const owners = new Map();
  await parallel(chunks(services, 100), 4, async (group) => {
    const r = await m.run("getMany", {
      kind: "edge",
      ids: group.map((s) => "owner-" + s),
      revision,
    });
    assert.equal(r.revision, revision);
    assert.equal(r.items.length, group.length);
    for (const [i, e] of r.items.entries()) {
      assert.equal(e?.id, "owner-" + group[i]);
      assert.equal(e.from, group[i]);
      assert.equal(e.type, "OWNED_BY");
      assert.equal(e.to, expected.get(e.from));
      owners.set(e.from, e.to);
    }
  });
  return owners;
}
export async function route(t, pkg, expected) {
  const m = meter(t);
  const walk = await m.run("walk", { id: pkg, steps: steps(false), budget: 4000 });
  const owners = await hydrate(m, walk.endpoints, walk.revision, expected);
  return { ...m.sample(), revision: walk.revision, expanded: walk.expanded, owners };
}
export function digest(map) {
  return createHash("sha256")
    .update(JSON.stringify([...map].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))))
    .digest("hex");
}
export async function paged(t, pkg, revision, expected) {
  const m = meter(t);
  async function incoming(id, type) {
    const ids = [];
    let after;
    do {
      const page = await m.run("neighbors", {
        id,
        type,
        direction: "in",
        limit: 100,
        revision,
        ...(after ? { after } : {}),
      });
      assert.equal(page.revision, revision);
      for (const e of page.items) {
        assert.equal(e.to, id);
        assert.equal(e.type, type);
        ids.push(e.from);
      }
      after = page.next;
    } while (after);
    return ids;
  }
  const parents = await incoming(pkg, "CONTAINS");
  const services = new Set();
  await parallel([...new Set(parents)], 12, async (key) => {
    for (const s of await incoming(key, "RUNS_PROD")) services.add(s);
  });
  const owners = await hydrate(m, [...services], revision, expected);
  return {
    ...m.sample(),
    revision,
    affectedImages: parents.length,
    services: owners.size,
    teams: new Set(owners.values()).size,
    digest: digest(owners),
  };
}
export function summary(values) {
  const a = values.toSorted((x, y) => x - y);
  return Object.fromEntries(
    [
      ["p50", 0.5],
      ["p95", 0.95],
      ["p99", 0.99],
    ].map(([k, q]) => [k, Math.round(100 * a[Math.ceil(a.length * q) - 1]) / 100]),
  );
}

export async function pathScan(m, pkg, limit, reference, imageFor, revision) {
  const pageMs = [],
    owners = new Map();
  let after,
    work = 0;
  do {
    const start = performance.now();
    const page = await m.run("pathPage", {
      id: pkg,
      steps: steps(true),
      revision,
      limit,
      after,
    });
    pageMs.push(performance.now() - start);
    assert.equal(page.revision, revision);
    assert.ok(page.items.length <= limit && page.work <= 4000);
    for (const match of page.items) {
      const [image, service, team] = match.vertices;
      assert.equal(match.vertices.length, 3);
      assert.equal(image, imageFor.get(service));
      assert.equal(team, reference.get(service));
      assert.deepEqual(match.edges, [image + "-" + pkg, "prod-" + service, "owner-" + service]);
      assert.equal(owners.has(service), false);
      owners.set(service, team);
    }
    work += page.work;
    after = page.next;
  } while (after);
  assert.equal(owners.size, reference.size);
  const result = {
    ...m.sample(),
    limit,
    work,
    firstPageMs: pageMs[0],
    services: owners.size,
    teams: new Set(owners.values()).size,
    digest: digest(owners),
    pageMs: summary(pageMs),
  };
  assert.equal(result.digest, digest(reference));
  return result;
}
