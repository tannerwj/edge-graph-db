import assert from "node:assert/strict";
import { createReadStream, readFileSync } from "node:fs";
import process from "node:process";
import { createInterface } from "node:readline";

const [summaryFile, log] = process.argv.slice(2);
assert.ok(summaryFile && log, "Pass a k6 summary export and its console output");
const metrics = JSON.parse(readFileSync(summaryFile, "utf8")).metrics;
const queries = new Set(),
  revisions = new Set();
let walks = 0;
const input = createInterface({ input: createReadStream(log), crlfDelay: Infinity });
for await (const line of input) {
  const match = /msg="reuse (\d+) (\d+) (\d+)"/.exec(line);
  if (!match) continue;
  const [, graph, revision, start] = match;
  revisions.add(graph + "/" + revision);
  queries.add(graph + "/" + revision + "/" + start);
  walks++;
}
assert.equal(metrics.checks.fails, 0);
assert.ok(walks > 0, "Use OBSERVE_REUSE=1 for this wave");
assert.equal(walks, metrics.checked_walks.count, "Missing observations");
console.log(
  JSON.stringify(
    {
      walks,
      revisions: revisions.size,
      distinctQueriesAtRevision: queries.size,
      repeatedQueriesAtRevision: walks - queries.size,
      measuredOneRowWalks: metrics.one_row_walks.count,
    },
    null,
    2,
  ),
);
