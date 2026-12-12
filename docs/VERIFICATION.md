# Verify an installation

Run the project checks from the root on Node 24. The API and browser suites use a local Cloudflare runtime and unique graph names.

```sh
npm ci
npm ci --prefix ops/mcp
node scripts/setup.mjs
npm run typecheck
npm run gates
npm run secrets
npm run test:local
npm run test:button
npm run test:mcp
npm run size
npm run cycles
npm run deadcode
```

The MCP suite builds both Workers and exercises graph-scoped reads, write previews, replay and the persona workload. It also checks that a write grant can only use read tools on a read-only MCP deployment with a retained signing secret.

Run the size check after the MCP suite builds both Workers and the explorer. It also measures the deploy button’s Wrangler build. The cycle check treats the runtime-provided `cloudflare:workers` module as external. The dependency check uses the MCP package’s own manifest. The research load scripts use k6’s built-in modules, and the graph comparison runner loads its reference library from a separate scratch installation. These dependencies stay outside the application package.

The browser driver uses installed Chrome by default. For bundled Chromium, run `npx playwright install chromium` and set `CHROME_CHANNEL=chromium`. The button test uses the root Wrangler configuration, generated assets, a real SQLite-backed object and a browser. The checkout deployment suite uses the project-pinned cf CLI.

The tests exercise public operations at the smallest boundary that can expose a failure. The HTTP suite checks ordering, budget exhaustion, authorization, revision conflicts and rollback against SQLite. A separately maintained in-memory graph checks seeded write histories. Browser checks cover the explorer and credential lifetime. Narrow checks cover malformed archives, receipt freshness, key rotation and failed multipart uploads. An independent expected edge or value supplements export and restore round trips.

## Hosted smoke test

Set `GRAPH_URL` to the deployed HTTPS origin and provide `GRAPH_KEY_FILE` or `GRAPH_KEY`. Set `EXPECT_VERSION` to the uploaded Worker version ID. Run `npm run smoke` against a disposable staging installation. It compares the served package version with the checkout, checks readiness against the same deployment ID, creates a graph, writes two vertices and an edge, queries through a scoped grant, checks atomic rollback and revokes the grant. For a host protected by Cloudflare Access, supply `GRAPH_ACCESS_FILE` with the matching `domain` and a `token` object containing `client_id` and `client_secret`. [Private service-binding verification](SERVICE-BINDING-TEST.md)

## Persistence drills

After `npm run build`, run `node research/release/faults.mjs`, `node research/release/restore-boundary.mjs` and `node research/release/restart.mjs`. These use isolated local storage to exercise storage failures, interrupted restore beyond receipt retention and restart during an active backup. Reserve load generators for a disposable staging fleet. Use independent expected results, record the client region and distinguish missed starts from completed queries. [Benchmark results](PERFORMANCE.md)

## MCP integration

The optional Worker has a separate SDK-client integration suite. Install its locked dependencies with `npm ci --prefix ops/mcp` and run `npm run test:mcp` from the repository root. The hosted staging verification of 0.8.0-rc.1 recovered all 72 expected production services in seven evidence pages and identified the service missing an owner. Those pages consumed 128 graph query row reads and seven additional authorization row reads. The workload used 74 service records with 72 affected, a page size of 11 and a page work budget of 25. This is a correctness fixture. [MCP setup and operations](MCP.md)

## MCP persona workload

Three scripted personas exercise a synthetic production inventory on Cloudflare staging. The fixture contains 1,316 vertices and 2,775 edges, including 768 services, shared images and packages, region-specific parallel deployments, test deployments, teams that share ownership, and unassigned services. The expected services, evidence edge IDs and owners are calculated from the source inventory. Setup uses the database API. Each persona uses its own graph grant through an MCP SDK client.

| Task and measurement | 0.8.0-rc.1 | With batch tools and source-revision checks | With larger short-path pages |
| --- | ---: | ---: | ---: |
| Incident responder, MCP calls | 55 | 39 | 21 |
| Incident responder, result bytes | 228,362 | 128,977 | 122,135 |
| Incident responder, SQL rows read on successful calls | 4,206 | 2,772 | 2,602 |
| Inventory auditor, MCP calls | 32 | 3 | 3 |
| Inventory auditor, result bytes | 92,176 | 4,550 | 4,550 |
| Inventory auditor, SQL rows read on successful calls | 1,118 | 715 | 715 |
| Release manager, applicable stale preview issued | Yes | No | No |

The responder gathered all 838 production evidence paths and identified all 27 services without an owner. The initial workflow exhausted a 512-edge walk and traversed a third hop to enumerate owners. Batched presence checks answered the ownership question without retrieving identities. Raising the requested size of two-hop evidence pages from 32 to 96 removed another 18 calls. Six-hop pages still top out at 32 paths.

The auditor needed the IDs of 256 tier-one services. Fetching complete vertices also returned dashboards, contacts and objectives. The ID-only lookup returned the same sorted matches in three pages.

The release manager read a controller before a second writer added a ticket. The original preview showed the ticket disappearing and could have been applied. The scripted reviewer caught the loss and discarded the preview. Supplying the read revision now rejects the stale proposal. After rereading, the reviewer updated the release track, preserved the ticket and retried the commit with the original receipt. Both workflows took seven calls by the reviewer.

Counts exclude setup, discovery and credential management. Result bytes measure the UTF-8 tool text. SQL reads include authorization on successful tool calls. The database omits row profiles on errors. Three final hosted runs produced the same incident and audit counts. These measurements cover scripted tasks on this inventory.

### Version 0.9.0 comparison

The SDK client ran against freshly built local Workers with empty SQLite storage, then against the dedicated Cloudflare staging inventory. The counts below matched on both. The first two columns use the same `improved` workflow. The last column uses `impact`, which asks for the ownership check on each two-hop page. All three returned the same evidence and ownership gaps.

| Measurement | 0.8.0 | 0.9.0 with separate checks | 0.9.0 with page checks |
| --- | ---: | ---: | ---: |
| Incident responder, calls | 21 | 21 | 9 |
| Incident responder, result bytes | 122,135 | 122,396 | 88,926 |
| Incident responder, SQL rows read | 2,602 | 1,783 | 1,744 |
| Inventory auditor, SQL rows read in three calls | 715 | 712 | 712 |
| Release manager, SQL rows read on successful calls in the seven-call workflow | 25 | 21 | 21 |

Three hosted runs of the page-check workflow returned identical incident and audit counts. In a separate handoff check, the responder kept a cursor open while the release manager and a second writer edited the controller. The cursor returned a conflict. Restarting at the new revision produced the same evidence and ownership gaps. Another grant could neither apply the reviewed batch nor check its receipt.

The new workflow also checks the original receipt in one separate read-only call. This recovery check uses three row reads and zero writes. The release manager still verifies rejection of a stale preview, preservation of a concurrent ticket and idempotent replay.

The [local graph tests](../tests/hot-paths.test.mjs) cover larger batches. Previewing eight unchanged vertices took 16 row reads, down from 24. Inserting 128 vertices without labels or properties took 13 application SQL calls, down from 261. SQLite read 260 rows instead of 132, including temporary rows for the multi-row insert. Both versions wrote 388 rows. For previews and small edits the database inserts vertices individually to avoid that overhead. These counters measure database work. They do not predict network latency.

Run `npm run test:mcp` after installing the optional dependencies. To compare workflows locally with built bundles, run `node ops/mcp/personas/run.mjs baseline`, then repeat with `batch`, `improved` and `impact`. Each local invocation starts with fresh storage.

To exercise a dedicated staging pair, set `MCP_PERSONA_STAGING` to a private JSON configuration with `dbUrl` (HTTPS origin), `mcpUrl` (HTTPS URL ending in `/mcp`), `graph` and `ownerFile`. Each Worker name must end in `-staging`. Optional `dbAccess` and `mcpAccess` point to private Access credential files with the exact hostname in `domain` and credentials in `token.client_id` and `token.client_secret`. Set `dbDeployment` and `mcpDeployment` to check the expected Worker version IDs. The runner seeds an empty graph and updates the synthetic release controller on each run. Use a dedicated test inventory.
