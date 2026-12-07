export const small = 256;
export const large = 1024;
export const servicesPerImage = 24;
const id = (prefix, n) => prefix + "-" + String(n).padStart(5, "0");
export const image = (n) => id("image", n);
export const service = (n) => id("service", n);
export const team = (n) => id("team", n);
export const cohort = (n) => id("module", n);
const lib = (n) => id("library", n);
export const recalled = "codec-v1";
export const common = "core-v1";
export const unused = "unused-v1";
const vulnerableImages = new Set([0, 1, 2, 15]);

function components(n) {
  return [
    common,
    vulnerableImages.has(n) ? recalled : "codec-v2",
    cohort(n % 64),
    ...Array.from({ length: 93 }, (_, j) => lib((n * 37 + j * 97) % 4096)),
  ];
}

export function inventory(size) {
  const images = Array.from({ length: size }, (_, n) => ({
    id: image(n),
    components: components(n),
  }));
  const services = Array.from({ length: size * servicesPerImage }, (_, n) => {
    const group = Math.floor(n / servicesPerImage);
    return {
      id: service(n),
      prod: image(group % 16 === 15 ? group - 1 : group),
      test: image(Math.floor(group / 16) * 16 + ((group + 1) % 16)),
      owner: team(Math.floor(n / 4) % 256),
    };
  });
  return { images, services };
}

export function impact(tables, component) {
  const affectedImages = new Set(
    tables.images.filter((i) => i.components.includes(component)).map((i) => i.id),
  );
  return new Map(
    tables.services.filter((s) => affectedImages.has(s.prod)).map((s) => [s.id, s.owner]),
  );
}

const vertex = (key, label) => ({ op: "putVertex", id: key, labels: [label] });
const edge = (key, from, type, to) => ({ op: "putEdge", id: key, from, type, to });
export const deployment = (s, to) => edge("prod-" + s, s, "RUNS_PROD", to);
export function mutations(size, start = 0) {
  const tables = inventory(size);
  const vertices = [],
    edges = [];
  if (start === 0) {
    const packages = [
      common,
      recalled,
      "codec-v2",
      unused,
      ...Array.from({ length: 64 }, (_, i) => cohort(i)),
      ...Array.from({ length: 4096 }, (_, i) => lib(i)),
    ];
    vertices.push(
      ...packages.map((key) => vertex(key, "PackageVersion")),
      ...Array.from({ length: 256 }, (_, i) => vertex(team(i), "Team")),
    );
  }
  for (const entry of tables.images.slice(start)) {
    vertices.push(vertex(entry.id, "Image"));
    for (const pkg of entry.components)
      edges.push(edge(entry.id + "-" + pkg, entry.id, "CONTAINS", pkg));
  }
  for (const s of tables.services.slice(start * servicesPerImage)) {
    vertices.push(vertex(s.id, "Service"));
    edges.push(
      deployment(s.id, s.prod),
      edge("test-" + s.id, s.id, "TESTS_IMAGE", s.test),
      edge("owner-" + s.id, s.id, "OWNED_BY", s.owner),
    );
  }
  return { vertices, edges };
}

export async function parallel(items, width, run) {
  let next = 0,
    failed = false;
  async function worker() {
    while (!failed && next < items.length) {
      const i = next++;
      try {
        await run(items[i], i);
      } catch (error) {
        failed = true;
        throw error;
      }
    }
  }
  const outcomes = await Promise.allSettled(
    Array.from({ length: Math.min(width, items.length) }, worker),
  );
  const error = outcomes.find((r) => r.status === "rejected");
  if (error) throw error.reason;
}
export function chunks(items, size) {
  const groups = [];
  for (let i = 0; i < items.length; i += size) groups.push(items.slice(i, i + size));
  return groups;
}
