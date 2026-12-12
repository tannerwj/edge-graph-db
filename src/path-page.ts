import type { EdgeCursor, PathCursor } from "../client/index";
import { Fault, id, integer, invalid, record } from "./input";
import { direction, revision } from "./query";
import { column, Store } from "./store";
import { traversalStep, walkSteps } from "./traversal";
import { unconnectedEndpoints } from "./presence";

type Rule = ReturnType<typeof direction> & { type: string };
type Neighbor = EdgeCursor & { children?: Iterator<EdgeCursor> };
type Frame = { anchor: string; last: EdgeCursor | null; rows?: Iterator<Neighbor> };

function position(value: unknown) {
  if (value === null) return null;
  const key = record(value);
  return { vertex: id(key.vertex), edge: id(key.edge) };
}

function resume(
  db: Store,
  start: string,
  rules: Rule[],
  after: unknown,
  query: string,
  rev: number,
) {
  if (after === undefined) return [{ anchor: start, last: null }];
  const cursor = record(after);
  if (cursor.query !== query || cursor.revision !== rev)
    invalid("Cursor belongs to a different traversal.");
  const positions = cursor.positions;
  if (!Array.isArray(positions) || !positions.length || positions.length > rules.length)
    invalid("Invalid traversal position.");
  const stack: Frame[] = [];
  let anchor = start;
  for (const [depth, value] of positions.entries()) {
    const last = position(value);
    stack.push({ anchor, last });
    if (depth === positions.length - 1) break;
    const rule = rules[depth];
    if (
      !last ||
      !db.run(
        `SELECT 1 FROM edges WHERE id=? AND ${rule.anchor}=? AND type=? AND ${rule.other}=?`,
        last.edge,
        anchor,
        rule.type,
        last.vertex,
      ).length
    )
      invalid("Cursor contains a disconnected path.");
    anchor = last.vertex;
  }
  return stack;
}

// Read two final edges with each parent. Empty and singleton ranges need no further SQL.
function leafProjection(parent: Rule, leaf: Rule) {
  return `, (SELECT json_group_array(json_array(peer,edge)) FROM (
    SELECT c.${leaf.other} AS peer, c.id AS edge FROM edges c
    WHERE c.${leaf.anchor}=p.${parent.other} AND c.type=?
    ORDER BY c.${leaf.other},c.id LIMIT 2
  )) AS children`;
}

function* adjacent(
  db: Store,
  frame: Frame,
  rule: Rule,
  limit: number,
  leaf?: Rule,
): Generator<Neighbor> {
  const projection = leaf ? leafProjection(rule, leaf) : "";
  const { anchor, other, type } = rule;
  const { last } = frame;
  const after = last ? ` AND (${other},id)>(?,?)` : "";
  for (const row of db.stream(
    `SELECT ${other} AS peer, id${projection} FROM edges p
     WHERE ${anchor}=? AND type=?${after}
     ORDER BY ${other},id LIMIT ?`,
    ...(leaf ? [leaf.type] : []),
    frame.anchor,
    type,
    ...(last ? [last.vertex, last.edge] : []),
    limit,
  )) {
    const cursor = { vertex: column(row.peer), edge: column(row.id) };
    if (!leaf) {
      yield cursor;
      continue;
    }
    const pairs: [string, string][] = JSON.parse(column(row.children));
    yield { ...cursor, children: finalEdges(db, leaf, cursor.vertex, pairs, limit) };
  }
}

function* finalEdges(
  db: Store,
  rule: Rule,
  anchor: string,
  pairs: [string, string][],
  limit: number,
): Generator<EdgeCursor> {
  for (const [vertex, edge] of pairs) yield { vertex, edge };
  if (pairs.length < 2) return;
  const [vertex, edge] = pairs[1];
  yield* adjacent(db, { anchor, last: { vertex, edge } }, rule, limit);
}

function openRange(db: Store, stack: Frame[], rules: Rule[], workLeft: number, slots: number) {
  const depth = stack.length - 1;
  const frame = stack[depth];
  const rule = rules[depth];
  // Every final edge fills a result slot. Earlier hops may lead to dead ends.
  if (stack.length === rules.length) return adjacent(db, frame, rule, Math.min(workLeft, slots));
  const probeLeaves = stack.length === rules.length - 1 && workLeft > 2 && slots > 1;
  return adjacent(db, frame, rule, workLeft, probeLeaves ? rules[depth + 1] : undefined);
}

function currentPath(stack: Frame[]) {
  const vertices: string[] = [];
  const edges: string[] = [];
  for (const { last } of stack) {
    if (!last) throw Error("Incomplete traversal path");
    vertices.push(last.vertex);
    edges.push(last.edge);
  }
  return { vertices, edges };
}

function scan(db: Store, rules: Rule[], stack: Frame[], limit: number, budget: number) {
  const items: { vertices: string[]; edges: string[] }[] = [];
  let work = 0;
  try {
    while (stack.length && items.length < limit && work < budget) {
      const frame = stack[stack.length - 1];
      frame.rows ??= openRange(db, stack, rules, budget - work, limit - items.length);
      const row = frame.rows.next();
      work++;
      if (row.done) {
        stack.pop();
        continue;
      }
      const { vertex, edge, children } = row.value;
      frame.last = { vertex, edge };
      if (stack.length === rules.length) items.push(currentPath(stack));
      else stack.push({ anchor: vertex, last: null, rows: children });
    }
  } finally {
    for (const frame of stack) frame.rows?.return?.();
  }
  return { items, work };
}

export function pathPage(db: Store, args: Record<string, unknown>) {
  const start = id(args.id),
    steps = walkSteps(args);
  const check = args.check === undefined ? undefined : traversalStep(record(args.check));
  const limit = integer(args.limit ?? 100, 1, 1024, "limit");
  const budget = integer(args.budget ?? 4000, 1, 4000, "budget");
  if (args.after !== undefined && args.revision === undefined)
    invalid("A continuation requires its revision.");
  const rev = revision(db, args);
  if (!db.run("SELECT 1 FROM vertices WHERE id=?", start).length)
    throw new Fault(404, "missing", "Start vertex does not exist.");
  const rules = steps.map((s) => ({ ...direction(s), type: s.type }));
  const query = JSON.stringify(check ? [start, ...steps, { check }] : [start, ...steps]);
  const stack: Frame[] = resume(db, start, rules, args.after, query, rev);
  const result = scan(db, rules, stack, limit, budget);
  const next: PathCursor | null = stack.length
    ? { query, revision: rev, positions: stack.map((f) => f.last) }
    : null;
  const page = { revision: rev, ...result, next };
  if (!check) return page;
  const endpoints = result.items.map((path) => path.vertices[steps.length - 1]);
  return { ...page, unconnected: unconnectedEndpoints(db, endpoints, check) };
}
