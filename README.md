# Edge Graph

Edge Graph is a self-hosted property graph database for Cloudflare. Store entities as vertices and relationships as directed, typed edges. Ask which services depend on a package, follow the edges that explain the answer, and find the affected services without an owner. Each named graph has its own SQLite-backed Durable Object and revocable credentials.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tannerwj/edge-graph-db)

## Try the dependency graph

With Node 24 and npm installed, run these commands from a checkout.

```sh
npm ci
node scripts/setup.mjs
npm run dev
```

Open the URL printed by the CLI and select **Checkout** in the read-only example. Its outgoing dependencies are **Event stream**, **Identity** and **Ledger**. You can also query the example from a second terminal. Use the origin printed by the CLI if it differs from the one below.

```sh
curl --json '{"id":"checkout","type":"DEPENDS_ON","includeVertices":true}' \
  http://localhost:5173/example/neighbors
```

The response contains the three edges, their peer vertices, the graph revision and the SQL row counts. To create a private graph, select **Connect graph**, enter a graph name and use the local owner key from `.local/local.json`. [Create your first relationship](docs/INSTALL.md#your-first-relationship)

![Edge Graph explorer showing service relationships and the selected vertex](docs/images/explorer.png)

## Choose an interface

| Interface | What it gives you |
| --- | --- |
| Explorer | Browse vertices and edges, inspect neighbors, run queries and edit a connected graph. |
| HTTPS and CLI | Query from any HTTP client, commit an atomic batch, follow the change feed, export a fixed revision and restore it into a new graph. [API reference](docs/API.md) |
| TypeScript Worker binding | Call the database through a private service binding with the same graph grants and revision checks. [Typed client](client/index.ts) |
| Optional MCP Worker | Connect a client to one graph. Twelve read tools cover discovery, lookup, paths, ownership checks and changes. Write-enabled deployments add transaction preview and apply for callers with a write grant. [MCP setup and tool reference](docs/MCP.md) |

## What’s in 0.8.0

- **Inventory queries.** Filter by label and typed scalar property, then page through up to 100 matching vertex IDs per call. Batch-check a directed relationship for up to 64 IDs at one revision. The result distinguishes an absent vertex from an existing vertex with no matching edge.
- **Dependency investigations.** Use a typed walk for distinct endpoints, a shortest-path query for one route, or a revision-pinned path page for evidence with every edge ID. The MCP guide and impact prompt support ownership investigations. Short paths can return up to 96 results per MCP call.
- **Reviewed writes.** Preview up to eight ordered changes and inspect their before-and-after records. Pass the revision from the original read to catch intervening edits before review. Apply the signed preview once, and retry the same handle after a lost acknowledgement. [Preview and apply](docs/MCP.md#review-a-write)

On a staged inventory of 768 services, an MCP client collected all 838 production dependency paths and identified 27 ownership gaps in 21 calls, down from 55. An inventory audit returned the same 256 IDs in three calls, down from 32. [Workload and measurements](docs/VERIFICATION.md#mcp-persona-workload)

## Deploy in your account

The deploy button installs the database and explorer. Choose an unused Worker name and supply two independent secrets generated with `openssl rand -hex 32`. **OWNER_KEY** administers the installation. **GRANT_SIGNING_KEY** signs graph-scoped credentials. Store both in your password manager and issue separate grants for applications. Deploy the optional MCP Worker after the database. [Installation guide](docs/INSTALL.md)

Each graph commits independently. Client location, relationship fan-out and concurrent traffic on the busiest graph affect latency. Before serving production traffic, check `/ready`, verify a known relationship with an application grant, and restore a backup into a separate graph. [Operating limits and benchmarks](docs/PERFORMANCE.md) · [Monitoring, upgrades and recovery](docs/OPERATIONS.md) · [Release verification](docs/VERIFICATION.md)

## Feedback and contributions

[Report a bug or request an improvement](https://github.com/tannerwj/edge-graph-db/issues/new/choose) · [Ask a question or share feedback](https://github.com/tannerwj/edge-graph-db/discussions) · [Report a security vulnerability privately](https://github.com/tannerwj/edge-graph-db/security/advisories/new)

[Architecture](docs/ARCHITECTURE.md) · [Contributor guide](docs/CONTRIBUTING.md) · [Security policy](docs/SECURITY.md)

## License

[MIT](LICENSE) © 2026 Tanner Johnson.
