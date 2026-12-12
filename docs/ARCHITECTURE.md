# Architecture

The HTTP and service-binding interfaces share one Worker entry point. The Worker authenticates the caller and routes each graph name to its own SQLite Durable Object. Vertices, directed edges, indexes, grants, revision metadata and replay receipts for that graph share a transaction boundary. A transaction can include both endpoints and their relationship. Results from one graph never require a cross-object commit.

## Reads and writes

The graph applies mutations in request order and publishes its in-memory counts after SQLite commits. Consecutive vertex replacements share lookups and index writes in groups of up to 32 distinct IDs. Every input is validated and emits an event. A change of operation kind flushes the group before the next operation. Edge-only batches can prefetch endpoints while retaining ordered validation. Indexed edge ranges use peer ID and edge ID for deterministic keyset pagination, including parallel edges. Targeted breadth-first searches merge up to four ordered index scans and split at descending parent IDs to preserve discovery order. A walk deduplicates destinations at each step. A vertex can reappear at another step. Path enumeration retains multiplicity and uses a revision-pinned cursor.

Authorization precedes the small per-object first-page cache. Graph mutations invalidate it after commit. The public example uses a separate reserved object with a read-only interface. An object's cached state can disappear on eviction. SQLite holds the committed data.

## MCP requests

The optional MCP Worker binds one graph name to a database service binding. It builds the tool schemas once per isolate. Each request gets its own server and tool handlers based on the caller’s current grant. Each graph operation uses that same credential and requires a graph grant. A single read checks the grant within the query. Discovery, review tools and batches check the role first. Validation failures also require a valid grant before returning SDK output.

ID-only lookups read the ordered indexes. A relationship presence check probes the edge index once per distinct ID, looks up the vertex only when no edge matches, then restores the caller’s order and duplicates. Path pages can fetch up to two final edges alongside their parent. Larger ranges continue after the projected edges. Optional endpoint checks probe the requested index for each distinct endpoint in the page. Those vertices already exist at the evidence revision.

Write previews execute the mutation logic inside a rolled-back SQLite transaction. The preview reuses its initial vertex rows and tracks replacements and deletions across the batch. SQLite supplies the final records before rollback.

The MCP Worker signs the graph, grant, operations, revision, expiry and request ID. Applying a preview verifies the signature and uses the database’s conditional transaction and replay receipt. A status request verifies the same signature and matches the original transaction digest under the same principal. It can read a retained receipt after expiry without permitting an expired write. The database remains the authority for authorization, ordering and durability. [MCP reference](MCP.md)

## Fixed-revision export

One active export lease captures the opening revision. SQLite triggers save the pre-write entity values in the same transaction as changes. A rollback rolls back the captured changes too. The expiry alarm is armed before capture starts. Paging merges live and saved versions in ID order, handling ties at the page boundary. Cleanup clears captured rows safely even if a traversal has an open cursor.

The client checkpoints pages on disk and publishes the completed archive after verifying its digest. Restore validates the input before writing, inserts vertices before edges, and can replay the last committed batch after an interrupted response. The final check reads the destination graph back. [Backup and recovery procedures](OPERATIONS.md)
