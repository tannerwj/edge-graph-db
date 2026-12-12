import type { GraphBinding } from "../client/index";

type Operation = Parameters<GraphBinding["execute"]>[1];

// The sample graph and MCP read tools share only the public query operations.
// Adding a binding operation requires an explicit privilege choice here.
const access = {
  stats: "query",
  vertices: "query",
  edges: "query",
  find: "query",
  match: "query",
  get: "query",
  getMany: "query",
  neighbors: "query",
  traverse: "query",
  walk: "query",
  pathPage: "query",
  vertexIds: "query",
  relationshipPresence: "query",
  changes: "query",
  overview: "grant",
  capabilities: "grant",
  preview: "write",
  transactionStatus: "write",
  transact: "write",
  beginBackup: "write",
  backupStatus: "write",
  backupPage: "write",
  endBackup: "write",
  issueKey: "owner",
  keys: "owner",
  revokeKey: "owner",
} as const satisfies Record<Operation, "query" | "grant" | "write" | "owner">;

export type Query = {
  [K in Operation]: (typeof access)[K] extends "query" ? K : never;
}[Operation];

const byName = new Map(Object.entries(access));

export function requiredAccess(operation: string) {
  return byName.get(operation);
}
