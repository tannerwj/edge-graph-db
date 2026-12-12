import { defaultArgs, operationsFor, vertexName } from "./operations.js";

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
    const caption = vertexName(v).slice(0, 20);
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
let queryGeneration = 0;
let nextArgs = null;
let reviewed = null;
function resetPage() {
  queryGeneration++;
  $("hop-profile").hidden = true;
  $("hop-list").replaceChildren();
  text("hop-total", "");
  nextArgs = null;
  reviewed = null;
  $("prepare").hidden = true;
  $("next-page").hidden = true;
}
function defaults(op) {
  resetPage();
  const args =
    op === "transactionStatus"
      ? (session.lastBatch ?? {})
      : defaultArgs(op, snapshot, $("vertex").value);
  $("args").value = JSON.stringify(args, null, 2);
}
async function call(op, args, connection = session) {
  const path = connection
    ? "/v1/graphs/" + encodeURIComponent(connection.graph) + "/" + op
    : "/example/" + op;
  const headers = { "Content-Type": "application/json" };
  if (connection) headers.Authorization = "Bearer " + connection.key;
  const response = await fetch(path, {
    method: "POST",
    headers,
    body: JSON.stringify(args),
    redirect: "error",
  });
  const value = await response.json();
  if (!value.ok)
    throw Object.assign(Error(value.error?.message || response.statusText), {
      details: value.error?.details,
      status: response.status,
    });
  return value;
}
let viewGeneration = 0;

async function load(connection) {
  if (connection) return (await call("overview", { limit: 100 }, connection)).result;
  const response = await fetch("/example");
  if (!response.ok) throw Error("Example unavailable.");
  return response.json();
}

async function refresh(connection = session) {
  const generation = ++viewGeneration;
  try {
    const data = await load(connection);
    if (generation !== viewGeneration) return false;
    render(connection, data);
    return true;
  } catch (err) {
    if (generation !== viewGeneration) return false;
    if (connection && connection === session && [401, 403].includes(err.status)) {
      disconnect("Access ended. Connect again with a valid key.");
      return false;
    }
    throw err;
  }
}

function render(connection, data) {
  session = connection;
  snapshot = data;
  text("graph-name", session ? session.graph : "Service dependencies");
  text("mode", session ? "Connected graph" : "Public example");
  const role = data.role;
  const scopes = { owner: "Owner", write: "Read and write", read: "Read only" };
  text("scope", session ? scopes[role] : "Read-only example");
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
  $("vertex").replaceChildren(...data.vertices.map((v) => option(v.id, vertexName(v))));
  if (data.vertices.some((v) => v.id === old)) $("vertex").value = old;
  const ops = operationsFor(role);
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
function disconnect(message = "Disconnected.") {
  // Clear the private view synchronously, even if the example cannot reload.
  render(null, { stats: { vertices: "—", edges: "—", revision: "—" }, vertices: [], edges: [] });
  $("graph").value = "";
  text("result", message);
  refresh(null).catch((e) => text("summary", e.message));
}

$("connect").addEventListener("click", () => {
  if (session) disconnect();
  else $("login").showModal();
});
async function connectGraph(e) {
  e.preventDefault();
  const conn = { graph: $("graph").value, key: $("key").value };
  $("key").value = "";
  if (!/^[A-Za-z0-9][A-Za-z0-9_.:-]{0,95}$/.test(conn.graph)) {
    text("login-error", "Enter a valid graph ID.");
    return;
  }
  try {
    if (!(await refresh(conn))) return;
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
function cancelLogin() {
  viewGeneration++;
  $("key").value = "";
  text("login-error", "");
  $("login").close();
  if (!session && !snapshot.vertices.length) refresh().catch((err) => text("summary", err.message));
}
$("cancel").addEventListener("click", cancelLogin);
$("login").addEventListener("cancel", cancelLogin);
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
    // Keep the exact request for recovery only while this connection is open.
    if (op === "transact") session.lastBatch = args;
    const r = await call(op, args);
    if (generation !== queryGeneration) return;
    if (
      r.result.next != null &&
      ["vertices", "edges", "neighbors", "find", "vertexIds", "pathPage"].includes(op)
    ) {
      nextArgs = { ...args, after: r.result.next, revision: r.result.revision };
      $("next-page").hidden = false;
    }
    if (op === "preview") {
      reviewed = { operations: args.operations, ifRevision: r.result.revision };
      $("prepare").hidden = false;
    }
    showHops(r.result);
    text("result", JSON.stringify(r, null, 2));
    if (op === "transact") {
      $("operation").value = "transactionStatus";
      defaults("transactionStatus");
      // The commit already succeeded. Keep its receipt if refreshing the view fails.
      await refresh().catch((error) =>
        text("summary", "Committed. Refresh failed. " + error.message),
      );
    }
  } catch (err) {
    if (generation !== queryGeneration) return;
    if (session && [401, 403].includes(err.status)) {
      disconnect("Access ended. Connect again with a valid key.");
      return;
    }
    if (op === "transact" && (err instanceof TypeError || err.status >= 500)) {
      $("operation").value = "transactionStatus";
      defaults("transactionStatus");
      text("result", "Commit unconfirmed. Run query to check the receipt before retrying.");
      return;
    }
    showHops(err.details);
    text("result", err.message);
  }
}
$("args").addEventListener("input", resetPage);
$("prepare").addEventListener("click", () => {
  if (!reviewed) return;
  $("operation").value = "transact";
  $("args").value = JSON.stringify({ requestId: crypto.randomUUID(), ...reviewed }, null, 2);
  resetPage();
  text(
    "result",
    "Review the transaction above. Run query will commit it at the previewed revision.",
  );
  $("args").focus();
});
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
