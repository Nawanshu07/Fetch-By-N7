import {nativeRequest} from "./handoff.js";

const capture = document.querySelector("#capture");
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
  const currentName = text => text.replaceAll("XDownload Manager", "Fetch by N7 Download Manager")
    .replaceAll("XDownload", "Fetch by N7")
    .replaceAll("FetchN7", "Fetch by N7");
  outcome.textContent = [lastOutcome, lastReason].filter(Boolean).map(currentName).join(" · ");
  outcome.hidden = !lastOutcome;
}

const settings = await chrome.storage.local.get({captureEnabled: true});
capture.checked = settings.captureEnabled;
capture.disabled = false;
showOutcome();
capture.addEventListener("change", () => chrome.storage.local.set({captureEnabled: capture.checked}));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.lastOutcome || changes.lastReason) showOutcome();
  if (changes.captureEnabled) capture.checked = changes.captureEnabled.newValue;
});
retry.addEventListener("click", checkConnection);
checkConnection();
