# Verify an installation

Run the project checks from the root on Node 24. The API and browser suites use a local Cloudflare runtime and unique graph names.

```sh
npm ci
node scripts/setup.mjs
npm run typecheck
npm run gates
npm run secrets
npm run test:local
npm run test:button
npm run build
```

The browser driver uses installed Chrome by default. For bundled Chromium, run `npx playwright install chromium` and set `CHROME_CHANNEL=chromium`. The button test uses the root Wrangler configuration, generated assets, a real SQLite-backed object and a browser. The checkout deployment suite uses the project-pinned cf CLI.

The tests exercise public operations at the smallest boundary that can expose a failure. The HTTP suite checks ordering, budget exhaustion, authorization, revision conflicts and rollback against SQLite. A separately maintained in-memory graph checks seeded write histories. Browser checks cover the explorer and credential lifetime. Narrow checks cover malformed archives, receipt freshness, key rotation and failed multipart uploads. An independent expected edge or value supplements export and restore round trips.

## Hosted smoke test

Set `GRAPH_URL` to the deployed HTTPS origin and provide `GRAPH_KEY_FILE` or `GRAPH_KEY`. Set `EXPECT_VERSION` to the uploaded Worker version ID. Run `npm run smoke` against a disposable staging installation. It creates a graph, writes two vertices and an edge, queries through a scoped grant, checks atomic rollback and revokes the grant. For a host protected by Cloudflare Access, supply `GRAPH_ACCESS_FILE` with the matching `domain` and a `token` object containing `client_id` and `client_secret`. [Private service-binding verification](SERVICE-BINDING-TEST.md)

## Persistence drills

After `npm run build`, run `node research/release/faults.mjs`, `node research/release/restore-boundary.mjs` and `node research/release/restart.mjs`. These use isolated local storage to exercise storage failures, interrupted restore beyond receipt retention and restart during an active backup. Reserve load generators for a disposable staging fleet. Use independent expected results, record the client region and distinguish missed starts from completed queries. [Benchmark results](PERFORMANCE.md)

## MCP integration

The optional Worker has a separate SDK-client integration suite. Install its locked dependencies with `npm ci --prefix ops/mcp` and run `npm run test:mcp` from the repository root. The hosted staging verification of 0.8.0-rc.1 recovered all 72 expected production services in seven evidence pages and identified the service missing an owner. Those pages consumed 128 graph query row reads and seven additional authorization row reads. The workload used 74 service records with 72 affected, a page size of 11 and a page work budget of 25. This is a correctness fixture. [MCP setup and operations](MCP.md)
