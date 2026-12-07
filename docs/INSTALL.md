# Install and connect

## Cloudflare dashboard

The deploy button imports this repository into your Git account and deploys the Worker, explorer assets and a SQLite Durable Object namespace. Choose a new Worker name for a fresh installation. The core database requires neither an external database nor a custom domain. Enable the workers.dev subdomain in your account if Cloudflare prompts for it.

Generate two independent secrets using `openssl rand -hex 32` twice. Save the values in your password manager. Enter the first as **OWNER_KEY**, which administers all graphs in the installation, and the second as **GRANT_SIGNING_KEY**, which signs per-graph credentials. Keep the default build and deployment commands. After deployment, open the Worker hostname and check that `GET /ready` returns `"ready": true`. Subsequent builds from your linked repository update the same installation. [Cloudflare deploy buttons](https://developers.cloudflare.com/workers/platform/deploy-buttons/)

## Install with the CLI

Use Node 24. Run `npm ci` before the commands below. Create a personal Cloudflare CLI profile once, then bind the checkout to that profile and verify the account.

```sh
npm exec -- cf auth create personal
npm exec -- cf auth activate personal "$(pwd -P)"
npm exec -- cf auth whoami
node scripts/setup.mjs YOUR_CLOUDFLARE_ACCOUNT_ID
npm run deploy -- staging
```

For production, run `npm run deploy -- production`. Set `GRAPH_WORKER_NAME` before both deployments to choose a different base name. Staging appends `-staging`. Each environment has its own keys and storage. The release script verifies the account, checks the build and SQLite binding, and deploys the inspected output. Back up the generated keys under `.local/` in your password manager.

## Your first relationship

Start a local Worker with `node scripts/setup.mjs` and `npm run dev`. In a second terminal, set `GRAPH_URL` to the URL the CLI printed. For a hosted installation, use its HTTPS origin and either the matching stage key file or an owner key supplied through `GRAPH_KEY`.

```sh
export GRAPH_URL=http://localhost:5173
export GRAPH_KEY_FILE=.local/local.json

npm run graph -- query inventory transact '{"requestId":"seed-1","ifRevision":0,"operations":[{"op":"putVertex","id":"checkout"},{"op":"putVertex","id":"payments"},{"op":"putEdge","id":"checkout-payments","from":"checkout","to":"payments","type":"DEPENDS_ON"}]}'
npm run graph -- query inventory neighbors '{"id":"payments","direction":"in","type":"DEPENDS_ON"}'
```

The incoming page contains the edge from `checkout` to `payments`. Repeating the same transaction with the same credential and request ID returns its original receipt. Applications can use **issueKey** to receive access to one graph. Save the token at issuance. Use **revokeKey** to end its access.

For Worker-to-Worker calls, bind the database Worker as a service. Import `bindGraph` from the [typed client](../client/index.ts) and call `bindGraph(env.DB, "inventory", env.GRAPH_KEY)`. The graph authorization and operation contract also apply over RPC. [API reference](API.md)
