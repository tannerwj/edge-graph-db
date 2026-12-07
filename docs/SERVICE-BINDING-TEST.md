# Hosted service-binding verification

This optional cf project is a private Worker that exports an on-demand Workflow. It exercises the typed client from a separate deployed Worker. The database itself has no dependency on Workflows.

Run the HTTPS staging benchmark first. Keep its graph ID. Create a fresh verification graph and issue it a graph-scoped write token. Issue a separate read token on the benchmark graph. Put the two secrets in a private JSON file outside this test directory under the names GRAPH_KEY and BENCH_KEY. Set RPC_TARGET to the staging Worker name, RPC_GRAPH_ID to the verification graph ID, BENCH_GRAPH to the benchmark graph ID and CLOUDFLARE_ACCOUNT_ID to the verified account.

From `tests/rpc`, install the dependencies or link node_modules to the root project's installed node_modules. Verify the selected cf profile from this directory. Dry-run the deployment with the private secrets file, inspect the binding target, then deploy the inspected version. The Worker has no public hostname. The names edge-graph-db-rpc-verification (Worker) and edge-graph-rpc-verification (Workflow) must be available or owned by this test.

```sh
../../node_modules/.bin/cf deploy --dry-run --secrets-file /absolute/private/verification.json
../../node_modules/.bin/cf deploy --prebuilt --secrets-file /absolute/private/verification.json
../../node_modules/.bin/cf workflows instances create edge-graph-rpc-verification --instance-id manual-check
../../node_modules/.bin/cf workflows instances get manual-check --workflow-name edge-graph-rpc-verification
```

A completed instance returns 100 verified reads and three latency percentiles. The write graph also contains the vertex proof. Read it through the public HTTPS API using a credential for that graph. After verification, revoke both graph tokens, remove this test Workflow and Worker, and verify that the main staging Worker still exists. Use a new instance ID for subsequent runs.
