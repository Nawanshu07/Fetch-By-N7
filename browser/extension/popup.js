import {gofilePermission, nativeRequest} from "./handoff.js";

const capture = document.querySelector("#capture");
const media = document.querySelector("#media");
const status = document.querySelector("#status");
const indicator = document.querySelector("#indicator");
const retry = document.querySelector("#retry");
const outcome = document.querySelector("#outcome");
const gofile = document.querySelector("#gofile");
const gofileNote = document.querySelector("#gofile-note");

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
  outcome.textContent = [lastOutcome, lastReason].filter(Boolean).join(" · ");
  outcome.hidden = !lastOutcome;
}

const settings = await chrome.storage.local.get({captureEnabled: true, mediaButtons: true});
capture.checked = settings.captureEnabled;
capture.disabled = false;
media.checked = settings.mediaButtons;
media.disabled = false;
showOutcome();
capture.addEventListener("change", () => chrome.storage.local.set({captureEnabled: capture.checked}));
media.addEventListener("change", () => chrome.storage.local.set({mediaButtons: media.checked}));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.lastOutcome || changes.lastReason) showOutcome();
  if (changes.captureEnabled) capture.checked = changes.captureEnabled.newValue;
  if (changes.mediaButtons) media.checked = changes.mediaButtons.newValue;
});
retry.addEventListener("click", checkConnection);
checkConnection();

async function showGofilePermission() {
  const connected = await chrome.permissions.contains(gofilePermission);
  gofile.dataset.connected = String(connected);
  gofile.textContent = connected ? "Disconnect GoFile" : "Connect GoFile";
  gofile.disabled = false;
  gofileNote.textContent = connected ? "GoFile session access is enabled." :
    "Use your GoFile session for downloads from GoFile.";
}

gofile.addEventListener("click", async () => {
  gofile.disabled = true;
  try {
    if (gofile.dataset.connected === "true") {
      await chrome.permissions.remove(gofilePermission);
    } else {
      await chrome.permissions.request(gofilePermission);
    }
  } finally {
    await showGofilePermission();
  }
});
showGofilePermission();
