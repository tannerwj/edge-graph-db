# Graph API

Send a JSON object with `POST /v1/graphs/{graph}/{operation}` and `Authorization: Bearer <key>`. Graph and entity IDs use up to 96 ASCII letters, digits, dots, colons, underscores and hyphens and start with a letter or digit. No prior create call is needed. Private graph operations are authenticated. The public example has its own reserved object and permits reads only.

Successful replies contain `ok`, `result` and a `profile`. The profile reports application SQL calls in `sqlCalls` and cursor counts in `rowsRead` and `rowsWritten`. One call can run a multi-statement SQL string. Errors contain `ok:false`, `status`, and an `error` with `code` and `message`. HTTP carries the corresponding status. Missing or invalid input, missing credentials, denied credentials, missing entities, conflicting writes, expired changes, oversized requests and exceeded work budgets have separate responses. A failed or lost response to a write can be retried with the same principal, request ID and payload.

`GET /health` returns the service version, deployment ID and owner-key configuration status. `GET /ready` checks signing configuration and reads a reserved SQLite object. It returns HTTP 200 with `ready:true` or 503 with `ready:false`. Use a scoped read or write canary to test a particular application's graph.

Cloudflare storage overload returns 503 with code `overloaded`. Reduce concurrency at that graph and shed excess work. A transient storage failure returns 503 with code `unavailable`. A read can use bounded backoff with jitter. To retry a transaction after an ambiguous response, preserve the credential, request ID, precondition and complete payload. Unexpected failures return 500. [Durable Object error handling](https://developers.cloudflare.com/durable-objects/best-practices/error-handling/)

Row profiles describe work performed for that call. A warm object can serve an owner’s repeated overview or first page of vertices, edges or neighbors with zero SQL reads. Scoped callers still read their grant on each request. Each object retains up to eight small first pages and clears them when a graph transaction commits. A cold object reloads its revision and counts from SQLite. The stats operation reads the current physical storage size on every call.

## Example

Submit these operations in a single `transact` call:

```json
{"requestId":"release-1","ifRevision":0,"operations":[
  {"op":"putVertex","id":"checkout","labels":["Service"],"properties":{"name":"Checkout"}},
  {"op":"putVertex","id":"payments","labels":["Library"],"properties":{"name":"Payments"}},
  {"op":"putEdge","id":"dependency","from":"checkout","type":"DEPENDS_ON","to":"payments","properties":{"required":true}}
]}
```

A `neighbors` request with `{"id":"payments","type":"DEPENDS_ON","direction":"in"}` returns edge `dependency`. The equivalent text query can project the connected service vertex:

```json
{"query":"MATCH (a)<-[r:DEPENDS_ON]-(b) WHERE a.id = $library RETURN b LIMIT 50","params":{"library":"payments"}}
```

## Operations

| Operation | Arguments | Result |
| --- | --- | --- |
| stats | `{}` | Current revision, graph counts and physical SQLite bytes |
| get | `id`, optional `kind` of vertex or edge | Entity and revision; a missing ID yields 404 |
| getMany | 1–100 `ids`, optional `kind` (vertex/edge, default vertex), optional `revision` | One revision and an `items` array in input order. Duplicate IDs repeat their result. Missing IDs yield null in their original position. A stale revision returns 409. |
| vertices / edges | Optional `limit`, `after`, `revision`. Vertices also accepts `label`. | Ordered IDs and a continuation |
| find | `property`, scalar `value`, optional `label`, same continuation options | Indexed vertex matches. A label restricts the result to its members before pagination. Null, boolean, number and string have distinct keys. An absent property has no index entry. |
| vertexIds | Optional `label`, exact scalar `property` and `value` together, `limit` (1–100), `after`, `revision` | Ordered matching ID strings with revision and continuation. The ID-only lookup reads indexes without fetching vertex records. |
| relationshipPresence | 1–64 `ids`, relationship `type`, optional `direction` and `revision` | One result per input in order, including duplicates. A matching edge yields `connected`, an existing vertex without one yields `unconnected`, and an absent vertex yields `missing`. |
| neighbors | `id`, `type`, optional `peer`, `includeVertices`, `direction` (in/out), `limit`, `after`, `revision` | With a peer, seeks directly to all matching parallel edges between the two endpoints. The peer is the destination for out and the source for in. Edges ordered by other endpoint and edge ID. Continuation carries both fields. A missing anchor returns an empty neighborhood. |
| traverse | `id`, `type`, optional `direction`, `depth` (1–6), `budget` (1–4,000), `target` | Without a target, breadth-first reachable vertices with distance, including start. With a target, one shortest unweighted path or null within the requested depth. A missing start yields 404. Each examined edge counts, including parallel edges and edges leading to an already visited vertex. Exceeding budget yields 422. |
| walk | `id`, `steps` of 1–6 objects with a relationship `type` and optional `direction` (in/out, default out), optional `budget` | Distinct `endpoints` that match every step in order. Returns the graph revision, shared budget, examined edge count and per-hop counts. |
| pathPage | `id`, `steps` as for walk, optional `limit` (1–1,024), `budget` (1–4,000), `after`, `revision`, `check` | Edge-by-edge paths in deterministic depth-first order, work used, revision and next cursor. Parallel edges produce separate paths. With `check`, also returns `unconnected` endpoint IDs. |
| match | `query`, `params` | One ID-anchored directed hop with fixed variables a,r,b, a relationship type, a named ID parameter, RETURN a/b/r and literal LIMIT 1–100. Returns per-edge multiplicity. `more` indicates further rows. Use neighbors for continuation. |
| overview | Optional `limit` (1–100, default 50) | Authenticated role, `stats` with counts and revision, and the first vertices and edges at that revision. The limit applies to each list. |
| capabilities | `{}` | Role of the authenticated credential on this graph |
| preview | 1–8 ordered `operations`, optional `ifRevision` | Writer or owner. A stale source revision returns 409. Validates the batch in a rolled-back SQLite transaction. Returns the current revision, affected IDs grouped by kind, and aligned before/after records. Missing records appear as null. |
| transactionStatus | Same complete body and credential as `transact` | Writer or owner. Returns `{state:"committed", revision}` for a matching receipt or `{state:"unknown"}` if absent. A different body under a retained request ID returns 409. This operation never commits. |
| transact | `requestId`, optional `ifRevision`, 1–128 ordered `operations` | Graph revision and replay flag. Only owner or write keys can commit. A successful batch advances the revision once, even for a repeated-value upsert or missing-entity delete. |
| beginBackup | A fresh client-generated `id` | Opens the graph's one fixed backup and returns its ID, revision, entity counts and Unix epoch expiry in milliseconds. Repeating the same ID while active returns its header. |
| backupPage | `id`, opening `revision`, `kind` of vertices or edges, optional `after`, `limit` (1–1,024, default 512) | Entities in ID order at the opening revision and an exclusive continuation. Pass `next` as `after` until null. |
| backupStatus / endBackup | `{}` / `id` | Inspect the slot or release its capture storage. The originating writer and graph owner can manage the active backup. |
| changes | `since` (exclusive revision), optional `limit` | Commit-ordered summaries of operation kind and ID. All events from a revision stay together. Cursor expiry yields 410. Resume after the last returned revision. |
| issueKey | `name`, `role` of read/write | Owner only. Returns grant ID and bearer token. Up to 100 active keys per graph. |
| keys / revokeKey | `{}` / `id` | Owner only. List metadata or revoke a grant. Revocation applies on the next graph call. |

Graph-local transactions use SQLite. Entity properties are replacement JSON objects up to 4 KiB, 32 top-level fields and eight labels per vertex. Each scalar vertex property adds a searchable entry. Strings compare exactly. Numbers use finite JavaScript doubles. Store large integer identifiers as strings. Edge endpoints must exist when the edge operation runs. An existing edge ID may be redirected by a replacement. A vertex with incident edges cannot be deleted until those edges are deleted. No transaction spans graphs.

List and find pages default to 50 with a maximum of 100. Send the returned `next` as `after` with the returned `revision` and the original query parameters. A newer revision yields 409. Cursors describe positions and are scoped by the authenticated graph and caller-supplied filters. The latest 4,096 graph revisions retain change summaries and request receipts. A retry outside retention is a new request unless an explicit revision precondition rejects it. Request bodies are limited to 256 KiB. Private JSON input has a maximum nesting depth of 32.

The graph-level read role can read the entire graph. Use different graph IDs for independent trust boundaries. Browser credentials live in memory. Clients address each graph by its configured name. Structured errors intentionally omit stored property values. Keep application secrets out of graph properties and query logs.

## Find IDs and check for missing relationships

On the built-in example, `POST /example/vertexIds` with `{"label":"Service","property":"name","value":"Checkout"}` returns `["checkout"]` in `result.items`. Use the returned revision to check a group of vertices without fetching the entire neighborhood. For example, send the following to `POST /example/relationshipPresence`, adding the `revision` from your lookup when making a multi-call report.

```json
{"ids":["checkout","ledger","unknown"],"type":"DEPENDS_ON","direction":"out"}
```

The states in input order are `connected`, `unconnected` and `missing`. Parallel edges still count as connected. Use `neighbors` when you need their IDs or properties. Private graphs support the same operations under `/v1/graphs/{graph}/`.

## Fixed-revision backups

Use a new random ID for every export. The creating write grant must remain valid for every page. The installation owner can also read and release an export, including after revocation. A different active ID conflicts with a new start (409). An expired or released handle returns 410 on a page request. A mismatched revision returns 409. The lease lasts one hour from creation. Resuming the same ID preserves its original deadline.

The graph opens two initially empty capture tables inside its SQLite database. While the lease is active, SQLite saves the first old version of each changed entity, or marks its absence if it was inserted after the start. The graph update and its capture commit together. Pages merge two indexed ID streams and prefer the captured record on a tie. Each page examines up to the requested number of distinct IDs. Insertions after the start can produce a short or empty page with a continuation. Always send the returned cursor, including after an empty page. Repeated changes to one entity retain one original. Disk requirements grow with the number and size of distinct entities changed during the lease. Finish with `endBackup` to remove the capture triggers and clear saved rows. SQLite can reuse the freed pages. A Durable Object alarm performs the same cleanup for abandoned leases. Release active backups before rolling back to a Worker version that predates this feature.

## Fetch details for a page

To find dependencies between two known services, send `{"id":"checkout","type":"DEPENDS_ON","peer":"payments"}` to `neighbors`. The usual limit and cursor apply when multiple relationship IDs connect the pair.

To hydrate a neighborhood page, send its endpoint IDs and revision to `getMany`. For example, `{"ids":["checkout","payments","checkout"],"revision":1}` returns three positions at revision 1. If a write intervenes between requests, restart the neighborhood query after a 409. In the explorer, **Next page** carries the original filters, cursor and revision for vertices, edges, neighbors and property lookups.

## Page through matching paths

To build a recall worklist, send the following body to `pathPage`. Each result includes the image, production service, and owning team in `vertices`, with the corresponding relationship IDs in `edges`. The start vertex is supplied by the request. Scoped readers can call this operation through HTTPS, the CLI, the explorer or the typed Worker binding.

```json
{
  "id": "core-v1",
  "steps": [
    {"type": "CONTAINS", "direction": "in"},
    {"type": "RUNS_PROD", "direction": "in"},
    {"type": "OWNED_BY"}
  ],
  "limit": 1024
}
```

Pages default to 100 complete paths and 4,000 units of work. Examining an edge or finishing one adjacency range consumes one unit. Each hop visits neighbors ordered by peer ID, then edge ID. Paths may revisit vertices and edges. Multiple paths to the same endpoint are returned separately. Use `walk` when you need distinct endpoints.

Continue **until `next` is null**, including after a short or empty page. Dead ends can consume a page's budget before any paths match. An exact page boundary can require a final empty page. Send `next` unchanged as `after` alongside the returned `revision`, original graph, start, steps and any `check`. You can adjust the page size and work budget between requests. A committed graph change returns 409. Discard partial results and restart if you need a complete snapshot. The cursor stores a position per hop and can be replayed after disconnection or object eviction. Enumerating paths in a dense graph can require many pages even when only a few endpoints are distinct.

To find missing owners, stop the path at the service and supply `"check":{"type":"OWNED_BY"}`. The optional direction defaults to `out`. Each page returns `unconnected` in first-seen order with one entry per distinct endpoint lacking that relationship. Empty pages return an empty list. The same endpoint may appear on another page, so deduplicate across pages. The check adds one index probe per distinct endpoint at the same revision, outside the traversal work budget. Omitting `check` leaves the response unchanged.

The CLI follows continuations and prints one JSON page per line. Set `GRAPH_URL` and point `GRAPH_KEY_FILE` at the saved `issueKey` result. An explicit `GRAPH_KEY` takes precedence. Use a restricted output file for private data.

```sh
(umask 077; node scripts/graph.mjs paths inventory '{"id":"core-v1","steps":[{"type":"CONTAINS","direction":"in"},{"type":"RUNS_PROD","direction":"in"}],"check":{"type":"OWNED_BY"}}' > .local/evidence.ndjson)
```

Check for successful exit and a final `"next":null` before treating the report as complete. To resume an interrupted run, pass the last complete page’s `next` and `revision` as `after` and `revision`.

For a full export, a larger page reduces round trips and can shorten the window in which a write invalidates the cursor. A smaller page can deliver the first results sooner.

## Follow different relationships in one request

To find the teams owning services that depend on a package, send this body to `walk` through HTTPS, the CLI, or the typed Worker binding. The database runs the entire sequence against one graph revision.

```json
{
  "id": "payments-sdk",
  "steps": [
    { "type": "DEPENDS_ON", "direction": "in" },
    { "type": "OWNED_BY", "direction": "out" }
  ],
  "budget": 500
}
```

`endpoints` contains vertex IDs after the final step in deterministic first-discovery order. Parallel edges and converging paths can reach the same vertex. A hop keeps that vertex once and the following hop expands it once. Later steps may revisit an earlier vertex, including the start. An empty frontier ends the walk with an empty result. A missing start returns 404.

### Understand traversal work

Both `walk` and `traverse` return `revision`, `budget`, `expanded` and `hops`. Each attempted hop records its one-based position, relationship type, direction, edges examined and vertices reached. For `walk`, vertices reached counts distinct destinations admitted at that step. For breadth-first `traverse`, it counts vertices discovered for the first time in the search. A shortest-path search stops on discovery of the target, so the last hop may be partly examined. A target equal to the start returns a one-vertex path and zero hops.

The shared expansion budget defaults to 500 and accepts 1–4,000. If another edge exists after the budget is used, the server returns HTTP 422 with `error.code` equal to `budget` and the counters in `error.details`. The extra edge counts as examined and its destination is never admitted. For example, with a budget of 3, failure reports 4 edges examined across the attempted hops. Results that finish on precisely the budget succeed. The explorer displays these counts for successes and budget errors. SQL row reads on successful replies measure physical database work and can differ from the number of examined edges.

## Render a page of relationships and peer vertices

Send `{"id":"shop","type":"SELLS","includeVertices":true}` to `neighbors` to get the usual ordered edges and a `vertices` array from the same graph revision. Each peer appears once, in first-edge order. Join outgoing edges by `to` and incoming edges by `from`. An empty page includes an empty array. The cursor advances over edges, so a peer with parallel relationships can appear on consecutive pages. Repeat the option on each page. Omitting it preserves the edge-only response.

An exact directory lookup such as `{"label":"Contact","property":"active","value":true}` on `find` applies both conditions before the page limit. Use the returned cursor, original filters and revision for subsequent pages. This uses the existing scalar and label indexes. A widely shared property value can still require many label-membership checks.
