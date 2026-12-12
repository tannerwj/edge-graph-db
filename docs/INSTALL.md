# Install and connect

For a quick start, use the dashboard. To install a specific version, use the release archive and CLI.

## Verify a release archive

Download the versioned `edge-graph-db-0.9.0.tar.gz` and `SHA256SUMS` assets from the same [GitHub release](https://github.com/tannerwj/edge-graph-db/releases). The checksum covers the named asset. GitHub generates its own source archives separately.

```sh
shasum -a 256 -c SHA256SUMS
```

Continue only if the archive reports `OK`. On Linux you can also use `sha256sum -c SHA256SUMS`. Extract the verified file into a fresh directory.

```sh
tar -xzf edge-graph-db-0.9.0.tar.gz
cd edge-graph-db-0.9.0
npm ci
```

To try the explorer locally, run `node scripts/setup.mjs` and `npm run dev`. Open the URL printed by the CLI. Local use requires no Cloudflare account.

## Cloudflare dashboard

The deploy button imports this repository into your Git account and deploys the Worker, explorer assets and a SQLite Durable Object namespace. Choose a new Worker name for a fresh installation. The core database requires neither an external database nor a custom domain. Enable the workers.dev subdomain in your account if Cloudflare prompts for it.

Generate two independent secrets using `openssl rand -hex 32` twice. Save the values in your password manager. Enter the first as **OWNER_KEY**, which administers all graphs in the installation, and the second as **GRANT_SIGNING_KEY**, which signs per-graph credentials. Keep the default build and deployment commands. After deployment, open the Worker hostname and check that `GET /ready` returns `"ready": true`. Subsequent builds from your linked repository update the same installation. [Cloudflare deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)

## Install with the CLI

Use Node 24. Run `npm ci` in the source directory if you have not already done so. For an upgrade, first restore your existing ignored configuration under `.local/` from your password manager and confirm the target Worker name. Running setup in a fresh directory generates new credentials. Create a personal Cloudflare CLI profile once, then bind the checkout to that profile and verify the account.

```sh
npm exec -- cf auth create personal
npm exec -- cf auth activate personal "$(pwd -P)"
npm exec -- cf auth whoami
node scripts/setup.mjs YOUR_CLOUDFLARE_ACCOUNT_ID
npm run deploy -- staging --dry-run
```

The dry run checks the pinned account, runs the project checks and builds the Worker without uploading it. Confirm the printed Worker name and SQLite binding. Set `GRAPH_WORKER_NAME` before the dry run to change the default base name, `edge-graph-db`. Keep the same setting for deployment.

```sh
npm run deploy -- staging
```

For production, run `npm run deploy -- production`. Staging appends `-staging`. Each environment has its own keys and storage. The release script verifies the account, checks the build and SQLite binding, and deploys the inspected output. Back up the generated keys under `.local/` in your password manager.

## Your first relationship

Start a local Worker with `node scripts/setup.mjs` and `npm run dev`. In a second terminal, set `GRAPH_URL` to the URL the CLI printed. For a hosted installation, use its HTTPS origin and either the matching stage key file or an owner key supplied through `GRAPH_KEY`.

```sh
export GRAPH_URL=http://localhost:5173
export GRAPH_KEY_FILE=.local/local.json

npm run graph -- query inventory transact '{"requestId":"seed-1","ifRevision":0,"operations":[{"op":"putVertex","id":"checkout"},{"op":"putVertex","id":"payments"},{"op":"putEdge","id":"checkout-payments","from":"checkout","to":"payments","type":"DEPENDS_ON"}]}'
npm run graph -- query inventory neighbors '{"id":"payments","direction":"in","type":"DEPENDS_ON"}'
```

The incoming page contains the edge from `checkout` to `payments`. Repeating the same transaction with the same credential and request ID returns its original receipt. Use the installation owner credential to call **issueKey** and give an application a read or write grant for this graph. Save the token at issuance. The owner can call **revokeKey** to end its access.

For Worker-to-Worker calls, bind the database Worker as a service. Import `bindGraph` from the [typed client](../client/index.ts) and call `bindGraph(env.DB, "inventory", env.GRAPH_KEY)`. The graph authorization and operation contract also apply over RPC. [API reference](API.md)

## Connect additional clients

The button deploys the explorer and database API together. To connect an MCP client, deploy the optional Worker from the same checkout and bind it to the database Worker in your account. Set its graph name at deployment and give each client its own graph grant. Start with the read tools and enable reviewed writes when a client needs them. [MCP installation and client settings](MCP.md)

To upgrade an existing installation, keep its Worker name, Durable Object namespace and signing secrets. Deploy the database first, then update each MCP Worker that uses it. Verify the served versions and check a known record through the same interface your application uses. [Upgrade and rollback](OPERATIONS.md#upgrade-and-roll-back)
