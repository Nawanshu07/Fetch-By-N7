export const HOST = "com.xdownload.manager";
const handoffTimeout = 25000;

function directUrl(value) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
      return null;
    }
    url.hash = "";
    return url.href;
  } catch {
    return null;
  }
}

export function makeRequest(item) {
  if (item.state !== "in_progress" || item.paused || item.incognito || item.byExtensionId
      || item.danger !== "safe" || !directUrl(item.url)) {
    return null;
  }
  const url = directUrl(item.finalUrl || item.url);
  if (!url) return null;

  const request = {
    action: "enqueue",
    requestId: crypto.randomUUID(),
    expiresAt: Date.now() + handoffTimeout,
    url,
    filename: (item.filename || "").split(/[\\/]/).pop() || "download",
  };
  if (Number.isSafeInteger(item.totalBytes) && item.totalBytes > 0) {
    request.expectedBytes = item.totalBytes;
  }
  if (item.mime) request.mime = item.mime;
  return request;
}

export async function handoff(item, api) {
  const request = makeRequest(item);
  if (!request) return;
  const {captureEnabled} = await api.storage.local.get({captureEnabled: true});
  if (!captureEnabled) return;

  let accepted = false;
  let outcome;
  try {
    const reply = await nativeRequest(api, request);
    if (reply?.ok !== true || reply.requestId !== request.requestId || !reply.id) {
      throw new Error("The desktop app did not accept the file.");
    }
    accepted = true;
    await api.downloads.cancel(item.id);
    outcome = "Sent to XDownload Manager";
  } catch {
    outcome = accepted ? "Queued in XDownload. Check the browser copy." : "Continued in the browser";
  }
  await api.storage.local.set({lastOutcome: outcome});
}

export function nativeRequest(api, message) {
  return new Promise((resolve, reject) => {
    const port = api.runtime.connectNative(HOST);
    const timeout = message.action === "ping" ? 5000 : Math.max(0, message.expiresAt - Date.now());
    const timer = setTimeout(() => finish(reject, new Error("Desktop app timed out.")), timeout);
    function finish(settle, value) {
      clearTimeout(timer);
      port.onDisconnect.removeListener(disconnected);
      port.onMessage.removeListener(received);
      port.disconnect();
      settle(value);
    }
    function disconnected() {
      const message = api.runtime.lastError?.message || "Desktop app disconnected.";
      finish(reject, new Error(message));
    }
    function received(message) {
      finish(resolve, message);
    }
    port.onDisconnect.addListener(disconnected);
    port.onMessage.addListener(received);
    try {
      port.postMessage(message);
    } catch (error) {
      finish(reject, error);
    }
  });
}
