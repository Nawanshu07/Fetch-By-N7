"use strict";
const $ = (id) => document.getElementById(id);
const names = {
  overview: "Overview",
  downloads: "Downloads",
  connections: "Connections",
  extension: "Browser extension",
  settings: "Settings",
};
const descriptions = {
  overview: "Monitor your downloads and internet connections.",
  downloads: "Search, sort, and control your download queue.",
  connections: "View the adapters available to XDownload.",
  extension: "Connect downloads and media from Chrome or Edge.",
  settings: "Set where files go and how many download at once.",
};
let state = { jobs: [], adapters: [], downloadFolder: "", parallel: 2 },
  page = "overview",
  filter = "all",
  selected = null,
  lastRows = "",
  toastTimer,
  refreshVersion = 0,
  settingsDirty = false,
  bulkBusy = false;
const pending = new Set();
const namesCollator = new Intl.Collator(undefined, {
  numeric: true,
  sensitivity: "base",
});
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
  for (const id of ["overview", "connections", "extension", "settings"])
    $(id).hidden = id !== page;
  $("queue").hidden = !["overview", "downloads"].includes(page);
  $("view-all").hidden = page !== "overview";
  $("transfer-stats").hidden = page !== "overview";
  $("page-description").textContent = descriptions[page];
  $("bulk-tools").hidden = page !== "downloads";
  if (page === "settings") showSettings();
  if (page === "extension") loadExtensionSetup();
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
const sorts = {
  newest: (a, b) => b.created - a.created,
  oldest: (a, b) => a.created - b.created,
  name: (a, b) => namesCollator.compare(a.name, b.name),
  size: (a, b) => b.total - a.total,
};
const rowActions = {
  queued: ["pause", "pause-fill", "Pause"],
  downloading: ["pause", "pause-fill", "Pause"],
  paused: ["resume", "play-fill", "Resume"],
  failed: ["resume", "arrow-clockwise", "Retry"],
  canceled: ["resume", "arrow-clockwise", "Retry"],
  completed: ["folder", "folder2-open", "Open folder for"],
};
const statusNames = {
  downloading: "Downloading",
  queued: "Queued",
  publishing: "Finishing",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  canceled: "Canceled",
};
function eta(job) {
  if (job.speed <= 0 || job.total <= job.received) return "";
  const seconds = Math.ceil((job.total - job.received) / job.speed);
  if (seconds < 60) return seconds + "s";
  const minutes = Math.ceil(seconds / 60);
  return minutes < 60
    ? minutes + "m"
    : Math.floor(minutes / 60) + "h " + (minutes % 60) + "m";
}
function statusBadge(job) {
  const mark = elem("span", "status " + job.status);
  const cause = job.status === "failed" && job.source === "YouTube" ? {
    "YouTube rate limit": "Rate limited",
    "YouTube access required": "Access required",
    "YouTube format unavailable": "Format unavailable",
  }[job.mode] : null;
  mark.append(
    elem("span", "status-dot"),
    elem("span", "", cause || statusNames[job.status] || job.status),
  );
  if (cause) mark.title = job.error;
  return mark;
}
function fileAppearance(name) {
  if (/\.(zip|7z|rar|tar|gz)$/i.test(name)) return ["zip", "amber"];
  if (/\.(mp4|webm|mkv|mov)$/i.test(name)) return ["play", "violet"];
  if (/\.(mp3|wav|flac|m4a|ogg)$/i.test(name)) return ["music", "violet"];
  if (/\.(png|jpg|jpeg|webp|gif)$/i.test(name)) return ["image", "mint"];
  if (/\.(pdf)$/i.test(name)) return ["pdf", "coral"];
  return ["", "slate"];
}
function showJob(id) {
  selected = id;
  renderDetail();
  $("detail-dialog").showModal();
}
function renderRows() {
  const query = $("search").value.trim().toLowerCase();
  const sort = $("sort").value;
  let jobs = state.jobs.filter(
    (job) =>
      (filter === "all" ||
        (filter === "active" ? active(job) : job.status === filter)) &&
      job.name.toLowerCase().includes(query),
  );
  jobs.sort(sorts[sort] || sorts.newest);
  if (page === "overview") jobs = jobs.slice(0, 6);
  const signature = JSON.stringify([jobs, filter, query, [...pending]]);
  if (signature === lastRows) return;
  lastRows = signature;
  const previous = document.activeElement?.dataset.focusKey;
  const fragment = document.createDocumentFragment();
  for (const job of jobs) fragment.append(renderJob(job));
  $("job-list").replaceChildren(fragment);
  if (previous) {
    Array.from($("job-list").querySelectorAll("[data-focus-key]"))
      .find((button) => button.dataset.focusKey === previous)
      ?.focus({ preventScroll: true });
  }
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
function renderJob(job) {
  const row = elem("div", "job-row row-grid");
  row.dataset.job = job.id;
  const name = elem("button", "job-name");
  name.type = "button";
  name.dataset.focusKey = job.id + "-name";
  name.title = job.name;
  name.onclick = () => showJob(job.id);
  const [suffix, color] = fileAppearance(job.name);
  const tile = elem("span", "file-icon " + color),
    title = elem("span");
  tile.append(icon("file-earmark" + (suffix ? "-" + suffix : "")));
  title.append(elem("b", "", job.name), elem("small", "", job.source));
  name.append(tile, title);

  const progressCell = elem("div", "progress-cell"),
    progress = elem("progress");
  progress.max = 100;
  const known = job.total > 0 || job.status === "completed";
  if (known)
    progress.value =
      job.status === "completed" ? 100 : (100 * job.received) / job.total;
  progress.setAttribute("aria-label", "Progress for " + job.name);
  const progressText = known
    ? Math.floor(progress.value) + "%"
    : job.status === "downloading"
      ? bytes(job.received)
      : "?";
  progressCell.append(elem("span", "", progressText));
  if (known || job.status === "downloading") progressCell.append(progress);

  const speed = elem("div", "job-speed");
  speed.append(elem("b", "", job.speed > 0 ? bytes(job.speed) + "/s" : "?"));
  const time = eta(job);
  if (time) speed.append(elem("small", "", time + " left"));

  const actions = elem("div", "row-actions");
  const quick = rowActions[job.status];
  if (quick) {
    const [action, mark, label] = quick;
    const button = rowButton(mark, label + " " + job.name, job.id + "-quick");
    button.disabled = pending.has(job.id);
    button.onclick = () => changeJob(job, action);
    actions.append(button);
  }
  const details = rowButton(
    "three-dots",
    "Details for " + job.name,
    job.id + "-details",
  );
  details.onclick = () => showJob(job.id);
  actions.append(details);

  row.append(
    name,
    statusBadge(job),
    elem("span", "job-size", job.total ? bytes(job.total) : "?"),
    progressCell,
    speed,
    actions,
  );
  return row;
}
function rowButton(mark, label, key) {
  const button = elem("button", "icon-button");
  button.type = "button";
  button.dataset.focusKey = key;
  button.setAttribute("aria-label", label);
  button.title = label;
  button.append(icon(mark));
  return button;
}
async function changeJob(job, action) {
  if (pending.has(job.id)) return;
  if (
    action === "cancel" &&
    !(await confirmAction(
      "Cancel download?",
      "XDownload will discard the downloaded part of " + job.name + ".",
      "Cancel download",
    ))
  )
    return;
  pending.add(job.id);
  renderRows();
  try {
    await post("jobs/" + encodeURIComponent(job.id) + "/" + action);
    if (action === "remove" && $("detail-dialog").open)
      $("detail-dialog").close();
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    pending.delete(job.id);
    renderRows();
    if ($("detail-dialog").open) renderDetail();
  }
}
function confirmAction(title, copy, action) {
  const dialog = $("confirm-dialog");
  $("confirm-title").textContent = title;
  $("confirm-copy").textContent = copy;
  $("confirm-button").textContent = action;
  return new Promise((resolve) => {
    dialog.querySelector("form").onsubmit = (event) => {
      event.preventDefault();
      dialog.close();
      resolve(event.submitter?.value === "confirm");
    };
    dialog.oncancel = () => resolve(false);
    dialog.showModal();
  });
}
function bulkActions() {
  return {
    "pause-all": [
      "pause",
      state.jobs.filter((job) =>
        ["queued", "downloading"].includes(job.status),
      ),
    ],
    "resume-all": [
      "resume",
      state.jobs.filter((job) => job.status === "paused"),
    ],
    "clear-completed": [
      "remove",
      state.jobs.filter((job) => job.status === "completed"),
    ],
  };
}
function renderBulk() {
  for (const [id, [, jobs]] of Object.entries(bulkActions()))
    $(id).disabled = bulkBusy || !jobs.length;
}
async function runBulk(id) {
  if (bulkBusy) return;
  const [action, jobs] = bulkActions()[id];
  const ready = jobs.filter((job) => !pending.has(job.id));
  if (!ready.length) return;
  if (
    action === "remove" &&
    !(await confirmAction(
      "Clear completed downloads?",
      "This removes finished jobs from the queue. The downloaded files stay in their folders.",
      "Clear completed",
    ))
  )
    return;
  bulkBusy = true;
  ready.forEach((job) => pending.add(job.id));
  renderBulk();
  renderRows();
  try {
    if (action === "remove") {
      const { removed } = await post("queue/clear-completed");
      toast(removed + (removed === 1 ? " download removed" : " downloads removed"));
      await refresh();
      return;
    }
    const results = await Promise.allSettled(
      ready.map((job) =>
        post("jobs/" + encodeURIComponent(job.id) + "/" + action),
      ),
    );
    const done = results.filter(
      (result) => result.status === "fulfilled",
    ).length;
    const label = { pause: "paused", resume: "resumed", remove: "removed" }[
      action
    ];
    toast(
      done +
        (done === 1 ? " download " : " downloads ") +
        label +
        (done < ready.length ? ". Some jobs had already changed." : ""),
    );
    await refresh();
  } catch (error) {
    toast(error.message);
  } finally {
    ready.forEach((job) => pending.delete(job.id));
    bulkBusy = false;
    renderBulk();
    renderRows();
  }
}
function renderDetail() {
  const job = state.jobs.find((j) => j.id === selected);
  if (!job) {
    $("detail-dialog").close();
    return;
  }
  $("detail-name").textContent = job.name;
  const rows = [
    ["Status", statusNames[job.status] || job.status],
    [
      "Received",
      bytes(job.received) + (job.total ? " / " + bytes(job.total) : ""),
    ],
    ["Speed", bytes(job.speed) + "/s"],
    ["Source", job.source],
    ["Save path", job.path],
    ["Transfer mode", job.mode || "Waiting"],
  ];
  if (eta(job)) rows.push(["Time remaining", eta(job)]);
  const adapterData = Object.entries(job.per_adapter || {});
  const contributions = elem("section", "adapter-contributions");
  if (adapterData.length) {
    const max = adapterData.reduce((sum, [, count]) => sum + count, 0);
    contributions.append(elem("h3", "", "Connection usage"));
    for (const [name, count] of adapterData) {
      const label = elem("div", "contribution-label");
      label.append(elem("span", "", name), elem("strong", "", bytes(count)));
      const bar = elem("progress");
      bar.max = Math.max(max, 1);
      bar.value = count;
      bar.setAttribute("aria-label", "Data received on " + name);
      contributions.append(label, bar);
    }
  }
  if (job.error) rows.push(["Message", job.error]);
  const actions = elem("div", "detail-actions");
  if (job.source === "YouTube" && job.status === "failed" &&
      /^https:\/\/www\.youtube\.com\/watch\?v=[\w-]{11}$/.test(job.url)) {
    const link = elem("a", "secondary", "Open on YouTube");
    link.href = job.url;
    link.target = "_blank";
    link.rel = "noopener noreferrer";
    actions.append(link);
  }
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
    if (action === "resume" && ["canceled", "failed"].includes(job.status))
      b.textContent = "Retry";
    b.disabled = pending.has(job.id);
    b.onclick = () => changeJob(job, action);
    actions.append(b);
  }
  const focused = document.activeElement?.dataset.action;
  $("detail-body").replaceChildren(
    ...rows.map(([k, v]) => {
      const r = elem("div", "detail-line");
      r.append(elem("b", "", k), elem("span", "", v));
      return r;
    }),
    contributions,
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
  $("active-count").textContent = jobs.filter(
    (j) => j.status === "downloading",
  ).length;
  $("peak-speed").textContent = bytes(Math.max(0, ...speedHistory)) + "/s";
  $("queued-total").textContent = jobs.filter(
    (j) => j.status === "queued",
  ).length;
  $("paused-total").textContent = jobs.filter(
    (j) => j.status === "paused",
  ).length;
  $("completed-total").textContent = jobs.filter(
    (j) => j.status === "completed",
  ).length;
  renderBulk();
  if (page === "settings" && !settingsDirty) showSettings();
  $("received").textContent = bytes(jobs.reduce((s, j) => s + j.received, 0));
  $("live-label").textContent = speed
    ? "Receiving data"
    : "Waiting for transfers";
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
  const version = ++refreshVersion;
  try {
    const response = await fetch("/api/state", { cache: "no-store" });
    if (!response.ok) throw Error();
    const next = await response.json();
    if (version !== refreshVersion) return;
    state = next;
    speedHistory.push(state.jobs.reduce((total, job) => total + job.speed, 0));
    if (speedHistory.length > 45) speedHistory.shift();
    render();
    drawWave();
    $("offline").hidden = true;
    $("service-status").textContent = "Engine online";
  } catch {
    if (version !== refreshVersion) return;
    $("offline").hidden = false;
    $("service-status").textContent = "Reconnecting";
  }
}
function syncQualityField() {
  let youtubeLink = false;
  try {
    const url = new URL($("url").value);
    const videoPath = url.pathname === "/watch" ? url.searchParams.has("v") :
      /^\/(shorts|live|embed)\/[^/]+\/?$/.test(url.pathname);
    youtubeLink = url.protocol === "https:" && (url.hostname === "youtu.be" ||
      (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname) && videoPath));
  } catch {
    // An empty or incomplete link doesn't need a quality control.
  }
  $("youtube-quality-field").hidden = !youtubeLink;
  $("connection-field").hidden = youtubeLink;
  return youtubeLink;
}
$("url").addEventListener("input", syncQualityField);
function addDialog() {
  $("add-form").reset();
  syncQualityField();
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
  const youtubeLink = syncQualityField();
  const adapters = youtubeLink ? [] : [...$("adapter-options").querySelectorAll(":checked")].map(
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
      filename: $("filename").value.trim() || null,
      destination: $("destination").value.trim() || null,
      adapters,
      quality: youtubeLink ? $("youtube-quality").value : null,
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
async function loadExtensionSetup() {
  try {
    const response = await fetch("/api/extension-setup");
    if (!response.ok) throw Error();
    const { folder, browsers } = await response.json();
    $("extension-path").value = folder;
    $("copy-extension-folder").disabled = !folder;
    $("browser-setup-manual").hidden = browsers.length > 0;
    document.querySelectorAll("[data-browser]").forEach((button) => {
      button.hidden = !browsers.includes(button.dataset.browser);
    });
  } catch {
    $("browser-setup-manual").hidden = false;
    $("extension-path").placeholder = "Use Open folder to find the extension";
  }
}
document.querySelectorAll("[data-browser]").forEach((button) => {
  button.onclick = () =>
    post("browser-extensions", { browser: button.dataset.browser }).catch(
      (error) => {
        $("browser-setup-manual").hidden = false;
        toast(error.message);
      },
    );
});
$("copy-extension-folder").onclick = async () => {
  try {
    await navigator.clipboard.writeText($("extension-path").value);
    toast("Extension folder copied");
  } catch {
    $("extension-path").select();
    toast("Press Ctrl+C to copy the selected path");
  }
};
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
$("sort").value = Object.hasOwn(sorts, localStorage.getItem("sort"))
  ? localStorage.getItem("sort")
  : "newest";
$("sort").onchange = () => {
  localStorage.setItem("sort", $("sort").value);
  renderRows();
};
for (const id of Object.keys(bulkActions())) $(id).onclick = () => runBulk(id);
$("paste-link").onclick = async () => {
  try {
    const url = (await navigator.clipboard.readText()).trim();
    $("url").value = url;
    syncQualityField();
    $("url").focus();
  } catch {
    $("form-error").textContent = "Use Ctrl+V to paste the link.";
    $("url").focus();
  }
};
function showSettings() {
  if (settingsDirty) return;
  $("settings-folder").value = state.downloadFolder;
  $("settings-parallel").value = state.parallel;
  $("settings-parallel").max = state.maxParallel || 6;
}
$("settings-form").oninput = () => {
  settingsDirty = true;
};
$("reset-folder").onclick = () => {
  $("settings-folder").value = state.defaultFolder || state.downloadFolder;
  settingsDirty = true;
};
$("settings-form").onsubmit = async (event) => {
  event.preventDefault();
  $("save-settings").disabled = true;
  $("settings-error").textContent = "";
  try {
    const settings = await post("settings", {
      downloadFolder: $("settings-folder").value,
      parallel: $("settings-parallel").valueAsNumber,
    });
    Object.assign(state, settings);
    settingsDirty = false;
    showSettings();
    toast("Settings saved");
    await refresh();
  } catch (error) {
    $("settings-error").textContent = error.message;
  } finally {
    $("save-settings").disabled = false;
  }
};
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
go(new URLSearchParams(location.search).get("setup") === "browser" ? "extension" : "overview");
(async function poll() {
  await refresh();
  setTimeout(poll, 1200);
})();
