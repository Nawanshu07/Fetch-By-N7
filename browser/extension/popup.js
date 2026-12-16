import {nativeRequest} from "./handoff.js";

const capture = document.querySelector("#capture");
const media = document.querySelector("#media");
const quality = document.querySelector("#youtube-quality");
const status = document.querySelector("#status");
const indicator = document.querySelector("#indicator");
const retry = document.querySelector("#retry");
const outcome = document.querySelector("#outcome");

async function checkConnection() {
  retry.hidden = true;
  indicator.dataset.state = "checking";
  status.textContent = "Checking desktop connection…";
  let connected = false;
  try {
    const reply = await nativeRequest(chrome, {action: "ping"});
    connected = reply?.ok === true;
  } catch {
    // An absent or stopped native host leaves browser downloads available.
  }
  status.textContent = connected ? "Desktop connection ready" : "Desktop connection unavailable";
  indicator.dataset.state = connected ? "connected" : "offline";
  retry.hidden = connected;
}

async function showOutcome() {
  const {lastOutcome, lastReason} = await chrome.storage.local.get({lastOutcome: "", lastReason: ""});
  // Older versions stored display strings in the profile.
  const currentName = text => text.replaceAll("XDownload Manager", "FetchX Download Manager")
    .replaceAll("XDownload", "FetchX");
  outcome.textContent = [lastOutcome, lastReason].filter(Boolean).map(currentName).join(" · ");
  outcome.hidden = !lastOutcome;
}

const settings = await chrome.storage.local.get({captureEnabled: true, mediaButtons: true, youtubeQuality: "1080"});
capture.checked = settings.captureEnabled;
capture.disabled = false;
media.checked = settings.mediaButtons;
media.disabled = false;
quality.value = settings.youtubeQuality;
quality.disabled = false;
showOutcome();
capture.addEventListener("change", () => chrome.storage.local.set({captureEnabled: capture.checked}));
media.addEventListener("change", () => chrome.storage.local.set({mediaButtons: media.checked}));
quality.addEventListener("change", () => chrome.storage.local.set({youtubeQuality: quality.value}));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.lastOutcome || changes.lastReason) showOutcome();
  if (changes.captureEnabled) capture.checked = changes.captureEnabled.newValue;
  if (changes.mediaButtons) media.checked = changes.mediaButtons.newValue;
  if (changes.youtubeQuality) quality.value = changes.youtubeQuality.newValue ?? "1080";
});
retry.addEventListener("click", checkConnection);
checkConnection();
