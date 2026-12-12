import { createHmac, timingSafeEqual } from "node:crypto";
import { Buffer } from "node:buffer";
import { z } from "zod";
import type { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import { canonical } from "../../src/input";
import { id, readOnly, reply, type Call } from "./tools";

const properties = z.record(z.string(), z.unknown()).optional();
const batch = z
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
const previewTool = {
  description:
    "Validate an ordered batch against the live graph in a rolled-back transaction. Compare before and after by ID. For edits based on a read, pass that read’s revision as ifRevision. Review replacements and removals before applying. The handle lasts 10 minutes.",
  inputSchema: z.strictObject({
    operations: batch,
    ifRevision: z.number().int().nonnegative().optional(),
  }),
  annotations: readOnly,
};

const reviewedBatch = z.strictObject({ preview: handle, operations: batch });
const statusTool = {
  description:
    "Check whether this exact reviewed batch committed, even after preview expiry. Use the original grant. Unknown means no retained receipt. Check changes before retrying.",
  inputSchema: reviewedBatch,
  annotations: readOnly,
};
const applyTool = {
  description:
    "Commit the exact reviewed operations at the preview revision. Retry an uncertain response using the identical handle, credential and operations before expiry.",
  inputSchema: reviewedBatch,
  annotations: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: false,
  },
};

type Plan = Omit<z.infer<typeof handle>, "signature">;
type Batch = z.infer<typeof batch>;
type Reviewer = { graph: string; principal: string; secret: string };

function sign({ graph, principal, secret }: Reviewer, plan: Plan, operations: Batch) {
  const message = canonical(["edge-graph-mcp-preview-v1", graph, principal, plan, operations]);
  return createHmac("sha256", secret).update(message).digest();
}

export function registerWrites(server: McpServer, call: Call, reviewer: Reviewer) {
  server.registerTool("preview_transaction", previewTool, async (args) => {
    const answer = await call("preview", args);
    if (!answer.ok) return reply(answer);
    const revision = answer.result.revision;
    // Never issue a handle if an older database ignored the source precondition.
    if (args.ifRevision !== undefined && revision !== args.ifRevision)
      return reply({
        ok: false,
        status: 409,
        error: { code: "conflict", message: "Read the records again before previewing." },
      });
    const plan = {
      revision: Number(revision),
      requestId: crypto.randomUUID(),
      expires: Date.now() + 600_000,
    };
    const signature = sign(reviewer, plan, args.operations).toString("hex");
    return reply({ ...answer, preview: { ...plan, signature } });
  });

  async function reviewed(
    operation: "transact" | "transactionStatus",
    { preview, operations }: z.infer<typeof reviewedBatch>,
  ) {
    const { signature, ...plan } = preview;
    const expected = sign(reviewer, plan, operations);
    if (!timingSafeEqual(expected, Buffer.from(signature, "hex")))
      return reply({
        error: { code: "invalid_preview", message: "Preview does not match this grant or batch." },
      });
    if (operation === "transact" && Date.now() >= plan.expires)
      return reply({
        error: { code: "expired_preview", message: "Check changes before making a new preview." },
      });
    return reply(
      await call(operation, {
        operations,
        ifRevision: plan.revision,
        requestId: plan.requestId,
      }),
    );
  }

  server.registerTool("apply_transaction", applyTool, (args) => reviewed("transact", args));
  server.registerTool("transaction_status", statusTool, (args) =>
    reviewed("transactionStatus", args),
  );
}
