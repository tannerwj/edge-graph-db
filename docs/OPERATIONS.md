# Operating Edge Graph

## Monitor a deployment

Compare the software version to `GET /health`’s `version` field and the Cloudflare upload ID to its `deployment` field. Probe `GET /ready` from the client region. It reads a dedicated SQLite object. Also perform an authenticated query against a known graph and validate the expected relationship. A live process can return a successful health check during a storage outage. Track the error code and the graph affected. Shed traffic on `overloaded`. Keep a cap on outstanding requests per hot graph.

## Export and restore

Set `GRAPH_URL` to the Worker origin. Supply an owner or graph-scoped key with `GRAPH_KEY`, or set `GRAPH_KEY_FILE` to a private JSON file containing a saved `issueKey` result or an `OWNER_KEY` field. Keep backups outside your source tree or under the ignored `.local/` directory.

```sh
npm run graph -- export inventory .local/inventory.json --fixed
npm run graph -- restore inventory-restored .local/inventory.json
```

For a quiet graph, omit `--fixed` to export with a read grant. A concurrent commit can invalidate those pages. A fixed export needs a write grant and allows ongoing writes. It keeps a SQLite checkpoint beside the output. If interrupted, rerun with the same origin, graph, credential and output path within the one-hour lease. Set `--page-size 256` for larger pages. An expired lease requires a fresh export to a new path.

The portable JSON contains entity IDs, labels, relationships, properties, revision and a SHA-256 digest. Restore into an empty destination and reserve it for the restore client until verification completes. Grant IDs, history and request receipts belong to their source graph. Issue new grants before client cutover.

## Schedule private R2 backups

Create a private bucket in the intended account and a graph-specific write grant for the backup service. The fixed-backup operations require write capability. Keep the grant in an ignored mode-0600 file at `.local/backup-secrets.json` as a JSON object with one property named `GRAPH_KEY`. Use a distinct Worker name for each schedule. The exporter uses the graph Worker’s service binding, opens one fixed revision, streams 5 MiB multipart uploads, and writes the receipt after the completed object. A delayed run cannot replace a newer receipt. An active manual export can occupy the graph’s single backup slot.

From a checkout with `npm ci` completed and the cf account verified, set the following variables to your installation's values.

```sh
export CLOUDFLARE_ACCOUNT_ID="$(node -p 'require("./.local/account.json").accountId')"
export BACKUP_WORKER=my-graph-hourly-backup
export GRAPH_WORKER=my-graph-staging
export BACKUP_GRAPH=my-project
export BACKUP_BUCKET=my-private-archives
export BACKUP_CRON='0 * * * *'
cd ops/backup
test -e node_modules || ln -s ../../node_modules node_modules
../../node_modules/.bin/cf deploy --dry-run --secrets-file ../../.local/backup-secrets.json
```

Inspect the built `.cloudflare/output/v1/workers/default/worker.config.json`. Verify the Worker, graph, target Worker, bucket, disabled public host and UTC schedule. Deploy the inspected build with `../../node_modules/.bin/cf deploy --prebuilt --secrets-file ../../.local/backup-secrets.json`. The first delivery can lag deployment. Check the first published receipt. Choose an archive retention period on the bucket and test it against your recovery objective. Budget for archive storage, operations and graph queries. Graph page count must fit the scheduled invocation's limits and the one-hour lease. Keep another copy under separate administrative control if recovery from account loss is required. [Cron Triggers](https://developers.cloudflare.com/workers/configuration/cron-triggers/) · [Worker limits](https://developers.cloudflare.com/workers/platform/limits/)

From the checkout root, run the freshness probe from an independent monitor. This hourly example allows 75 minutes from snapshot opening. Set the threshold from your actual recovery objective and export duration. Route a nonzero exit to your alert destination. Monitor the monitor's last successful run as well.

```sh
set -o pipefail
node_modules/.bin/cf r2 objects get "$BACKUP_GRAPH/latest.json" --bucket-name "$BACKUP_BUCKET" |
  node scripts/check-backup.mjs "$BACKUP_GRAPH" 75
```

The receipt identifies the immutable object, digest, source revision, counts, snapshot time and publication time. Periodically download that exact object into a private file and restore it to a new graph. The digest detects changes to the archive. Restrict bucket writes independently to protect the receipt and archive together.

## Recover and switch clients

Record incident time, snapshot time, source revision, and the last acknowledged business change. Start recovery timing before downloading the archive. Restore into an empty graph with a dedicated credential and exclude other writers. If interrupted, rerun the same command and grant. The CLI verifies the input before mutation, then checks counts, revision and a full destination checksum. Restore recreates graph content. Provision fresh read and write grants at the destination.

Before cutover, use an application credential to read a known property through its index, follow a directed relationship, and repeat a business query with an independently known answer. Compare a change acknowledged after the snapshot to determine the lost suffix. Switch the application's graph ID or Worker binding and verify through the application. Record elapsed time and age of the recovered snapshot separately. The source and destination can have different revision numbers because restore uses its own transactions.

## Rotate an owner key

Fresh installations store an independent `GRANT_SIGNING_KEY` in the stage secret file. Older installations can add a separate random 32-byte or larger signing key to that file and deploy while keeping the current owner. Store both secrets in your password manager. Issue fresh graph grants, switch applications and verify a scoped read and a write before rotating the owner. Tokens issued under the old owner stop working when that owner changes. During a rolling upgrade, a read can succeed with either signature. Before switching clients, run `GRAPH_KEY_FILE=.local/staging.json node scripts/check-grant.mjs YOUR_GRAPH < .local/issued-grant.json` on each proposed replacement. Use the private JSON returned by `issueKey`. A mismatch means the grant must be replaced before rotating the owner. Revoke the unused grant, confirm propagation, and issue a replacement. The verifier prints no token.

For a routine owner rotation, change only the `OWNER_KEY` secret on the deployed Worker. The pinned CLI accepts `cf workers secrets update OWNER_KEY --worker YOUR_WORKER --body @/private/path/to/payload.json`. Use an ignored mode-0600 file with the properties `name` set to `OWNER_KEY`, `type` set to `secret_text`, and `text` containing the new owner key. Confirm the account and Worker before applying. Verify the new owner, a migrated application read and write, denial of the old owner and denial of an old owner-signed grant. Update the stage secret file after verifying the change so the next deployment retains it. Remove the transient payload. For a suspected signing-key compromise, rotate the affected signing material and revoke and replace impacted grants.

## Upgrade and roll back

Use staging with a populated graph and active writers. Record the current deployment ID, compatible rollback version and latest restorable archive. Check scoped application traffic continuously while rolling forward and back. Preserve the graph class and namespace. An active fixed backup may cross versions that both implement the same capture schema. Close it before downgrading to a version without that schema. Clients using independently signed grants require a server version that verifies them. Keep compatible credentials available through the rollback window. Code rollback leaves committed graph content in place. Use verified restoration to a separate destination for data recovery.


### Update a paired MCP Worker

1. Deploy the database with its existing namespace and credentials. Verify `/ready` and run `vertexIds` and `relationshipPresence` with a scoped read grant against known data.
2. Deploy the MCP Worker from the same revision with the intended graph, database binding and write setting. The MCP initialization response reports the software version in `serverInfo.version`. The `X-Edge-Graph-MCP-Version` response header identifies the Cloudflare deployment.
3. List the tools with a read grant and run a known query. A read-only deployment exposes twelve read tools even to a writer. A write-enabled deployment with a valid signing secret exposes three additional tools to a writer. Check `transaction_status` with the reviewed arguments if an acknowledgement is lost. Preserve `PREVIEW_SECRET` to keep unexpired previews valid across compatible versions.
4. To disable MCP editing, redeploy with `MCP_WRITES=0` and check the tool list using a write grant. If rolling back both Workers, roll back the MCP Worker first while the database still supports its operations. Check tool discovery and a graph query after each change.

A graph write grant also permits direct writes through the database API. To remove that authority for a caller, revoke its grant. [MCP deployment and permissions](MCP.md)
