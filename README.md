# Edge Graph

Edge Graph is a self-hosted property graph database for Cloudflare. Store entities as vertices and relationships as directed, typed edges. Ask which services depend on a package, follow the edges that explain the answer, and find the affected services without an owner. Each named graph has its own SQLite-backed Durable Object and revocable credentials.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tannerwj/edge-graph-db)

## Try the dependency graph

Use Node 24 and npm. Start from a checkout or a [verified source archive](docs/INSTALL.md#verify-a-release-archive).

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
| Optional MCP Worker | Connect a client to one graph. Twelve read tools cover discovery, lookup, paths, ownership checks and changes. Write-enabled deployments add preview, apply and receipt lookup for callers with a write grant. [MCP setup and tool reference](docs/MCP.md) |

## What’s in 0.9.0

- **Investigate missing relationships.** Add `check` to a path query to find services without owners on the same page as the evidence. The [CLI](docs/API.md#page-through-matching-paths) can stream every page with a saved read grant.
- **Recover from a lost response.** Use [`transaction_status`](docs/MCP.md#review-a-write) with the original reviewed batch to confirm a retained commit even after the preview expires. The check never applies a write.
- **Inspect and edit a graph.** The explorer loads counts, records and permissions in one request. Preview an edit, review the proposed transaction and check its receipt without retyping the batch.
- **Measure work per request.** The query profile includes SQL calls alongside rows read and written. Shortest-path searches batch ordered index scans. Bulk vertex writes share lookups and index updates.

On the hosted staging [MCP persona workload](docs/VERIFICATION.md#mcp-persona-workload), an incident responder collected all 838 production paths across 768 services and identified 27 ownership gaps in nine calls, down from 21 with 0.8.0.

[Release notes and upgrade guidance](CHANGELOG.md) · [Download releases](https://github.com/tannerwj/edge-graph-db/releases)

## Deploy in your account

The deploy button installs the database and explorer. Choose an unused Worker name and supply two independent secrets generated with `openssl rand -hex 32`. **OWNER_KEY** administers the installation. **GRANT_SIGNING_KEY** signs graph-scoped credentials. Store both in your password manager and issue separate grants for applications. Deploy the optional MCP Worker after the database. [Installation guide](docs/INSTALL.md)

Each graph commits independently. Client location, relationship fan-out and concurrent traffic on the busiest graph affect latency. Before serving production traffic, check `/ready`, verify a known relationship with an application grant, and restore a backup into a separate graph. [Operating limits and benchmarks](docs/PERFORMANCE.md) · [Monitoring, upgrades and recovery](docs/OPERATIONS.md) · [Release verification](docs/VERIFICATION.md)

## Feedback and contributions

[Report a bug or request an improvement](https://github.com/tannerwj/edge-graph-db/issues/new/choose) · [Ask a question or share feedback](https://github.com/tannerwj/edge-graph-db/discussions) · [Report a security vulnerability privately](https://github.com/tannerwj/edge-graph-db/security/advisories/new)

[Architecture](docs/ARCHITECTURE.md) · [Contributor guide](docs/CONTRIBUTING.md) · [Security policy](docs/SECURITY.md)

## License

[MIT](LICENSE) © 2026 Tanner Johnson.
