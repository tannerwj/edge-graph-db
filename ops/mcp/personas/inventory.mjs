import { common, impact, inventory } from "../../../research/recall/model.mjs";

const tables = inventory(32);
const group = ["checkout", "catalog", "fulfillment", "identity", "settlement", "reporting"];
const regions = ["us-east", "us-west", "europe"];
export const services = tables.services.map((s, n) => ({
  ...s,
  n,
  tier: (n % 3) + 1,
  region: regions[n % 3],
  domain: group[n % group.length],
  owners:
    n % 29 === 0
      ? []
      : [
          ...new Set([
            s.owner,
            ...(n % 17 === 0 ? [tables.services[(n + 4) % tables.services.length].owner] : []),
          ]),
        ],
  deployments: n % 11 === 0 ? ["primary", "canary"] : ["primary"],
}));
export const affected = new Set(impact(tables, common).keys());
export const packageId = common;
export const releaseId = "checkout-controller";
const vertex = (id, label, properties) => ({ op: "putVertex", id, labels: [label], properties });
const edge = (id, from, type, to, properties = {}) => ({
  op: "putEdge",
  id,
  from,
  type,
  to,
  properties,
});

export function records() {
  const packages = new Set(tables.images.flatMap((image) => image.components.slice(0, 12)));
  const teams = new Set(services.flatMap((s) => s.owners));
  const vertices = [
    ...[...packages].map((id) =>
      vertex(id, "PackageVersion", { ecosystem: "internal", version: "1.4.2" }),
    ),
    ...[...teams].map((id) => vertex(id, "Team", { rotation: "weekly", tier: 1 })),
    ...tables.images.map((i) => vertex(i.id, "Image", { os: "linux", channel: "stable" })),
    ...services.map((s) =>
      vertex(s.id, "Service", {
        tier: s.tier,
        name: s.domain + "-" + s.n,
        region: s.region,
        domain: s.domain,
        metadata: {
          dashboard: "/dashboards/" + s.domain + "/" + s.id,
          playbook: "/runbooks/" + s.domain + "/service-degradation",
          contacts: ["oncall-" + s.domain, "platform-support"],
          objectives: { availability: 0.999, p99Ms: 250 },
        },
      }),
    ),
    vertex(releaseId, "Controller", { track: "stable", operator: "platform" }),
  ];
  const edges = [
    ...tables.images.flatMap((i) =>
      i.components.slice(0, 12).map((p) => edge(i.id + "." + p, i.id, "CONTAINS", p)),
    ),
    ...services.flatMap((s) => [
      ...s.deployments.map((slot) =>
        edge(s.id + "." + slot, s.id, "RUNS_PROD", s.prod, { slot, region: s.region }),
      ),
      edge(s.id + ".test", s.id, "TESTS_IMAGE", s.test),
      ...s.owners.map((t) => edge(s.id + "." + t, s.id, "OWNED_BY", t)),
    ]),
  ];
  return { vertices, edges };
}
