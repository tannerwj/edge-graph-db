import { readFileSync, readdirSync, writeFileSync } from "node:fs";
import { createRequire, SourceMap } from "node:module";
import path from "node:path";
import ts from "typescript";

function isStorageCall(node, file) {
  if (ts.isCallExpression(node) && ts.isPropertyAccessExpression(node.expression)) {
    const { expression, name } = node.expression;
    const receiver = expression.getText(file);
    if (receiver === "db") return ["run", "stream", "meta", "advance"].includes(name.text);
    if (receiver === "this" && file.fileName.endsWith("/store.js")) return name.text === "run";
    return receiver.endsWith(".sql") && name.text === "exec";
  }
  return ts.isPropertyAccessExpression(node) && node.getText(file) === "db.sql.databaseSize";
}
export function markStorageSites(dir) {
  const src = path.join(dir, "src");
  const counter = path.join(src, "counter.cjs");
  writeFileSync(
    counter,
    "const hits = new Set(); exports.mark = site => hits.add(site); exports.hits = hits;",
  );
  const sites = new Set();
  for (const name of readdirSync(src).filter((n) => n.endsWith(".js"))) {
    const output = path.join(src, name);
    const code = readFileSync(output, "utf8");
    const map = new SourceMap(JSON.parse(readFileSync(output + ".map", "utf8")));
    const file = ts.createSourceFile(output, code, ts.ScriptTarget.Latest, true, ts.ScriptKind.JS);
    const edits = [];
    function walk(node) {
      if (isStorageCall(node, file)) {
        const pos = node.getStart(file);
        const { line, character } = file.getLineAndCharacterOfPosition(pos);
        const entry = map.findEntry(line, character);
        const site =
          "src/" +
          path.basename(entry.originalSource) +
          ":" +
          (entry.originalLine + 1) +
          ":" +
          (entry.originalColumn + 1);
        sites.add(site);
        edits.push([pos, "(markStorageSite(" + JSON.stringify(site) + "), "], [node.end, ")"]);
      }
      ts.forEachChild(node, walk);
    }
    walk(file);
    let patched = code;
    for (const [pos, addition] of edits.sort((a, b) => b[0] - a[0])) {
      patched = patched.slice(0, pos) + addition + patched.slice(pos);
    }
    if (edits.length)
      writeFileSync(
        output,
        patched + '\nfunction markStorageSite(site) { require("./counter.cjs").mark(site); }\n',
      );
  }
  const { hits } = createRequire(import.meta.url)(counter);
  return () => ({
    sites: [...sites].sort((a, b) => a.localeCompare(b)),
    missed: [...sites].filter((s) => !hits.has(s)),
  });
}
