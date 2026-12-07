import type { EdgeCursor, PathCursor } from "../client/index";
import { Fault, id, integer, invalid, record } from "./input";
import { direction, revision } from "./query";
import { column, Store } from "./store";
import { walkSteps } from "./traversal";

type Rule = ReturnType<typeof direction> & { type: string };
type Neighbor = EdgeCursor & { children?: EdgeCursor[] };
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

function leafProjection(parent: Rule, rule: Rule) {
  return `,(SELECT json_group_array(json_array(peer,edge)) FROM (
    SELECT c.${rule.other} AS peer,c.id AS edge FROM edges c
    WHERE c.${rule.anchor}=p.${parent.other} AND c.type=? ORDER BY c.${rule.other},c.id LIMIT 2
  )) AS children`;
}
function smallAdjacency(encoded: unknown) {
  const pairs: [string, string][] = JSON.parse(column(encoded));
  return pairs.length < 2 ? pairs.map(([vertex, edge]) => ({ vertex, edge })) : undefined;
}
function* adjacent(db: Store, frame: Frame, rule: Rule, budget: number, tail?: Rule) {
  const extra = tail ? leafProjection(rule, tail) : "";
  for (const row of db.stream(
    `SELECT p.${rule.other} AS peer,p.id${extra} FROM edges p WHERE p.${rule.anchor}=? AND p.type=?
     AND (p.${rule.other},p.id)>(?,?) ORDER BY p.${rule.other},p.id LIMIT ?`,
    ...(tail ? [tail.type] : []),
    frame.anchor,
    rule.type,
    frame.last?.vertex ?? "",
    frame.last?.edge ?? "",
    budget + 1,
  )) {
    yield {
      vertex: column(row.peer),
      edge: column(row.id),
      children: tail ? smallAdjacency(row.children) : undefined,
    };
  }
}

function scan(db: Store, rules: Rule[], stack: Frame[], limit: number, budget: number) {
  const items: { vertices: string[]; edges: string[] }[] = [];
  let work = 0;
  try {
    while (stack.length && items.length < limit && work < budget) {
      const frame = stack[stack.length - 1];
      const depth = stack.length;
      frame.rows ??= adjacent(
        db,
        frame,
        rules[depth - 1],
        budget,
        depth === rules.length - 1 ? rules[depth] : undefined,
      );
      const row = frame.rows.next();
      work++;
      if (row.done) {
        stack.pop();
        continue;
      }
      const { vertex, edge, children } = row.value;
      frame.last = { vertex, edge };
      if (stack.length === rules.length) {
        const path = stack.map((f) => {
          if (!f.last) throw Error("Incomplete traversal path");
          return f.last;
        });
        items.push({ vertices: path.map((p) => p.vertex), edges: path.map((p) => p.edge) });
      } else stack.push({ anchor: vertex, last: null, rows: children?.values() });
    }
  } finally {
    for (const frame of stack) frame.rows?.return?.();
  }
  return { items, work };
}

export function pathPage(db: Store, args: Record<string, unknown>) {
  const start = id(args.id),
    steps = walkSteps(args);
  const limit = integer(args.limit ?? 100, 1, 1024, "limit");
  const budget = integer(args.budget ?? 4000, 1, 4000, "budget");
  if (args.after !== undefined && args.revision === undefined)
    invalid("A continuation requires its revision.");
  const rev = revision(db, args);
  if (!db.run("SELECT 1 FROM vertices WHERE id=?", start).length)
    throw new Fault(404, "missing", "Start vertex does not exist.");
  const rules = steps.map((s) => ({ ...direction(s), type: s.type }));
  const query = JSON.stringify([start, ...steps]);
  const stack: Frame[] = resume(db, start, rules, args.after, query, rev);
  const result = scan(db, rules, stack, limit, budget);
  const next: PathCursor | null = stack.length
    ? { query, revision: rev, positions: stack.map((f) => f.last) }
    : null;
  return { revision: rev, ...result, next };
}
