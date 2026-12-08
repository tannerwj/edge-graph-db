# Edge Graph

A self-hosted property graph database on Cloudflare Workers. Store services, packages, teams, or other entities as vertices, then follow their typed relationships through HTTPS, a Worker binding, or the built-in explorer.

[![Deploy to Cloudflare](https://deploy.workers.cloudflare.com/button)](https://deploy.workers.cloudflare.com/?url=https://github.com/tannerwj/edge-graph-db)

**Try the dependency graph.** Open the explorer, select **Checkout**, and inspect its dependencies. The example is read-only. Connect to a graph of your own to add a service, link it to a package, and ask which services would be affected by a package change.

![Edge Graph explorer showing service relationships and the selected vertex](docs/images/explorer.png)

## Run locally

With Node 24 and npm installed, run these commands from a checkout.

```sh
npm ci
node scripts/setup.mjs
npm run dev
```

Open the URL printed by the CLI. Choose **Connect graph**, enter a graph name and paste the owner key from `.local/local.json`. A new graph starts empty at revision zero.

## Deploy in your account

Generate two independent keys with `openssl rand -hex 32`, running it once for each key. Save them in your password manager. Click **Deploy to Cloudflare**, choose an unused Worker name, and enter the keys as **OWNER_KEY** and **GRANT_SIGNING_KEY**. Visit `/ready` on the deployed hostname to verify that the Worker can reach storage. [Installation and first query](docs/INSTALL.md)

## What you can build

| Need | Edge Graph operation |
| --- | --- |
| Commit a service and its dependencies together | Atomic transactions with revision checks and idempotent retry |
| Find the services using a package | Indexed incoming and outgoing edges, typed multi-hop walks and shortest paths |
| Connect an MCP client to a graph | [Explore relationships, trace impact, preview edits and commit reviewed batches](docs/MCP.md) |
| Inspect a busy hub | Ordered, revision-pinned pages with optional peer vertices |
| Give an application access to one tenant | Named graphs and revocable read or write credentials |
| Recover a graph while writes continue | Fixed-revision exports, resumable restore and optional scheduled R2 backups |

Each graph lives in one SQLite-backed Durable Object. This gives each graph a single transaction boundary. It also makes client distance from the graph owner matter. The query interface supports bounded traversals and an anchored one-hop MATCH subset. The current release candidate is intended for supervised pilots. [Workload measurements and limits](docs/PERFORMANCE.md)

## Documentation

[Installation](docs/INSTALL.md) · [API reference](docs/API.md) · [Architecture](docs/ARCHITECTURE.md) · [Operations and recovery](docs/OPERATIONS.md) · [Verification](docs/VERIFICATION.md)

## Feedback and contributions

[Report a bug or request an improvement](https://github.com/tannerwj/edge-graph-db/issues/new/choose) · [Ask a question or share feedback](https://github.com/tannerwj/edge-graph-db/discussions) · [Report a security vulnerability privately](https://github.com/tannerwj/edge-graph-db/security/advisories/new)

Code and documentation contributions are welcome. [Contributor guide](docs/CONTRIBUTING.md) · [Security policy](docs/SECURITY.md)

## License

[MIT](LICENSE) © 2026 Tanner Johnson.
