"use strict";
const $ = (id) => document.getElementById(id);
const names = {
  overview: "Overview",
  downloads: "Downloads",
  connections: "Connections",
  extension: "Browser extension",
};
let state = { jobs: [], adapters: [], downloadFolder: "" },
  page = "overview",
  filter = "all",
  selected = null,
  lastRows = "",
  toastTimer;
const speedHistory = [];
const elem = (tag, cls, value) => {
  const item = document.createElement(tag);
  if (cls) item.className = cls;
  if (value != null) item.textContent = value;
  return item;
};
const icon = (name) => {
  const element = elem("i", "i-" + name);
  element.setAttribute("aria-hidden", "true");
  return element;
};
function bytes(n) {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let index = 0,
    amount = Math.max(0, Number(n) || 0);
  while (amount >= 1000 && index < 4) {
    amount /= 1000;
    index++;
  }
  return (
    amount.toLocaleString(undefined, {
      maximumFractionDigits: amount < 10 && index ? 1 : 0,
    }) +
    " " +
    units[index]
  );
}
const active = (job) =>
  ["downloading", "queued", "publishing"].includes(job.status);
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3500);
}
async function post(path, data = {}) {
  const response = await fetch("/api/" + path, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(data),
  });
  const result = await response.json();
  if (!response.ok) throw Error(result.error || "Request failed");
  return result;
}
function go(target) {
  page = target;
  for (const id of ["overview", "connections", "extension"])
    $(id).hidden = id !== page;
  $("queue").hidden = !["overview", "downloads"].includes(page);
  $("view-all").hidden = page !== "overview";
  $("page-title").textContent = $("crumb-title").textContent = names[page];
  document.title = "XDownload — " + names[page];
  document.querySelectorAll("[data-page]").forEach((b) => {
    b.classList.toggle("current", b.dataset.page === page);
    if (b.dataset.page === page) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  $("sidebar").classList.remove("shown");
  document.querySelector(".mobile-nav").setAttribute("aria-expanded", "false");
  drawWave();
  renderRows();
}
function adapterRow(adapter) {
  const row = elem("div", "adapter-row"),
    label = elem("span"),
    tile = elem("span", "adapter-icon");
  tile.append(
    icon(
      /wireless|wi-fi/i.test(adapter.type + " " + adapter.name)
        ? "wifi"
        : "ethernet",
    ),
  );
  label.append(
    elem("b", "", adapter.name),
    elem(
      "small",
      "",
      adapter.hasGateway
        ? "Internet gateway available"
        : "Local network adapter",
    ),
  );
  row.append(tile, label);
  return row;
}
function renderRows() {
  const query = $("search").value.trim().toLowerCase();
  let jobs = state.jobs.filter(
    (j) =>
      (filter === "all" ||
        (filter === "active" ? active(j) : j.status === filter)) &&
      j.name.toLowerCase().includes(query),
  );
  if (page === "overview") jobs = jobs.slice(0, 6);
  const signature = JSON.stringify([jobs, filter, query]);
  if (signature === lastRows) return;
  lastRows = signature;
  const previous = document.activeElement?.dataset.job;
  $("job-list").replaceChildren(
    ...jobs.map((j) => {
      const row = elem("button", "job-row row-grid"),
        name = elem("span", "job-name"),
        tile = elem("span", "file-icon"),
        title = elem("span");
      row.dataset.job = j.id;
      tile.append(
        icon(
          /\.(zip|7z|rar)$/i.test(j.name) ? "file-earmark-zip" : "file-earmark",
        ),
      );
      title.append(elem("b", "", j.name), elem("small", "", j.source));
      name.append(tile, title);
      const progress = elem("progress");
      progress.max = 100;
      if (j.total > 0 || j.status === "completed")
        progress.value =
          j.status === "completed" ? 100 : (100 * j.received) / j.total;
      progress.setAttribute("aria-label", "Download progress");
      row.append(
        name,
        elem("span", "status " + j.status, j.status),
        elem("span", "", j.total ? bytes(j.total) : "—"),
        progress,
        icon("chevron-right"),
      );
      row.onclick = () => {
        selected = j.id;
        renderDetail();
        $("detail-dialog").showModal();
      };
      return row;
    }),
  );
  if (previous)
    Array.from($("job-list").children)
      .find((b) => b.dataset.job === previous)
      ?.focus({ preventScroll: true });
  $("empty").hidden = jobs.length > 0;
  $("empty-title").textContent = query
    ? "No matching files"
    : filter === "all"
      ? "Your queue is clear"
      : "No " + filter + " downloads";
  $("empty-description").textContent = query
    ? "Try a different filename."
    : filter === "all"
      ? "Add a download link or capture a file from your browser."
      : "Files with this status appear here.";
}
function renderDetail() {
  const job = state.jobs.find((j) => j.id === selected);
  if (!job) {
    $("detail-dialog").close();
    return;
  }
  $("detail-name").textContent = job.name;
  const rows = [
    ["Status", job.status],
    [
      "Received",
      bytes(job.received) + (job.total ? " / " + bytes(job.total) : ""),
    ],
    ["Speed", bytes(job.speed) + "/s"],
    ["Source", job.source],
    ["Save path", job.path],
    ["Transfer mode", job.mode || "Waiting"],
  ];
  if (job.speed > 0 && job.total > job.received)
    rows.push([
      "Time remaining",
      Math.ceil((job.total - job.received) / job.speed) + " s",
    ]);
  for (const [name, n] of Object.entries(job.per_adapter || {}))
    rows.push([name, bytes(n)]);
  if (job.error) rows.push(["Message", job.error]);
  const actions = elem("div", "detail-actions");
  const commands = {
    queued: ["pause", "cancel"],
    downloading: ["pause", "cancel"],
    paused: ["resume", "cancel", "remove"],
    completed: ["open", "folder", "remove"],
    failed: ["resume", "remove"],
    canceled: ["resume", "remove"],
  };
  for (const action of commands[job.status] || []) {
    const b = elem(
      "button",
      "secondary",
      { folder: "Open folder", open: "Open file", remove: "Remove from list" }[
        action
      ] || action[0].toUpperCase() + action.slice(1),
    );
    b.dataset.action = action;
    b.onclick = async () => {
      try {
        await post("jobs/" + encodeURIComponent(job.id) + "/" + action);
        if (action === "remove") $("detail-dialog").close();
        await refresh();
      } catch (e) {
        toast(e.message);
      }
    };
    actions.append(b);
  }
  const focused = document.activeElement?.dataset.action;
  $("detail-body").replaceChildren(
    ...rows.map(([k, v]) => {
      const r = elem("div", "detail-line");
      r.append(elem("b", "", k), elem("span", "", v));
      return r;
    }),
    actions,
  );
  if (focused)
    Array.from(actions.children)
      .find((b) => b.dataset.action === focused)
      ?.focus({ preventScroll: true });
}
function render() {
  const jobs = state.jobs,
    speed = jobs.reduce((s, j) => s + j.speed, 0);
  [$("speed").textContent, $("speed-unit").textContent] =
    bytes(speed).split(" ");
  $("speed-unit").append("/s");
  $("active-count").textContent = jobs.filter(active).length;
  $("received").textContent = bytes(jobs.reduce((s, j) => s + j.received, 0));
  $("live-label").textContent = speed
    ? "Receiving data"
    : "Listening for transfers";
  $("nav-count").textContent = $("queue-count").textContent = jobs.length;
  const adapters = state.adapters || [],
    reachable = adapters.filter((a) => a.hasGateway);
  $("network-summary").replaceChildren(
    ...reachable.slice(0, 2).map(adapterRow),
  );
  if (!reachable.length)
    $("network-summary").append(elem("p", "", "System default connection"));
  $("adapter-list").replaceChildren(...adapters.map(adapterRow));
  $("open-folder").title = state.downloadFolder;
  renderRows();
  if ($("detail-dialog").open) renderDetail();
}
async function refresh() {
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (!response.ok) throw Error();
    state = await response.json();
    speedHistory.push(state.jobs.reduce((total, job) => total + job.speed, 0));
    if (speedHistory.length > 45) speedHistory.shift();
    render();
    drawWave();
    $("offline").hidden = true;
    $("service-status").textContent = "Engine online";
  } catch {
    $("offline").hidden = false;
    $("service-status").textContent = "Reconnecting";
  }
}
function addDialog() {
  $("add-form").reset();
  $("form-error").textContent = "";
  $("destination").placeholder = state.downloadFolder || "Downloads";
  $("adapter-options").replaceChildren(
    ...state.adapters.map((a) => {
      const l = elem("label"),
        c = elem("input");
      c.type = "checkbox";
      c.value = a.name;
      l.append(c, document.createTextNode(" " + a.name));
      return l;
    }),
  );
  $("adapter-hint").textContent =
    "Leave unchecked for the system default. Selecting an adapter allows this download to use its data.";
  $("add-dialog").showModal();
  $("url").focus();
}
$("add-form").onsubmit = async (event) => {
  event.preventDefault();
  const adapters = [...$("adapter-options").querySelectorAll(":checked")].map(
    (x) => x.value,
  );
  if (adapters.length > 2) {
    $("form-error").textContent = "Choose up to two adapters.";
    return;
  }
  $("start").disabled = true;
  try {
    await post("jobs", {
      url: $("url").value.trim(),
      destination: $("destination").value.trim() || null,
      adapters,
    });
    $("add-dialog").close();
    $("search").value = "";
    setFilter("all");
    go("downloads");
    await refresh();
    toast("Download added");
  } catch (e) {
    $("form-error").textContent = e.message;
  } finally {
    $("start").disabled = false;
  }
};
function setFilter(value) {
  filter = value;
  document.querySelectorAll("[data-filter]").forEach((b) => {
    const chosen = b.dataset.filter === value;
    b.classList.toggle("selected", chosen);
    b.setAttribute("aria-pressed", chosen);
  });
  renderRows();
}
document
  .querySelectorAll("[data-filter]")
  .forEach((b) => (b.onclick = () => setFilter(b.dataset.filter)));
document
  .querySelectorAll("[data-page],[data-go]")
  .forEach((b) => (b.onclick = () => go(b.dataset.page || b.dataset.go)));
document
  .querySelectorAll(".new-download")
  .forEach((b) => (b.onclick = addDialog));
document
  .querySelectorAll(".close")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));
for (const [id, path] of [
  ["open-folder", "download-folder"],
  ["extension-folder", "extension-folder"],
])
  $(id).onclick = () => post(path).catch((e) => toast(e.message));
$("search").oninput = () => go("downloads");
document.onkeydown = (e) => {
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "k" &&
    !document.querySelector("dialog[open]")
  ) {
    e.preventDefault();
    $("search").focus();
  }
};
document.querySelector(".mobile-nav").onclick = (e) =>
  e.currentTarget.setAttribute(
    "aria-expanded",
    $("sidebar").classList.toggle("shown"),
  );
function theme(dark) {
  document.documentElement.dataset.theme = dark ? "dark" : "light";
  $("theme").replaceChildren(icon(dark ? "sun" : "moon"));
  localStorage.setItem("theme", dark ? "dark" : "light");
}
$("theme").onclick = () =>
  theme(document.documentElement.dataset.theme !== "dark");
theme(localStorage.getItem("theme") === "dark");
$("dateline").textContent = new Intl.DateTimeFormat(undefined, {
  weekday: "long",
  month: "long",
  day: "numeric",
}).format(new Date());
function drawWave() {
  const canvas = $("wave"),
    w = canvas.clientWidth,
    h = canvas.clientHeight;
  if (!w || !h) return;
  const scale = Math.min(devicePixelRatio, 2);
  canvas.width = w * scale;
  canvas.height = h * scale;
  const ctx = canvas.getContext("2d");
  ctx.scale(scale, scale);
  ctx.lineWidth = 0.85;
  const peak = Math.max(...speedHistory, 0);
  if (peak > 0) {
    const left = w * 0.42,
      right = w - 23,
      bottom = h - 47,
      top = 30;
    ctx.strokeStyle = "#ffffff18";
    for (let line = 0; line < 4; line++) {
      const y = top + ((bottom - top) * line) / 3;
      ctx.beginPath();
      ctx.moveTo(left, y);
      ctx.lineTo(right, y);
      ctx.stroke();
    }
    const points = speedHistory.map((speed, index) => [
      right - ((speedHistory.length - index - 1) * (right - left)) / 44,
      bottom - ((bottom - top) * speed) / peak,
    ]);
    const trace = new Path2D();
    points.forEach(([x, y], index) =>
      index ? trace.lineTo(x, y) : trace.moveTo(x, y),
    );
    ctx.strokeStyle = "#ff987d";
    ctx.lineWidth = 2;
    ctx.stroke(trace);
    const [x, y] = points.at(-1);
    ctx.fillStyle = "#ffad96";
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
  const gradient = ctx.createLinearGradient(w * 0.32, h, w, 0);
  gradient.addColorStop(0, "transparent");
  gradient.addColorStop(0.32, "#a45564");
  gradient.addColorStop(0.65, "#ff916f");
  gradient.addColorStop(0.84, "#f6b7a2");
  gradient.addColorStop(1, "#ae6778");
  ctx.strokeStyle = gradient;
  for (let i = 0; i < 58; i++) {
    const t = i / 57;
    ctx.beginPath();
    ctx.moveTo(w * 0.27, h * (1.06 + t * 0.24));
    ctx.bezierCurveTo(
      w * (0.5 + t * 0.15),
      h * (1.16 - t * 0.48),
      w * (0.46 + t * 0.17),
      h * (-0.26 + t * 0.45),
      w * (0.76 + t * 0.05),
      h * (0.42 + t * 0.28),
    );
    ctx.bezierCurveTo(
      w * (0.87 + t * 0.08),
      h * (0.86 - t * 0.64),
      w * 0.97,
      h * (0.28 - t * 0.75),
      w * 1.1,
      h * (0.17 - t * 0.85),
    );
    ctx.stroke();
  }
}
new ResizeObserver(drawWave).observe($("wave"));
go("overview");
(async function poll() {
  await refresh();
  setTimeout(poll, 1200);
})();
