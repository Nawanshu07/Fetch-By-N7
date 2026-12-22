"use strict";
const $ = (id) => document.getElementById(id);
const names = {
  overview: "Overview",
  downloads: "Downloads",
  connections: "Connections",
  extension: "Browser extension",
  settings: "Settings",
};
const filterNames = {
  all: "Downloads",
  active: "Active downloads",
  paused: "Paused downloads",
  completed: "Completed downloads",
  failed: "Failed downloads",
  unfinished: "Unfinished downloads",
  application: "Applications",
  video: "Videos",
  audio: "Audio",
  archive: "Archives",
  document: "Documents",
  other: "Other downloads",
};
let state = { jobs: [], adapters: [], downloadFolder: "", parallel: 2 },
  page = "downloads",
  filter = "all",
  selected = null,
  detailId = null,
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
const addedFormat = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});
const narrowWindow = matchMedia("(max-width: 760px)");
const navToggle = document.querySelector(".mobile-nav");
function showNavigation(visible) {
  document.body.classList.toggle(
    "nav-collapsed",
    !visible && !narrowWindow.matches,
  );
  $("sidebar").classList.toggle("shown", visible && narrowWindow.matches);
  navToggle.setAttribute("aria-expanded", visible);
}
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
const active = (job) =>
  ["downloading", "queued", "publishing"].includes(job.status);
function toast(message) {
  $("toast").textContent = message;
  $("toast").hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => ($("toast").hidden = true), 3500);
}
function go(target) {
  if (selected) lastRows = "";
  selected = null;
  page = target;
  for (const id of ["overview", "connections", "extension", "settings"])
    $(id).hidden = id !== page;
  $("queue").hidden = !["overview", "downloads"].includes(page);
  $("queue-title").hidden = page !== "overview";
  $("transfer-stats").hidden = page !== "overview";
  if (page === "settings") showSettings();
  if (page === "extension") loadExtensionSetup();
  const title = page === "downloads" ? filterNames[filter] : names[page];
  $("page-title").textContent =
    page === "downloads" && filter === "all" ? "Fetch by N7 Download Manager" : title;
  document.title = "Fetch by N7 — " + title;
  document.querySelectorAll(".nav-link").forEach((b) => {
    const current =
      b.dataset.page === page ||
      (page === "downloads" && b.dataset.filter === filter);
    b.classList.toggle("current", current);
    if (current) b.setAttribute("aria-current", "page");
    else b.removeAttribute("aria-current");
  });
  const sidebar = $("sidebar");
  const returnFocus =
    sidebar.classList.contains("shown") &&
    sidebar.contains(document.activeElement);
  if (narrowWindow.matches) showNavigation(false);
  if (returnFocus) $("main").focus({ preventScroll: true });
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
  awaiting_confirmation: ["show", "arrow-up-right", "Review"],
  queued: ["pause", "pause-fill", "Pause"],
  downloading: ["pause", "pause-fill", "Pause"],
  paused: ["resume", "play-fill", "Resume"],
  failed: ["resume", "arrow-clockwise", "Retry"],
  canceled: ["resume", "arrow-clockwise", "Retry"],
  completed: ["folder", "folder2-open", "Open folder for"],
};
function statusBadge(job) {
  const mark = elem("span", "status " + job.status);
  mark.textContent = statusNames[job.status] || job.status;
  return mark;
}
function fileAppearance(name) {
  if (/\.(exe|msi|msix|msixbundle|appx|dmg|pkg|deb|rpm|apk)$/i.test(name))
    return ["code", "slate", "application"];
  if (/\.(zip|7z|rar|tar|gz|xz|bz2|tgz)$/i.test(name))
    return ["zip", "amber", "archive"];
  if (/\.(mp4|webm|mkv|mov|avi|m4v|wmv|mpg|mpeg)$/i.test(name))
    return ["play", "violet", "video"];
  if (/\.(mp3|wav|flac|m4a|ogg|opus|aac|aiff)$/i.test(name))
    return ["music", "violet", "audio"];
  if (/\.(png|jpg|jpeg|webp|gif)$/i.test(name))
    return ["image", "mint", "other"];
  if (/\.pdf$/i.test(name)) return ["pdf", "coral", "document"];
  if (/\.(txt|docx?|xlsx?|pptx?|csv|rtf|od[stp]|epub|md)$/i.test(name))
    return ["text", "slate", "document"];
  return ["", "slate", "other"];
}
function showJob(id) {
  const job = state.jobs.find((entry) => entry.id === id);
  if (job?.status === "awaiting_confirmation") {
    changeJob(job, "show");
    return;
  }
  detailId = id;
  renderDetail();
  $("detail-dialog").showModal();
}
function renderRows() {
  const query = $("search").value.trim().toLowerCase();
  const sort = $("sort").value;
  const selection = page === "overview" ? "all" : filter;
  let jobs = state.jobs.filter(
    (job) =>
      (selection === "all" ||
        job.status === selection ||
        (selection === "active" && active(job)) ||
        (selection === "unfinished" && job.status !== "completed") ||
        fileAppearance(job.name)[2] === selection) &&
      job.name.toLowerCase().includes(query),
  );
  jobs.sort(sorts[sort] || sorts.newest);
  if (page === "overview") jobs = jobs.slice(0, 6);
  if (!jobs.some(job => job.id === selected)) selected = null;
  renderBulk();
  const signature = JSON.stringify([jobs, selection, query, [...pending]]);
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
    : selection === "all"
      ? "Your queue is clear"
      : "No files in this view";
  $("empty-description").textContent = query
    ? "Try a different filename."
    : selection === "all"
      ? "Add a download link or capture a file from your browser."
      : "Choose All files to see the full queue.";
}
function renderJob(job) {
  const row = elem("div", "job-row row-grid");
  row.setAttribute("role", "row");
  row.dataset.job = job.id;
  const name = elem("button", "job-name");
  name.type = "button";
  name.dataset.focusKey = job.id + "-name";
  name.title = job.name;
  row.setAttribute("aria-selected", String(selected === job.id));
  row.ondblclick = (event) => {
    if (!event.target.closest(".row-actions")) showJob(job.id);
  };
  row.onclick = (event) => {
    if (event.target.closest(".row-actions")) return;
    selected = job.id;
    for (const item of $("job-list").children)
      item.setAttribute("aria-selected", String(item === row));
    renderBulk();
    document.querySelector('.job-row[aria-selected="true"] .job-name')?.focus({preventScroll: true});
  };
  name.onkeydown = (event) => {
    if (event.key === "Enter") {
      event.preventDefault();
      showJob(job.id);
    }
  };
  const [suffix, color] = fileAppearance(job.name);
  const tile = elem("span", "file-icon " + color),
    title = elem("span");
  tile.append(icon("file-earmark" + (suffix ? "-" + suffix : "")));
  title.append(elem("b", "", job.name));
  name.append(tile, title);

  const status = elem("div", "status-cell");
  if (job.status === "downloading") {
    const progress = elem("progress");
    progress.max = 100;
    if (job.total > 0) progress.value = (100 * job.received) / job.total;
    progress.setAttribute("aria-label", "Downloading " + job.name);
    status.classList.add("progress-cell");
    status.append(
      progress,
      elem(
        "span",
        "",
        job.total > 0 ? Math.floor(progress.value) + "%" : bytes(job.received),
      ),
    );
  } else {
    status.append(statusBadge(job));
  }

  const speed = elem(
    "span",
    "job-speed",
    job.speed > 0 ? bytes(job.speed) + "/s" : "—",
  );
  const time = elem("span", "job-eta", eta(job) || "—");
  const added = elem("time", "job-added", "—");
  const date = new Date(job.created * 1000);
  if (job.created && Number.isFinite(date.getTime())) {
    added.textContent = addedFormat.format(date);
    added.dateTime = date.toISOString();
    added.title = date.toLocaleString();
  }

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

  const file = elem("div", "job-file");
  file.append(name);
  for (const cell of [
    file,
    elem("span", "job-size", job.total ? bytes(job.total) : "—"),
    status,
    speed,
    time,
    added,
    actions,
  ]) {
    cell.setAttribute("role", "cell");
    row.append(cell);
  }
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
      "Fetch by N7 will discard the downloaded part of " + job.name + ".",
      "Cancel download",
    ))
  )
    return;
  if (action === "remove" && !(await confirmAction(
    "Remove " + job.name + "?",
    job.status === "completed" ? "Remove this entry from the queue. The saved file stays on disk."
      : "Stop this download and discard any partial file.",
    "Remove",
  ))) return;
  pending.add(job.id);
  renderRows();
  try {
    await post("jobs/" + encodeURIComponent(job.id) + "/" + action);
    if (action === "remove") {
      lastRows = "";
      if (selected === job.id) selected = null;
      if ($("detail-dialog").open) $("detail-dialog").close();
    }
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
const selectedActions = {
  "pause-all": ["pause", "Pause", "Pause all"],
  "resume-all": ["resume", "Resume", "Resume all"],
  "clear-completed": ["remove", "Remove", "Clear completed"],
};
function selectedJob() {
  return state.jobs.find(job => job.id === selected);
}
function renderBulk() {
  const job = selectedJob();
  const groups = bulkActions();
  for (const [id, [action, label, fallback]] of Object.entries(selectedActions)) {
    const button = $(id);
    const retry = action === "resume" && ["failed", "canceled"].includes(job?.status);
    const targets = groups[id][1];
    const eligible = job ? action === "remove" || retry || targets.includes(job) : targets.length;
    button.disabled = bulkBusy || !eligible || pending.has(job?.id) || job?.status === "removing";
    button.title = job ? (retry ? "Retry" : label) + " selected download" : fallback;
    button.setAttribute("aria-label", button.title);
  }
  const folder = $("open-folder");
  folder.title = job ? "Open folder for " + job.name : "Open downloads folder";
  folder.setAttribute("aria-label", folder.title);
}
async function runBulk(id) {
  if (bulkBusy) return;
  const job = selectedJob();
  if (job) return changeJob(job, selectedActions[id][0]);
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
      toast(
        removed + (removed === 1 ? " download removed" : " downloads removed"),
      );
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
  const job = state.jobs.find((j) => j.id === detailId);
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
  const commands = {
    queued: ["pause", "cancel"],
    downloading: ["pause", "cancel"],
    unsupported: ["remove"],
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
  const completed = jobs.filter((j) => j.status === "completed").length;
  $("completed-total").textContent = completed;
  $("footer-count").textContent =
    `${jobs.length} ${jobs.length === 1 ? "file" : "files"} · ${completed} completed`;
  if (page === "settings" && !settingsDirty) showSettings();
  $("received").textContent = bytes(jobs.reduce((s, j) => s + j.received, 0));
  $("live-label").textContent = speed
    ? "Receiving data"
    : "Waiting for transfers";
  $("queue-count").textContent = jobs.length;
  const adapters = state.adapters || [],
    reachable = adapters.filter((a) => a.hasGateway);
  $("network-summary").replaceChildren(
    ...reachable.slice(0, 2).map(adapterRow),
  );
  if (!reachable.length)
    $("network-summary").append(elem("p", "", "System default connection"));
  $("adapter-list").replaceChildren(...adapters.map(adapterRow));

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
  const adapters = [...$("adapter-options").querySelectorAll(":checked")].map(x => x.value);
  if (adapters.length > 2) {
    $("form-error").textContent = "Choose up to two adapters.";
    return;
  }
  $("start").disabled = true;
  try {
    const result = await post("jobs", {
      url: $("url").value.trim(),
      filename: $("filename").value.trim() || null,
      destination: $("destination").value.trim() || null,
      adapters,
      compact: true,
    });
    $("add-dialog").close();
    $("search").value = "";
    filter = "all";
    go("downloads");
    await refresh();
    toast(result.windowError || "Download added");
  } catch (e) {
    $("form-error").textContent = e.message;
  } finally {
    $("start").disabled = false;
  }
};
document.querySelectorAll("[data-filter]").forEach(
  (b) =>
    (b.onclick = () => {
      filter = b.dataset.filter;
      go("downloads");
    }),
);
document.querySelectorAll("[data-page],[data-go]").forEach(
  (b) =>
    (b.onclick = () => {
      const target = b.dataset.page || b.dataset.go;
      if (target === "downloads") filter = "all";
      go(target);
    }),
);
document
  .querySelectorAll(".new-download")
  .forEach((b) => (b.onclick = addDialog));
document
  .querySelectorAll(".close")
  .forEach((b) => (b.onclick = () => b.closest("dialog").close()));
for (const [id, path] of [

  ["extension-folder", "extension-folder"],
])
  $(id).onclick = () => post(path).catch((e) => toast(e.message));
$("open-folder").onclick = () => {
  const job = selectedJob();
  if (job) return changeJob(job, "folder");
  post("download-folder").catch(error => toast(error.message));
};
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
  if (selected && !document.querySelector("dialog[open]") &&
      !e.target.closest("input, textarea, select, [contenteditable]")) {
    if (e.key === "Delete" && !e.repeat) {
      e.preventDefault();
      $("clear-completed").click();
      return;
    }
    if (e.key === "Escape") {
      selected = null;
      lastRows = "";
      renderRows();
      return;
    }
  }
  if (
    (e.ctrlKey || e.metaKey) &&
    e.key.toLowerCase() === "k" &&
    !document.querySelector("dialog[open]")
  ) {
    e.preventDefault();
    $("search").focus();
  }
};
navToggle.onclick = () => {
  if ($("sidebar").classList.contains("shown")) showNavigation(false);
  else {
    showNavigation(true);
    document.querySelector(".sidebar-close").focus();
  }
};
document.querySelector(".sidebar-close").onclick = () => {
  showNavigation(false);
  navToggle.focus();
};
narrowWindow.addEventListener("change", () =>
  showNavigation(!narrowWindow.matches),
);
showNavigation(!narrowWindow.matches);
const themeOptions = document.querySelectorAll('input[name="theme"]');
function applyAppearance(value) {
  document.documentElement.dataset.theme = value;
  localStorage.setItem("appearance", value);
  themeOptions.forEach((choice) => (choice.checked = choice.value === value));
  $("theme-shortcut").replaceChildren(icon(value === "dark" ? "moon" : "sun"));
}
themeOptions.forEach(
  (choice) => (choice.onchange = () => applyAppearance(choice.value)),
);
$("theme-shortcut").onclick = () =>
  applyAppearance(
    document.documentElement.dataset.theme === "dark" ? "light" : "dark",
  );
applyAppearance(document.documentElement.dataset.theme);
$("sort").value = Object.hasOwn(sorts, localStorage.getItem("sort"))
  ? localStorage.getItem("sort")
  : "newest";
$("sort").onchange = () => {
  localStorage.setItem("sort", $("sort").value);
  renderRows();
};
for (const id of Object.keys(bulkActions())) $(id).onclick = () => runBulk(id);
async function pasteLink() {
  try {
    const url = (await navigator.clipboard.readText()).trim();
    $("url").value = url;
    $("url").focus();
  } catch {
    $("form-error").textContent = "Use Ctrl+V to paste the link.";
    $("url").focus();
  }
}
$("paste-link").onclick = pasteLink;
$("add-from-clipboard").onclick = () => {
  addDialog();
  pasteLink();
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
    ctx.strokeStyle = "#8ac1ff";
    ctx.lineWidth = 2;
    ctx.stroke(trace);
    const [x, y] = points.at(-1);
    ctx.fillStyle = "#aaceff";
    ctx.beginPath();
    ctx.arc(x, y, 3, 0, Math.PI * 2);
    ctx.fill();
    return;
  }
}
new ResizeObserver(drawWave).observe($("wave"));
go(
  new URLSearchParams(location.search).get("setup") === "browser"
    ? "extension"
    : "downloads",
);
(async function poll() {
  await refresh();
  setTimeout(poll, 1200);
})();
