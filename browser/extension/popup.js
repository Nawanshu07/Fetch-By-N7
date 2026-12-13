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

function showOutcome(value) {
  outcome.textContent = value ? `Last download · ${value}` : "";
  outcome.hidden = !value;
}

const settings = await chrome.storage.local.get({captureEnabled: true, lastOutcome: ""});
capture.checked = settings.captureEnabled;
capture.disabled = false;
showOutcome(settings.lastOutcome);
capture.addEventListener("change", () => chrome.storage.local.set({captureEnabled: capture.checked}));
chrome.storage.onChanged.addListener((changes, area) => {
  if (area !== "local") return;
  if (changes.lastOutcome) showOutcome(changes.lastOutcome.newValue);
  if (changes.captureEnabled) capture.checked = changes.captureEnabled.newValue;
});
retry.addEventListener("click", checkConnection);
checkConnection();
