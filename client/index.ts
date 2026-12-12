export type Value = null | boolean | number | string | Value[] | { [key: string]: Value };
export type Properties = Record<string, Value>;
export interface Vertex {
  id: string;
  labels: string[];
  properties: Properties;
}
export interface Edge {
  id: string;
  from: string;
  to: string;
  type: string;
  properties: Properties;
}
export type Mutation =
  | { op: "putVertex"; id: string; labels?: string[]; properties?: Properties }
  | { op: "putEdge"; id: string; from: string; to: string; type: string; properties?: Properties }
  | { op: "deleteEdge" | "deleteVertex"; id: string };
export type Batch = { requestId: string; ifRevision?: number; operations: Mutation[] };
export type Page<T, C = string> = { revision: number; items: T[]; next: C | null };
type Continuation<C = string> = { after?: C; revision?: number; limit?: number };
export type EdgeCursor = { vertex: string; edge: string };
export type PathCursor = { query: string; revision: number; positions: (EdgeCursor | null)[] };
type Expansion = { id: string; type: string; direction?: "in" | "out" };
export type TraversalStep = { type: string; direction?: "in" | "out" };
export type HopProfile = Required<TraversalStep> & {
  hop: number;
  edgesExamined: number;
  verticesReached: number;
};
export type TraversalProfile = {
  revision: number;
  budget: number;
  expanded: number;
  hops: HopProfile[];
};
type Grant = { id: string; role: "read" | "write"; name: string };
type ErrorReply = {
  ok: false;
  status: number;
  error: { code: string; message: string; details?: TraversalProfile };
};
export type Reply<T> =
  | { ok: true; result: T; profile: { rowsRead: number; rowsWritten: number; sqlCalls: number } }
  | ErrorReply;
type Op<A, R> = { args: A; result: R };
type FixedBackup = {
  id: string;
  revision: number;
  vertices: number;
  edges: number;
  expiresAt: number;
};
interface Operations {
  beginBackup: Op<{ id: string }, FixedBackup>;
  backupStatus: Op<Record<string, never>, { backup: FixedBackup | null }>;
  backupPage: Op<
    { id: string; revision: number; kind: "vertices" | "edges"; after?: string; limit?: number },
    Page<Vertex | Edge>
  >;
  endBackup: Op<{ id: string }, { released: boolean }>;
  stats: Op<
    Record<string, never>,
    { vertices: number; edges: number; revision: number; storageBytes: number }
  >;
  vertices: Op<Continuation & { label?: string }, Page<Vertex>>;
  edges: Op<Continuation, Page<Edge>>;
  find: Op<
    Continuation & { label?: string; property: string; value: string | number | boolean | null },
    Page<Vertex>
  >;
  get: Op<{ kind?: "vertex" | "edge"; id: string }, { revision: number; item: Vertex | Edge }>;
  getMany: Op<
    { ids: string[]; kind?: "vertex" | "edge"; revision?: number },
    { revision: number; items: (Vertex | Edge | null)[] }
  >;
  vertexIds: Op<
    Continuation & { label?: string; property?: string; value?: string | number | boolean | null },
    Page<string>
  >;
  relationshipPresence: Op<
    { ids: string[]; type: string; direction?: "in" | "out"; revision?: number },
    { revision: number; items: { id: string; state: "connected" | "unconnected" | "missing" }[] }
  >;
  neighbors: Op<
    Expansion & { peer?: string; includeVertices?: boolean } & Continuation<EdgeCursor>,
    Page<Edge, EdgeCursor> & { index: string; vertices?: Vertex[] }
  >;
  pathPage: Op<
    {
      id: string;
      steps: TraversalStep[];
      budget?: number;
      check?: TraversalStep;
    } & Continuation<PathCursor>,
    Page<{ vertices: string[]; edges: string[] }, PathCursor> & {
      work: number;
      unconnected?: string[];
    }
  >;
  walk: Op<
    { id: string; steps: TraversalStep[]; budget?: number },
    TraversalProfile & { endpoints: string[] }
  >;
  traverse: Op<
    Expansion & { target?: string; depth?: number; budget?: number },
    TraversalProfile & {
      index: string;
      vertices?: { id: string; depth: number }[];
      path?: string[] | null;
    }
  >;
  match: Op<
    { query: string; params: Record<string, string> },
    { revision: number; index: string; more: boolean; items: (Vertex | Edge)[] }
  >;
  overview: Op<
    { limit?: number },
    {
      role: "owner" | "read" | "write";
      stats: { vertices: number; edges: number; revision: number };
      vertices: Vertex[];
      edges: Edge[];
    }
  >;
  capabilities: Op<Record<string, never>, { role: "owner" | "read" | "write" }>;
  preview: Op<
    { operations: Mutation[]; ifRevision?: number },
    {
      revision: number;
      ids: { vertices: string[]; edges: string[] };
      before: { vertices: (Vertex | null)[]; edges: (Edge | null)[] };
      after: { vertices: (Vertex | null)[]; edges: (Edge | null)[] };
    }
  >;
  transactionStatus: Op<Batch, { state: "unknown" } | { state: "committed"; revision: number }>;
  transact: Op<Batch, { revision: number; replayed: boolean }>;
  changes: Op<
    { since?: number; limit?: number },
    {
      revision: number;
      items: { revision: number; events: { id: string; op: Mutation["op"] }[] }[];
    }
  >;
  issueKey: Op<Omit<Grant, "id">, Grant & { token: string }>;
  keys: Op<Record<string, never>, { items: Grant[] }>;
  revokeKey: Op<{ id: string }, { revoked: boolean }>;
}
export interface GraphBinding {
  execute<K extends keyof Operations>(
    graph: string,
    op: K,
    args: Operations[K]["args"],
    credential: string,
  ): Promise<Reply<Operations[K]["result"]>>;
}
export function bindGraph(binding: GraphBinding, graph: string, credential: string) {
  return <K extends keyof Operations>(operation: K, args: Operations[K]["args"]) =>
    binding.execute(graph, operation, args, credential);
}
