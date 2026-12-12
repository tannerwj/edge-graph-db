import type { HopProfile, TraversalStep } from "../client/index";
import { Fault, id, integer, invalid, record } from "./input";
import { column, Store } from "./store";

type Args = Record<string, unknown>;
type Step = Required<TraversalStep>;
type Search = { target: string; parents: Map<string, string> };

// The index orders a batch by anchor ID. Split at each descent so ties are
// resolved in breadth-first discovery order, including an early target match.
function* orderedGroups(frontier: string[], width: number) {
  for (let start = 0; start < frontier.length;) {
    let end = start + 1;
    while (end < frontier.length && end - start < width && frontier[end - 1] < frontier[end]) end++;
    yield frontier.slice(start, end);
    start = end;
  }
}

function adjacency(direction: Step["direction"], count: number, includeParent: boolean) {
  const [anchor, peer] = direction === "in" ? ["dst", "src"] : ["src", "dst"];
  if (includeParent) {
    // Merge small index ranges. An IN list builds a temporary index before we
    // can stop on the target. One binding is shared by all type filters.
    const ranges = Array.from(
      { length: count },
      (_, i) =>
        `SELECT ${peer} AS neighbor, ${anchor} AS parent, id FROM edges
         WHERE ${anchor}=?${i + 1} AND type=?${count + 1}`,
    );
    return ranges.join(" UNION ALL ") + " ORDER BY parent,neighbor,id LIMIT ?";
  }
  const predicate = count === 1 ? "=?" : " IN (" + Array(count).fill("?").join(",") + ")";
  return `SELECT ${peer} AS neighbor FROM edges WHERE ${anchor}${predicate} AND type=? ORDER BY ${anchor},${peer},id LIMIT ?`;
}

export function traversalStep(args: Args): Step {
  const direction = args.direction ?? "out";
  if (direction !== "in" && direction !== "out") invalid("direction must be in or out.");
  return { type: id(args.type, "type"), direction };
}

export class BudgetExceeded extends Fault {
  constructor(
    readonly details: { revision: number; budget: number; expanded: number; hops: HopProfile[] },
  ) {
    super(422, "budget", "Expansion budget exceeded. Narrow the traversal or raise its budget.");
  }
}

class Traversal {
  readonly start: string;
  readonly budget: number;
  readonly revision: number;
  readonly hops: HopProfile[] = [];
  expanded = 0;
  constructor(
    private readonly db: Store,
    args: Args,
  ) {
    this.start = id(args.id);
    this.budget = integer(args.budget ?? 500, 1, 4000, "budget");
    if (!db.run("SELECT 1 FROM vertices WHERE id=?", this.start).length)
      throw new Fault(404, "missing", "Start vertex does not exist.");
    this.revision = db.meta().revision;
  }
  profile() {
    return {
      revision: this.revision,
      budget: this.budget,
      expanded: this.expanded,
      hops: this.hops,
    };
  }
  expand(frontier: string[], rule: Step, seen: Set<string>, search?: Search) {
    const hop = { ...rule, hop: this.hops.length + 1, edgesExamined: 0, verticesReached: 0 };
    this.hops.push(hop);
    const next: string[] = [];
    // Four ranges stay under the compound SELECT limit and bound read-ahead.
    for (const group of orderedGroups(frontier, search ? 4 : 32)) {
      const sql = adjacency(rule.direction, group.length, search !== undefined);
      const limit = this.budget - this.expanded + 1;
      const rows = search
        ? this.db.stream(sql, ...group, rule.type, limit)
        : this.db.run(sql, ...group, rule.type, limit);
      for (const row of rows) {
        hop.edgesExamined++;
        if (++this.expanded > this.budget) throw new BudgetExceeded(this.profile());
        const peer = column(row.neighbor);
        if (seen.has(peer)) continue;
        seen.add(peer);
        next.push(peer);
        hop.verticesReached++;
        if (search) {
          search.parents.set(peer, column(row.parent));
          if (peer === search.target) return next;
        }
      }
    }
    return next;
  }
}

export function walkSteps(args: Args) {
  if (!Array.isArray(args.steps) || args.steps.length < 1 || args.steps.length > 6)
    invalid("Specify one to six ordered steps.");
  if (["type", "direction", "depth", "target"].some((key) => args[key] !== undefined))
    invalid("Use steps to specify the exact walk.");
  return args.steps.map((value) => traversalStep(record(value)));
}

export function walk(db: Store, args: Args) {
  const steps = walkSteps(args);
  const traversal = new Traversal(db, args);
  let endpoints = [traversal.start];
  for (const rule of steps) {
    if (!endpoints.length) break;
    endpoints = traversal.expand(endpoints, rule, new Set());
  }
  return { ...traversal.profile(), endpoints };
}

function pathTo(start: string, search: Search) {
  const path = [search.target];
  let current = search.target;
  while (current !== start) {
    const from = search.parents.get(current);
    if (from === undefined) return null;
    path.push(from);
    current = from;
  }
  return path.reverse();
}

export function traverse(db: Store, args: Args) {
  const rule = traversalStep(args);
  const depth = integer(args.depth ?? 2, 1, 6, "depth");
  const search =
    args.target === undefined
      ? undefined
      : { target: id(args.target), parents: new Map<string, string>() };
  const traversal = new Traversal(db, args);
  let frontier = [traversal.start];
  const seen = new Set(frontier);
  const vertices = [{ id: traversal.start, depth: 0 }];
  for (let level = 1; level <= depth && frontier.length; level++) {
    if (search && seen.has(search.target)) break;
    frontier = traversal.expand(frontier, rule, seen, search);
    if (!search) for (const peer of frontier) vertices.push({ id: peer, depth: level });
  }
  return {
    ...traversal.profile(),
    index: rule.direction === "in" ? "incoming" : "outgoing",
    ...(search ? { path: pathTo(traversal.start, search) } : { vertices }),
  };
}
