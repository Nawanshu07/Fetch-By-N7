"use strict";
const $ = (id) => document.getElementById(id);
const id = new URLSearchParams(location.search).get("id");
const jobPath = `jobs/${encodeURIComponent(id || "")}`;
let job,
  revision = 0,
  busy = false,
  finished = false,
  connectionsView = "";

function setView(view) {
  for (const button of document.querySelectorAll("[data-panel]")) {
    const selected = button.dataset.panel === view;
    button.setAttribute("aria-pressed", selected);
    $(button.dataset.panel).hidden = !selected;
  }
}
document.querySelectorAll("[data-panel]").forEach((button) => {
  button.onclick = () => setView(button.dataset.panel);
});

function showError(text) {
  $("transfer-error").textContent = text;
  $("transfer-error").hidden = !text;
}

function showConnections() {
  const entries = Object.entries(job.per_adapter || {});
  $("link-status").textContent = job.status === "downloading"
    ? job.mode
    : statusNames[job.status] || job.status;
  const signature = JSON.stringify([entries, job.total, job.received]);
  if (signature === connectionsView) return;
  connectionsView = signature;
  const list = $("connection-list");
  const strip = $("connection-strip");
  list.replaceChildren();
  strip.replaceChildren();
  if (!entries.length) {
    list.textContent = "Connection usage appears when the transfer starts.";
    return;
  }
  const total = Math.max(job.total, job.received, 1);
  for (const [name, count] of entries) {
    const label = document.createElement("div");
    const size = document.createElement("strong");
    const progress = document.createElement("progress");
    label.className = "connection-reading";
    size.textContent = bytes(count);
    label.append(document.createTextNode(name), size);
    progress.max = Math.max(1, job.received);
    progress.value = count;
    progress.setAttribute("aria-label", "Share of downloaded data on " + name);
    list.append(label, progress);
    const segment = document.createElement("span");
    segment.style.width = `${Math.min(100, (count * 100) / total)}%`;
    strip.append(segment);
  }
}

function render() {
  const pending = job.status === "awaiting_confirmation";
  const completed = job.status === "completed";
  const percent =
    job.total > 0
      ? Math.min(100, Math.floor((10000 * job.received) / job.total) / 100)
      : null;
  const title =
    (percent !== null && !pending ? `${percent}% — ` : "") + job.name;
  document.title = "Fetch by N7 Transfer — " + job.name;
  $("file-name").textContent = title;
  $("file-name").title = job.name;
  $("origin").textContent = $("origin").title = job.url;
  $("phase").textContent = statusNames[job.status] || job.status;
  $("phase").dataset.status = job.status;
  $("total").textContent = job.total > 0 ? bytes(job.total) : "Unknown";
  $("destination").title = $("destination").textContent = job.path;
  $("save-path").textContent = job.path;
  $("received").textContent =
    bytes(job.received) + (percent !== null ? ` (${percent}%)` : "");
  $("rate").textContent = job.speed > 0 ? bytes(job.speed) + "/s" : "—";
  $("remaining").textContent = eta(job) || "—";
  $("resume-info").textContent = job.canResume
    ? "When the server accepts byte ranges"
    : job.mode
      ? "Starts again"
      : "—";
  $("source").textContent = job.source;
  $("mode").textContent =
    job.mode || (job.status === "queued" ? "Waiting for a transfer slot" : "");
  $("confirmation").hidden = !pending;
  $("auto-links-option").hidden = !pending || !job.auto_links || (job.total > 0 && job.total < 524288);
  document
    .querySelectorAll(".pending-fact")
    .forEach((item) => (item.hidden = !pending));
  document
    .querySelectorAll(".running-fact")
    .forEach((item) => (item.hidden = pending));
  $("progress-area").hidden = pending;
  if (percent === null && job.status === "downloading")
    $("progress").removeAttribute("value");
  else $("progress").value = percent ?? 0;
  showConnections();
  const running = ["queued", "downloading"].includes(job.status);
  const retry = ["failed", "canceled"].includes(job.status);
  $("download-button").hidden = !pending;
  $("cancel").hidden = !(pending || running || job.status === "paused");
  $("close").hidden = pending;
  $("pause").hidden = !(running || retry || job.status === "paused");
  $("pause").textContent = running ? "Pause" : retry ? "Retry" : "Resume";
  $("pause").dataset.action = running ? "pause" : "resume";
  $("folder").hidden = !completed;
  for (const button of document.querySelectorAll(".transfer-actions button"))
    button.disabled = busy;
}

async function refresh() {
  const version = ++revision;
  try {
    const response = await fetch("/api/" + jobPath, { cache: "no-store" });
    const next = await response.json();
    if (version !== revision || finished) return;
    if (response.status === 404) {
      closeView("This download request has closed.");
      return;
    }
    if (!response.ok) throw Error(next.error);
    const previousStatus = job?.status;
    job = next;
    render();
    showError(job.error);
    if (!previousStatus && job.status === "awaiting_confirmation")
      $("download-button").focus();
  } catch {
    if (version === revision && !finished)
      showError("Reconnecting to the download service…");
  }
}

function closeView(message) {
  finished = true;
  $("file-name").textContent = message;
  document
    .querySelectorAll(".transfer-shell section, .transfer-nav")
    .forEach((item) => (item.hidden = true));
  document.querySelectorAll(".transfer-actions button").forEach((item) => {
    item.hidden = item.id !== "close";
    item.disabled = false;
  });
  showError("");
}

async function command(action) {
  if (!job || busy || finished) return;
  busy = true;
  revision++;
  render();
  try {
    await post(`${jobPath}/${action}`, action === "confirm"
      ? {autoLinks: $("auto-links").checked} : {});
    if (action === "reject") {
      closeView("Download declined");
      window.close();
      return;
    }
    await refresh();
  } catch (error) {
    showError(error.message);
  } finally {
    busy = false;
    if (!finished) {
      render();
      if (action === "confirm" && job.status !== "awaiting_confirmation")
        $("close").focus();
    }
  }
}

$("download-button").onclick = () => command("confirm");
$("pause").onclick = () => command($("pause").dataset.action);
$("folder").onclick = () => command("folder");
$("close").onclick = () => window.close();
$("cancel").onclick = () => {
  if (job.status === "awaiting_confirmation") command("reject");
  else {
    $("cancel-dialog").returnValue = "keep";
    $("cancel-dialog").showModal();
  }
};
$("cancel-dialog").onclose = () => {
  if ($("cancel-dialog").returnValue === "cancel") command("cancel");
};

if (!id || !/^[0-9a-f]{32}$/.test(id)) closeView("No download selected");
else
  (async function poll() {
    if (!busy) await refresh();
    if (!finished) setTimeout(poll, 650);
  })();
