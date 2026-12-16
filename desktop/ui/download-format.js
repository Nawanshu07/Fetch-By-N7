"use strict";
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

const statusNames = {
  awaiting_confirmation: "Awaiting confirmation",
  downloading: "Downloading",
  queued: "Queued",
  publishing: "Finishing",
  paused: "Paused",
  completed: "Completed",
  failed: "Failed",
  canceled: "Canceled",
  unsupported: "Unsupported",
  removing: "Removing…",
};
function eta(job) {
  if (job.speed <= 0 || job.total <= job.received) return "";
  const seconds = Math.ceil((job.total - job.received) / job.speed);
  const hours = Math.floor(seconds / 3600);
  const minutes = Math.floor((seconds % 3600) / 60);
  const fields = [minutes, seconds % 60];
  if (hours) fields.unshift(hours);
  return fields.map((part) => String(part).padStart(2, "0")).join(":");
}
