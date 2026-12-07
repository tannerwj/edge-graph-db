const $ = (id) => document.getElementById(id);
let session = null;
let snapshot = { stats: {}, vertices: [], edges: [] };
const palette = ["#7ce0b0", "#ebbe71", "#91b9ed", "#d99cc3"];
function text(id, value) {
  $(id).textContent = String(value);
}
function option(value, caption) {
  const el = document.createElement("option");
  el.value = value;
  el.textContent = caption;
  return el;
}
function name(v) {
  return typeof v.properties.name === "string" ? v.properties.name : v.id;
}
function label(v) {
  return v.labels[0] || "Vertex";
}
let spots = [];
function draw() {
  const canvas = $("map"),
    ctx = canvas.getContext("2d");
  const w = canvas.clientWidth,
    h = canvas.clientHeight,
    scale = devicePixelRatio || 1;
  canvas.width = w * scale;
  canvas.height = h * scale;
  ctx.scale(scale, scale);
  for (let x = 10; x < w; x += 19)
    for (let y = 10; y < h; y += 19) {
      ctx.fillStyle = "#345052";
      ctx.fillRect(x, y, 1, 1);
    }
  const vs = snapshot.vertices.slice(0, 18),
    labels = [...new Set(vs.map(label))].sort((a, b) => a.localeCompare(b));
  const selected = $("vertex").value;
  spots = vs.map((v, i) => {
    const angle = (2 * Math.PI * i) / vs.length - Math.PI / 2;
    return { v, x: w / 2 + Math.cos(angle) * w * 0.35, y: h / 2 + Math.sin(angle) * h * 0.36 };
  });
  const positions = new Map(spots.map((s) => [s.v.id, s]));
  for (const e of snapshot.edges) {
    const a = positions.get(e.from),
      b = positions.get(e.to);
    if (!a || !b) continue;
    const active = e.from === selected || e.to === selected;
    ctx.strokeStyle = active ? "#abdfc9" : "#567473";
    ctx.lineWidth = active ? 1.7 : 1;
    if (a === b) {
      ctx.beginPath();
      ctx.arc(a.x + 8, a.y - 6, 10, 0, Math.PI * 2);
      ctx.stroke();
      continue;
    }
    const angle = Math.atan2(b.y - a.y, b.x - a.x),
      x = b.x - 12 * Math.cos(angle),
      y = b.y - 12 * Math.sin(angle);
    ctx.beginPath();
    ctx.moveTo(a.x, a.y);
    ctx.lineTo(x, y);
    ctx.stroke();
    ctx.beginPath();
    ctx.moveTo(x - 6 * Math.cos(angle - 0.55), y - 6 * Math.sin(angle - 0.55));
    ctx.lineTo(x, y);
    ctx.lineTo(x - 6 * Math.cos(angle + 0.55), y - 6 * Math.sin(angle + 0.55));
    ctx.stroke();
  }
  ctx.font = "12px system-ui";
  ctx.textAlign = "center";
  for (const { v, x, y } of spots) {
    ctx.fillStyle = palette[labels.indexOf(label(v)) % palette.length];
    ctx.beginPath();
    ctx.arc(x, y, 7, 0, Math.PI * 2);
    ctx.fill();
    if (v.id === selected) {
      ctx.strokeStyle = "#e8fff3";
      ctx.beginPath();
      ctx.arc(x, y, 11, 0, Math.PI * 2);
      ctx.stroke();
    }
    ctx.fillStyle = "#ebf6ef";
    ctx.lineWidth = 4;
    ctx.strokeStyle = "#152d30";
    const caption = name(v).slice(0, 20);
    ctx.strokeText(caption, x, y + 24);
    ctx.fillText(caption, x, y + 24);
  }
  text("map-caption", vs.length + " shown");
  text("legend", labels.join("   ·   ") || "No vertices");
}
function inspect() {
  const current = snapshot.vertices.find((v) => v.id === $("vertex").value),
    el = $("details");
  el.replaceChildren();
  if (current) {
    const code = document.createElement("code");
    code.textContent = current.id;
    el.append(code);
    for (const [title, entries] of [
      ["Labels", current.labels],
      [
        "Connections in view",
        snapshot.edges
          .filter((e) => e.from === current.id || e.to === current.id)
          .map((e) => e.from + " → " + e.to + " · " + e.type),
      ],
      [
        "Properties",
        Object.entries(current.properties).map(([k, v]) => k + " = " + JSON.stringify(v)),
      ],
    ]) {
      const heading = document.createElement("small");
      heading.textContent = title;
      el.append(document.createElement("br"), heading);
      const list = document.createElement("ul");
      for (const value of entries) {
        const li = document.createElement("li");
        li.textContent = value;
        list.append(li);
      }
      el.append(list);
    }
  }
  draw();
}
const readOps = [
  "stats",
  "vertices",
  "edges",
  "find",
  "match",
  "get",
  "getMany",
  "neighbors",
  "traverse",
  "walk",
  "pathPage",
  "changes",
];
let queryGeneration = 0;
let nextArgs = null;
function resetPage() {
  queryGeneration++;
  $("hop-profile").hidden = true;
  nextArgs = null;
  $("next-page").hidden = true;
}
function defaults(op) {
  resetPage();
  const id = $("vertex").value || "gateway",
    type = snapshot.edges[0]?.type || "DEPENDS_ON";
  const args = {
    find: {
      property: "name",
      value: name(snapshot.vertices.find((v) => v.id === id) || { properties: {}, id }),
    },
    match: {
      query: "MATCH (a)-[r:DEPENDS_ON]->(b) WHERE a.id = $id RETURN b LIMIT 50",
      params: { id },
    },
    get: { id },
    getMany: {
      ids: snapshot.vertices.length ? snapshot.vertices.slice(0, 5).map((v) => v.id) : [id],
    },
    neighbors: { id, type, direction: "out", limit: 25, includeVertices: true },
    traverse: { id, type, depth: 2, budget: 500 },
    pathPage: { id, steps: [{ type }, { type, direction: "in" }], limit: 25 },
    walk: {
      id,
      steps: [
        { type, direction: "in" },
        { type, direction: "out" },
      ],
      budget: 500,
    },
    changes: { since: Math.max(0, (snapshot.stats.revision || 0) - 10) },
    transact: {
      requestId: crypto.randomUUID(),
      operations: [
        {
          op: "putVertex",
          id: "my-service",
          labels: ["Service"],
          properties: { name: "My service" },
        },
      ],
    },
    issueKey: { name: "reader", role: "read" },
    revokeKey: { id: "key-id" },
  };
  $("args").value = JSON.stringify(args[op] || {}, null, 2);
}
async function call(op, args, connection = session) {
  const path = connection
    ? "/v1/graphs/" + encodeURIComponent(connection.graph) + "/" + op
    : "/example/" + op;
  const headers = { "Content-Type": "application/json" };
  if (connection) headers.Authorization = "Bearer " + connection.key;
  const response = await fetch(path, { method: "POST", headers, body: JSON.stringify(args) });
  const value = await response.json();
  if (!value.ok)
    throw Object.assign(Error(value.error?.message || response.statusText), {
      details: value.error?.details,
    });
  return value;
}
async function load(connection) {
  if (!connection) {
    const res = await fetch("/example");
    if (!res.ok) throw Error("Example unavailable.");
    return res.json();
  }
  for (let attempt = 0; ; attempt++) {
    const stats = (await call("stats", {}, connection)).result;
    try {
      const [vertices, edges] = await Promise.all(
        ["vertices", "edges"].map((op) =>
          call(op, { limit: 100, revision: stats.revision }, connection),
        ),
      );
      return { stats, vertices: vertices.result.items, edges: edges.result.items };
    } catch (err) {
      if (attempt === 2 || !String(err.message).includes("Graph changed")) throw err;
    }
  }
}
async function refresh(connection = session) {
  const data = await load(connection);
  session = connection;
  snapshot = data;
  text("graph-name", session ? session.graph : "Service dependencies");
  text("mode", session ? "Connected graph" : "Public example");
  text("scope", session ? "Authenticated" : "Read-only example");
  text("connect", session ? "Disconnect" : "Connect graph");
  text(
    "summary",
    session
      ? "Live graph · First 100 vertices and relationships available in the inspector."
      : "Explore the live dependency graph or connect your own.",
  );
  text("vertex-count", data.stats.vertices);
  text("edge-count", data.stats.edges);
  text("revision", data.stats.revision);
  const old = $("vertex").value;
  $("vertex").replaceChildren(...data.vertices.map((v) => option(v.id, name(v))));
  if (data.vertices.some((v) => v.id === old)) $("vertex").value = old;
  const ops = session ? [...readOps, "transact", "keys", "issueKey", "revokeKey"] : readOps;
  const op = $("operation").value;
  $("operation").replaceChildren(...ops.map((x) => option(x, x)));
  $("operation").value = ops.includes(op) ? op : "neighbors";
  inspect();
  defaults($("operation").value);
}
$("vertex").addEventListener("change", () => {
  inspect();
  defaults($("operation").value);
});
$("map").addEventListener("click", (e) => {
  const box = $("map").getBoundingClientRect();
  const s = spots.find(
    (point) => Math.hypot(point.x - e.clientX + box.left, point.y - e.clientY + box.top) < 18,
  );
  if (s) {
    $("vertex").value = s.v.id;
    $("vertex").dispatchEvent(new Event("change"));
  }
});
$("operation").addEventListener("change", () => defaults($("operation").value));
$("connect").addEventListener("click", () => {
  if (session) {
    resetPage();
    session = null;
    snapshot = { stats: {}, vertices: [], edges: [] };
    text("result", "Disconnected.");
    refresh(null).catch((e) => text("summary", e.message));
  } else {
    $("login").showModal();
  }
});
async function connectGraph(e) {
  e.preventDefault();
  const conn = { graph: $("graph").value, key: $("key").value };
  try {
    await refresh(conn);
    $("key").value = "";
    text("login-error", "");
    text("result", "Connected.");
    $("login").close();
  } catch (err) {
    text("login-error", err.message);
  }
}
$("credentials").addEventListener("submit", (e) => {
  void connectGraph(e);
});
$("cancel").addEventListener("click", () => {
  $("key").value = "";
  $("login").close();
});
$("refresh").addEventListener("click", () => {
  void refresh().catch((err) => text("summary", err.message));
});
function showHops(profile) {
  if (!Array.isArray(profile?.hops)) return;
  const lines = profile.hops.map((hop) => {
    const row = document.createElement("li");
    row.textContent =
      hop.type +
      " (" +
      hop.direction +
      ") · Edges examined " +
      hop.edgesExamined +
      " · Vertices reached " +
      hop.verticesReached;
    return row;
  });
  $("hop-list").replaceChildren(...lines);
  text("hop-total", "Edges examined " + profile.expanded + " · Budget " + profile.budget);
  $("hop-profile").hidden = false;
}
async function runQuery(e) {
  e.preventDefault();
  resetPage();
  const generation = queryGeneration;
  const op = $("operation").value;
  try {
    const args = JSON.parse($("args").value);
    const r = await call(op, args);
    if (generation !== queryGeneration) return;
    if (r.result.next != null && ["vertices", "edges", "neighbors", "find", "pathPage"].includes(op)) {
      nextArgs = { ...args, after: r.result.next, revision: r.result.revision };
      $("next-page").hidden = false;
    }
    showHops(r.result);
    text("result", JSON.stringify(r, null, 2));
    if (op === "transact") await refresh();
  } catch (err) {
    if (generation !== queryGeneration) return;
    showHops(err.details);
    text("result", err.message);
  }
}
$("args").addEventListener("input", resetPage);
$("next-page").addEventListener("click", () => {
  if (!nextArgs) return;
  $("args").value = JSON.stringify(nextArgs, null, 2);
  $("query").requestSubmit();
});
$("query").addEventListener("submit", (e) => {
  void runQuery(e);
});
new ResizeObserver(draw).observe($("map"));
refresh().catch((err) => text("summary", err.message));
