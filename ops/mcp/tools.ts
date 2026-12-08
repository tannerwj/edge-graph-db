import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type EdgeGraph from "../../src/index";

export type Env = {
  DB: Pick<EdgeGraph, "execute">;
  GRAPH: string;
  GUIDE?: string;
  VERSION?: { id: string };
  PREVIEW_SECRET?: string;
};
export type Call = (
  operation: string,
  args: Record<string, unknown>,
) => ReturnType<EdgeGraph["execute"]>;
export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/);
const revision = z.number().int().nonnegative();
const limit = z.number().int().min(1).max(8).default(8);
const page = { after: id.optional(), revision: revision.optional(), limit };
const kind = z.enum(["vertex", "edge"]).default("vertex");
const step = { type: id, direction: z.enum(["in", "out"]).default("out") };
const steps = z.array(z.strictObject(step)).min(1).max(6);
const budget = z.number().int().min(1).max(4000).default(500);
const position = z.strictObject({ vertex: id, edge: id });
const cursor = z.strictObject({
  query: z.string().max(1600),
  revision,
  positions: z.array(position.nullable()).min(1).max(6),
});
export function reply(value: unknown, isError = false) {
  return { isError, content: [{ type: "text" as const, text: JSON.stringify(value) }] };
}
export const readOnly = { readOnlyHint: true, openWorldHint: false };

export function registerReads(server: McpServer, call: Call) {
  const read = (name: string, operation: string, description: string, shape: z.ZodRawShape) =>
    server.registerTool(
      name,
      { description, inputSchema: z.strictObject(shape), annotations: readOnly },
      async (args) => {
        const result = await call(operation, args);
        return reply(result, !result.ok);
      },
    );
  read(
    "graph_stats",
    "stats",
    "Counts, graph revision, physical SQLite bytes and query row counters.",
    {},
  );
  read(
    "list_vertices",
    "vertices",
    "Browse vertices in ID order, optionally by label. Resume with next and revision.",
    { ...page, label: id.optional() },
  );
  read("list_edges", "edges", "Browse relationship records. Resume with next and revision.", page);
  read(
    "find_vertices",
    "find",
    "Exact indexed scalar property lookup. Optionally restrict to a label.",
    {
      ...page,
      label: id.optional(),
      property: z.string().min(1).max(128),
      value: z.union([z.string().max(4096), z.number(), z.boolean(), z.null()]),
    },
  );
  read(
    "get_entities",
    "getMany",
    "Hydrate IDs at an optional revision. Missing IDs return null in input order.",
    {
      ids: z.array(id).min(1).max(16),
      kind,
      revision: revision.optional(),
    },
  );
  read(
    "neighbors",
    "neighbors",
    "List directed edges and optionally peer vertices. Carry next as after and reuse revision.",
    {
      id,
      ...step,
      peer: id.optional(),
      includeVertices: z.boolean().default(false),
      after: position.optional(),
      revision: revision.optional(),
      limit,
    },
  );
  read(
    "walk",
    "walk",
    "Find distinct endpoints across ordered relationship types with per-hop costs. For larger results use path_page and deduplicate endpoints.",
    {
      id,
      steps,
      budget: z.number().int().min(1).max(512).default(500),
    },
  );
  read(
    "shortest_path",
    "traverse",
    "Find one shortest path along one relationship type within a depth and edge budget.",
    {
      id,
      target: id,
      ...step,
      depth: z.number().int().min(1).max(6).default(3),
      budget,
    },
  );
  read(
    "path_page",
    "pathPage",
    "Return evidence paths and edge IDs. Even an empty page may have next. Continue with the same revision until next is null. Restart on conflict.",
    {
      id,
      steps,
      limit: z.number().int().min(1).max(32).default(16),
      budget,
      after: cursor.optional(),
      revision: revision.optional(),
    },
  );
  read(
    "changes",
    "changes",
    "Commit summaries after since. Resume from the last returned revision until caught up. Expired history requires a fresh baseline.",
    {
      since: revision,
      limit: z.number().int().min(1).max(4).default(4),
    },
  );
}
