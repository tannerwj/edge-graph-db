# Edge Graph changelog

## 0.9.0

Edge Graph runs a property graph database and browser explorer in your Cloudflare account. Each graph has its own SQLite-backed Durable Object, transaction history and revocable access grants.

### What you can do

- Model dependencies with labeled vertices, directed relationships and indexed scalar properties. Explore the built-in sample or connect a private graph.
- Query through HTTPS, the CLI or a typed Worker binding. Follow a shortest path, walk a sequence of relationship types or page through every matching path at a single revision.
- Review and commit ordered batches atomically. Reuse the same request ID and payload to recover the original receipt. Follow the change feed or export a fixed revision while writes continue.
- Connect an MCP client to a single graph. Start with twelve read tools. Enable preview, apply and receipt lookup for writers when needed.

### Changes since 0.8.0-rc.1

- A path page can check a relationship at each endpoint. The result includes the distinct endpoints missing that relationship on the page. ID-only lookups and separate batch presence checks are also available.
- Previews accept the revision of the original read. A stale edit fails before review. A caller can check a retained receipt after the signed preview expires.
- The explorer opens a connected graph in one request and offers operations for the current role. The CLI can stream path pages using a saved grant.
- SQL profiles show call counts alongside rows read and written. The [verification results](docs/VERIFICATION.md#mcp-persona-workload) describe the workload and the tradeoffs for large inserts.

### Install or upgrade

For a fresh deployment, follow the [installation guide](docs/INSTALL.md). The source archive includes the database, explorer, typed client and optional Workers. Use Node 24 for the local tools.

For an existing installation, verify a backup and preserve the Worker names, Durable Object namespace and secrets. Deploy the database first. Verify a known relationship with an existing grant, then deploy the MCP Worker. Reverse that order for a code rollback. [Upgrade and rollback](docs/OPERATIONS.md#upgrade-and-roll-back)

### Operating limits

Transactions are atomic within one graph. Changes and receipts cover the most recent 4,096 commits. A missing receipt can mean it aged out. A preview lasts ten minutes. If a graph changes while paging through paths, restart the investigation at the new revision. [API limits](docs/API.md) · [MCP permissions and limits](docs/MCP.md)
