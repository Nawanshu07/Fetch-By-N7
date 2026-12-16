const port = chrome.runtime.connect({name: location.hash.slice(1)});
const start = document.querySelector("#start");
const cancel = document.querySelector("#cancel");
const statusLine = document.querySelector("p");
const bar = document.querySelector("progress");
const heartbeat = setInterval(async () => {
  const [file] = await chrome.downloads.search({id: downloadId});
  if (file?.state !== "in_progress") window.close();
  else if (!approved) port.postMessage("waiting");
}, 15000);
let downloadId;
let approved = false;
port.onDisconnect.addListener(() => {
  clearInterval(heartbeat);
  if (!approved) window.close();
});
cancel.onclick = () => window.close();
port.onMessage.addListener(({id, name, reason}) => {
  downloadId = id;
  statusLine.textContent = reason + " Save it with your browser instead?";
  document.querySelector("h1").textContent = name;
  start.disabled = false;
  start.onclick = () => {
    approved = true;
    clearInterval(heartbeat);
    port.postMessage(true);
    start.textContent = "Close";
    start.onclick = () => window.close();
    cancel.onclick = () => chrome.downloads.cancel(id).catch(() => {});
    bar.hidden = false;
    async function update() {
      const [file] = await chrome.downloads.search({id});
      if (!file || file.state !== "in_progress") {
        const complete = file?.state === "complete";
        statusLine.textContent = complete ? "Download complete" : "Download stopped";
        bar.max = 1;
        bar.value = complete ? 1 : 0;
        cancel.hidden = !complete;
        cancel.textContent = "Show in folder";
        cancel.onclick = () => chrome.downloads.show(id);
        return;
      }
      if (file.totalBytes > 0) {
        bar.max = file.totalBytes;
        bar.value = file.bytesReceived;
      }
      statusLine.textContent = (file.paused ? "Paused" : "Downloading in browser") +
        " · " + (file.bytesReceived / 1048576).toFixed(2) + " MB";
      setTimeout(update, 500);
    }
    update();
  };
});
