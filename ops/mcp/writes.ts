import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { canonical } from "../../src/input";
import { id, reply, type Call } from "./tools";

const properties = z.record(z.string(), z.unknown()).optional();
const operations = z
  .array(
    z.discriminatedUnion("op", [
      z.strictObject({
        op: z.literal("putVertex"),
        id,
        labels: z.array(id).max(8).optional(),
        properties,
      }),
      z.strictObject({ op: z.literal("putEdge"), id, from: id, type: id, to: id, properties }),
      z.strictObject({ op: z.literal("deleteVertex"), id }),
      z.strictObject({ op: z.literal("deleteEdge"), id }),
    ]),
  )
  .min(1)
  .max(8);
const handle = z.strictObject({
  requestId: z.uuid(),
  revision: z.number().int().nonnegative(),
  expires: z.number().int().positive(),
  signature: z.string().regex(/^[0-9a-f]{64}$/),
});
type Plan = Omit<z.infer<typeof handle>, "signature">;
const utf8 = new TextEncoder();
function message(graph: string, grant: string, plan: Plan, ops: unknown) {
  return canonical(["edge-graph-mcp-preview-v1", graph, grant, plan, ops]);
}
async function sign(secret: string, value: string) {
  const key = await crypto.subtle.importKey(
    "raw",
    utf8.encode(secret),
    { name: "HMAC", hash: "SHA-256" },
    false,
    ["sign"],
  );
  const bytes = await crypto.subtle.sign("HMAC", key, utf8.encode(value));
  return Array.from(new Uint8Array(bytes), (b) => b.toString(16).padStart(2, "0")).join("");
}
export function registerWrites(
  server: McpServer,
  call: Call,
  graph: string,
  principal: string,
  secret: string,
) {
  server.registerTool(
    "preview_transaction",
    {
      description:
        "Validate an ordered batch against the live graph in a rolled-back transaction. Compare before and after by ID. For edits based on a read, pass that read’s revision as ifRevision. Review replacements and removals before applying. The handle lasts 10 minutes.",
      inputSchema: z.strictObject({
        operations,
        ifRevision: z.number().int().nonnegative().optional(),
      }),
      annotations: { readOnlyHint: true, openWorldHint: false },
    },
    async ({ operations: ops, ifRevision }) => {
      const answer = await call("preview", {
        operations: ops,
        ...(ifRevision === undefined ? {} : { ifRevision }),
      });
      if (!answer.ok) return reply(answer, true);
      if (ifRevision !== undefined && answer.result.revision !== ifRevision)
        return reply(
          {
            ok: false,
            status: 409,
            error: { code: "conflict", message: "Read the records again before previewing." },
          },
          true,
        );
      const plan = {
        revision: Number(answer.result.revision),
        requestId: crypto.randomUUID(),
        expires: Date.now() + 600_000,
      };
      const signature = await sign(secret, message(graph, principal, plan, ops));
      return reply({ ...answer, preview: { ...plan, signature } });
    },
  );
  server.registerTool(
    "apply_transaction",
    {
      description:
        "Commit the exact reviewed operations at the preview revision. Retry an uncertain response using the identical handle, credential and operations before expiry.",
      inputSchema: z.strictObject({ preview: handle, operations }),
      annotations: {
        readOnlyHint: false,
        destructiveHint: true,
        idempotentHint: true,
        openWorldHint: false,
      },
    },
    async ({ preview, operations: ops }) => {
      const { signature, ...plan } = preview;
      const expected = await sign(secret, message(graph, principal, plan, ops));
      if (!crypto.subtle.timingSafeEqual(utf8.encode(expected), utf8.encode(signature)))
        return reply(
          {
            error: {
              code: "invalid_preview",
              message: "Preview does not match this grant or batch.",
            },
          },
          true,
        );
      if (Date.now() >= plan.expires)
        return reply(
          {
            error: {
              code: "expired_preview",
              message: "Check changes before making a new preview.",
            },
          },
          true,
        );
      const answer = await call("transact", {
        operations: ops,
        ifRevision: plan.revision,
        requestId: plan.requestId,
      });
      return reply(answer, !answer.ok);
    },
  );
}
