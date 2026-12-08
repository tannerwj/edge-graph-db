# Connect an MCP client to Edge Graph

The optional MCP Worker exposes one graph at `/mcp` through Streamable HTTP. Each client presents its own graph-scoped credential. The Worker reaches the database through a Cloudflare service binding. An existing database installation needs the `capabilities` and `preview` operations introduced in 0.8.0-rc.1.

## Deploy

Deploy the database first. From the repository root, install the optional Worker's dependencies and choose its target. Both Workers belong in the same Cloudflare account.

```sh
cd ops/mcp
npm ci
export CLOUDFLARE_ACCOUNT_ID='<your account ID>'
export GRAPH_WORKER='edge-graph-db'
export MCP_WORKER='edge-graph-mcp'
export MCP_GRAPH='inventory'
npx --no-install cf auth whoami
npx --no-install cf deploy --dry-run
npx --no-install cf deploy --prebuilt
```

The default deployment exposes ten read tools. To enable edits, set `MCP_WRITES=1` before building. From `ops/mcp`, generate a private signing secret and deploy the inspected build with it. Preserve this file for future deployments. Rotating the secret invalidates outstanding previews.

```sh
export MCP_WRITES=1
mkdir -p ../../.local
(umask 077; node --input-type=module -e 'import {randomBytes} from "node:crypto"; import {writeFileSync} from "node:fs"; writeFileSync("../../.local/mcp-secrets.json", JSON.stringify({PREVIEW_SECRET:randomBytes(32).toString("hex")}), {flag:"wx",mode:0o600})')
npx --no-install cf deploy --dry-run --secrets-file ../../.local/mcp-secrets.json
npx --no-install cf deploy --prebuilt --secrets-file ../../.local/mcp-secrets.json
```

Optionally set `MCP_GUIDE_FILE` to a local UTF-8 text file before the dry run. Up to 8 KiB of text is published to authenticated readers as `edgegraph://graph/guide`. Describe labels, edge directions, useful starting vertices, and what missing relationships mean. For an inventory graph, a useful convention is “Service RUNS_PROD Image, Image CONTAINS PackageVersion, and Service OWNED_BY Team.”

## Connect

Issue a separate read or write grant for each caller. From the repository root, with `GRAPH_URL` and `GRAPH_KEY_FILE` set for the database, save the result under an ignored, private path.

```sh
(umask 077; node scripts/graph.mjs query inventory issueKey '{"name":"inventory-client","role":"read"}' > .local/inventory-client.json)
```

Configure the MCP client with the URL `https://<mcp-worker-host>/mcp`, Streamable HTTP, and a custom `Authorization: Bearer <token>` header using the file's `token` field. Keep the credential in the client's secret store. A grant can read all data in its graph. Revoking its ID takes effect on the next request. This endpoint uses pre-issued bearer credentials. Clients that require interactive OAuth need another authentication integration. If your account protects the hostname with Cloudflare Access, configure the client's Access headers as well.

## Tools

| Task | Tools | Result |
| --- | --- | --- |
| Discover the graph | `graph_stats`, `list_vertices`, `list_edges`, `find_vertices` | Counts, labeled records, typed property matches and ordered pages |
| Inspect relationships | `neighbors`, `get_entities` | Directed edge pages, optional peer records and revision-pinned batch lookups |
| Investigate impact | `walk`, `shortest_path`, `path_page` | Distinct endpoints, one shortest path, or paged evidence with every relationship ID |
| Follow updates | `changes` | Commit-ordered event summaries since an exclusive revision |
| Review and commit | `preview_transaction`, `apply_transaction` | Before/after records, an expiring signed handle, and an atomic commit receipt |

The server lists both write tools only when the deployment enables writes and the caller holds a write grant. Grant administration and backups use the database API. A writer who can access that API directly retains the permissions of the underlying grant.

### Investigate a dependency

Use the `investigate_impact` prompt or ask “Which production services run an image containing codec-v1, and which services are missing an owner? Show the relationship IDs.”

1. Resolve the package ID using `find_vertices`. From that vertex, use `walk` with incoming `CONTAINS` and incoming `RUNS_PROD`.
2. Use `path_page` with the same steps to collect evidence. Follow every `next` as `after` with the original revision, including after an empty page. A null cursor marks completion. Parallel edges can yield several paths to one service.
3. Enumerate the paths with an additional outgoing `OWNED_BY` step at the same revision. Subtract the services in these paths from the affected set to find missing owners. Hydrate entity details using `get_entities` with that revision. Restart on a revision conflict.

Tool results contain the database result and its SQL cursor row counts. Each authenticated MCP request makes an additional role lookup over the service binding. Successful tool replies report that lookup separately in `profile.accessRowsRead`. Add it to `profile.rowsRead` for the total application SQL reads. The walk budget tops out at 512 examined edges. Path pages can use up to 4,000 units of work and return up to 32 paths. Budget errors carry per-hop diagnostics for walks. Use path pages to finish a large investigation. Entity pages return at most eight records and batch lookups accept up to 16 IDs. Change pages contain up to four complete revisions. The HTTP request body limit is 64 KiB.

### Review a write

Send one to eight ordered operations to `preview_transaction`. The database executes the same mutation logic used for commits inside a transaction that rolls back. The result includes the starting revision, IDs grouped by entity kind and their before/after records in matching order. Repeated edits to an ID show its initial and final states. Replacing a vertex replaces its labels and properties. Preview profiles can include rows written during the rollback simulation.

Review the result, then send the returned `preview` object and the identical operations to `apply_transaction`. The signed handle binds the batch, grant, graph, base revision, expiry and request ID. It lasts ten minutes. A concurrent commit causes a conflict. Review a fresh preview before applying changes to the newer graph. After a lost acknowledgement, retry the same handle and batch before expiry. A successful replay returns the original revision. After expiry, inspect the change history and current entities before submitting a new transaction.

## Verify locally

From the repository root, run `npm ci`, `npm ci --prefix ops/mcp`, then `npm run test:mcp`. The integration uses an MCP SDK client, a database Worker and two MCP configurations in the local runtime and real SQLite-backed graph storage. It checks discovery, traversal, revisions, scoped access, preview rollback, replay, revocation, and a dependency inventory with an independent expected result.
