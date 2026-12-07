const services = [
  ["gateway", "Gateway", "Service"],
  ["catalog", "Catalog", "Service"],
  ["checkout", "Checkout", "Service"],
  ["events", "Event stream", "Queue"],
  ["identity", "Identity", "Service"],
  ["ledger", "Ledger", "Store"],
  ["search", "Search", "Service"],
  ["warehouse", "Warehouse", "Store"],
];
const dependencies = [
  ["gateway", "catalog"],
  ["gateway", "checkout"],
  ["gateway", "identity"],
  ["catalog", "search"],
  ["checkout", "identity"],
  ["checkout", "ledger"],
  ["checkout", "events"],
  ["search", "warehouse"],
  ["events", "warehouse"],
];
export const example = [
  ...services.map(([id, name, label]) => ({
    op: "putVertex",
    id,
    labels: [label],
    properties: { name },
  })),
  ...dependencies.map(([from, to]) => ({
    op: "putEdge",
    id: from + "." + to,
    from,
    to,
    type: "DEPENDS_ON",
  })),
];
