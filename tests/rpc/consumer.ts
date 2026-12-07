import { WorkflowEntrypoint, type WorkflowStep, type WorkflowEvent } from "cloudflare:workers";
import { bindGraph, type GraphBinding, type Mutation } from "../../client/index";
interface Env {
  DB: GraphBinding;
  GRAPH_KEY: string;
  GRAPH_ID: string;
  BENCH_GRAPH: string;
  BENCH_KEY: string;
}
export class Verify extends WorkflowEntrypoint<Env> {
  override async run(_event: WorkflowEvent<unknown>, step: WorkflowStep) {
    await step.do("commit and traverse", async () => {
      const call = bindGraph(this.env.DB, this.env.GRAPH_ID, this.env.GRAPH_KEY);
      const operations: Mutation[] = [
        { op: "putVertex", id: "source" },
        { op: "putVertex", id: "destination" },
        { op: "putEdge", id: "edge", from: "source", to: "destination", type: "LINK" },
        { op: "putEdge", id: "owner", from: "source", to: "source", type: "OWNS" },
      ];
      const receipt = await call("transact", { requestId: "rpc-seed", operations });
      if (!receipt.ok) throw Error("RPC commit failed: " + receipt.error.code);
      const page = await call("neighbors", { id: "source", type: "LINK" });
      if (!page.ok || page.result.items[0]?.to !== "destination")
        throw Error("RPC neighbor differed.");
      const steps = [{ type: "LINK", direction: "in" as const }, { type: "OWNS" }];
      const walk = await call("walk", { id: "destination", steps });
      if (!walk.ok || walk.result.endpoints.join(",") !== "source" || walk.result.expanded !== 2)
        throw Error("RPC typed walk differed.");
      const limited = await call("walk", { id: "destination", steps, budget: 1 });
      if (
        limited.ok ||
        limited.status !== 422 ||
        limited.error.details?.hops[1]?.edgesExamined !== 1
      )
        throw Error("RPC budget diagnostics differed.");
      const proof = await call("transact", {
        requestId: "rpc-proof",
        operations: [
          {
            op: "putVertex",
            id: "proof",
            properties: { transport: "service-binding", neighbor: "destination" },
          },
        ],
      });
      if (!proof.ok) throw Error("RPC continuity proof failed.");
      return proof.result.revision;
    });
    return step.do("measure warm service binding reads", async () => {
      const call = bindGraph(this.env.DB, this.env.BENCH_GRAPH, this.env.BENCH_KEY);
      const times: number[] = [];
      for (let i = 0; i < 105; i++) {
        const start = Date.now();
        const answer = await call("neighbors", { id: "hub", type: "USES", limit: 50 });
        const ms = Date.now() - start;
        if (
          !answer.ok ||
          answer.result.items.length !== 50 ||
          answer.result.items.some((e, j) => e.to !== "v" + String(j).padStart(4, "0"))
        )
          throw Error("Incorrect graph page.");
        if (i >= 5) times.push(ms);
      }
      times.sort((a, b) => a - b);
      return { reads: times.length, p50Ms: times[49], p95Ms: times[94], p99Ms: times[98] };
    });
  }
}
export default {
  fetch() {
    return new Response(null, { status: 404 });
  },
};
