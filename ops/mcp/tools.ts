import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import type EdgeGraph from "../../src/index";
import type { Query } from "../../src/operations";

export type Env = {
  DB: Pick<EdgeGraph, "execute">;
  GRAPH: string;
  GUIDE?: string;
  VERSION?: { id: string };
  MCP_WRITES?: string;
  PREVIEW_SECRET?: string;
};
type Operation = Query | "preview" | "transact" | "transactionStatus";
export type Call = (
  operation: Operation,
  args: Record<string, unknown>,
) => ReturnType<EdgeGraph["execute"]>;
export const id = z.string().regex(/^[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,95}$/);
const revision = z.number().int().nonnegative();
const limit = z.number().int().min(1).max(8).default(8);
const page = { after: id.optional(), revision: revision.optional(), limit };
const kind = z.enum(["vertex", "edge"]).default("vertex");
const step = { type: id, direction: z.enum(["in", "out"]).default("out") };
const relationship = z.strictObject(step);
const steps = z.array(relationship).min(1).max(6);
const budget = z.number().int().min(1).max(4000).default(500);
const scalar = z.union([z.string().max(4096), z.number(), z.boolean(), z.null()]);
const position = z.strictObject({ vertex: id, edge: id });
const cursor = z.strictObject({
  query: z.string().max(1600),
  revision,
  positions: z.array(position.nullable()).min(1).max(6),
});
export function reply(value: Record<string, unknown>) {
  return {
    isError: value.ok !== true,
    content: [{ type: "text" as const, text: JSON.stringify(value) }],
  };
}
export const readOnly = { readOnlyHint: true, openWorldHint: false };

function read(name: string, operation: Query, description: string, inputSchema: z.ZodObject) {
  return { name, operation, config: { description, inputSchema, annotations: readOnly } };
}

// Schemas can be shared across requests. Credentials and SDK servers cannot.
const reads = [
  read(
    "graph_stats",
    "stats",
    "Counts, graph revision, physical SQLite bytes and query row counters.",
    z.strictObject({}),
  ),
  read(
    "list_vertices",
    "vertices",
    "Browse vertices in ID order, optionally by label. Resume with next and revision.",
    z.strictObject({ ...page, label: id.optional() }),
  ),
  read(
    "list_edges",
    "edges",
    "Browse relationship records. Resume with next and revision.",
    z.strictObject(page),
  ),
  read(
    "find_vertices",
    "find",
    "Exact indexed scalar property lookup. Optionally restrict to a label.",
    z.strictObject({
      ...page,
      label: id.optional(),
      property: z.string().min(1).max(128),
      value: scalar,
    }),
  ),
  read(
    "vertex_ids",
    "vertexIds",
    "List only vertex IDs in stable order. Optionally filter by label and/or exact scalar property. Supply property and value together. Carry next and revision to continue.",
    z.strictObject({
      label: id.optional(),
      property: z.string().min(1).max(128).optional(),
      value: scalar.optional(),
      after: id.optional(),
      revision: revision.optional(),
      limit: z.number().int().min(1).max(100).default(100),
    }),
  ),
  read(
    "relationship_presence",
    "relationshipPresence",
    "Check up to 64 vertices for a directed relationship at one revision. Each input position returns connected, unconnected, or missing. Use this to find ownership gaps without enumerating all owners.",
    z.strictObject({
      ids: z.array(id).min(1).max(64),
      ...step,
      revision: revision.optional(),
    }),
  ),
  read(
    "get_entities",
    "getMany",
    "Hydrate IDs at an optional revision. Missing IDs return null in input order.",
    z.strictObject({
      ids: z.array(id).min(1).max(16),
      kind,
      revision: revision.optional(),
    }),
  ),
  read(
    "neighbors",
    "neighbors",
    "List directed edges and optionally peer vertices. Carry next as after and reuse revision.",
    z.strictObject({
      id,
      ...step,
      peer: id.optional(),
      includeVertices: z.boolean().default(false),
      after: position.optional(),
      revision: revision.optional(),
      limit,
    }),
  ),
  read(
    "walk",
    "walk",
    "Find distinct endpoints across ordered relationship types with per-hop costs. For larger results use path_page and deduplicate endpoints.",
    z.strictObject({
      id,
      steps,
      budget: z.number().int().min(1).max(512).default(500),
    }),
  ),
  read(
    "shortest_path",
    "traverse",
    "Find one shortest path along one relationship type within a depth and edge budget.",
    z.strictObject({
      id,
      target: id,
      ...step,
      depth: z.number().int().min(1).max(6).default(3),
      budget,
    }),
  ),
  read(
    "path_page",
    "pathPage",
    "Collect paths and edge IDs. Supply check to list distinct endpoints without that directed relationship in unconnected. Request limit 96 for full investigations (192 total steps per page). Keep check and steps unchanged. Resume with next and revision even after empty pages until next is null. Restart on conflict.",
    z
      .strictObject({
        id,
        steps,
        check: relationship.optional(),
        limit: z.number().int().min(1).max(96).default(16),
        budget,
        after: cursor.optional(),
        revision: revision.optional(),
      })
      .overwrite((args) => ({
        ...args,
        limit: Math.min(args.limit, Math.floor(192 / args.steps.length)),
      })),
  ),
  read(
    "changes",
    "changes",
    "Commit summaries after since. Resume from the last returned revision until caught up. Expired history requires a fresh baseline.",
    z.strictObject({
      since: revision,
      limit: z.number().int().min(1).max(4).default(4),
    }),
  ),
];

export function isReadTool(name: unknown) {
  return reads.some((tool) => tool.name === name);
}

export function registerReads(server: McpServer, call: Call) {
  for (const { name, operation, config } of reads) {
    server.registerTool(name, config, async (args) => {
      const response = await call(operation, args);
      if (
        operation === "pathPage" &&
        args.check &&
        response.ok &&
        !Array.isArray(response.result.unconnected)
      )
        return reply({
          ok: false,
          status: 503,
          error: { code: "unsupported", message: "Upgrade the database to check path endpoints." },
        });
      return reply(response);
    });
  }
}
