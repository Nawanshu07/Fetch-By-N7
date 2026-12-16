// A blob or a session-only response cannot be fetched a second time. Keep the
// original filename callback pending while the user decides in the popup.
export async function reviewBrowserDownload(api, item, finishFilename, reason = "This file was created in your browser.") {
  const token = crypto.randomUUID();
  const url = api.runtime.getURL("review.html#" + token);
  let decide;
  const decision = new Promise(resolve => { decide = resolve; });
  let connected = false;
  function connect(port) {
    if (port.name !== token || port.sender?.url !== url) return;
    connected = true;
    port.onDisconnect.addListener(() => decide(false));
    port.onMessage.addListener(message => {
      if (typeof message === "boolean") decide(message);
    });
    port.postMessage({id: item.id, reason, name: (item.filename || "").split(/[\\/]/).pop() || "Download"});
  }
  api.runtime.onConnect.addListener(connect);
  const timeout = setTimeout(() => { if (!connected) decide(null); }, 8000);
  const expiry = setTimeout(() => decide(false), 600000);
  try {
    await api.windows.create({url, type: "popup", focused: true, width: 540, height: 255});
    const approved = await decision;
    if (approved === null) return "Continued in the browser";
    await finishFilename(!approved);
    return approved ? "Approved in the browser" : "Download declined";
  } finally {
    api.runtime.onConnect.removeListener(connect);
    clearTimeout(timeout);
    clearTimeout(expiry);
  }
}
