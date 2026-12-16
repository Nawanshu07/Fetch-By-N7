import {reviewBrowserDownload} from "./review.js";
export const HOST = "com.xdownload.manager";
const handoffTimeout = 25000;

export function directUrl(value) {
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

export function youtubeVideo(value) {
  const clean = directUrl(value);
  if (!clean) return null;
  const url = new URL(clean);
  if (url.protocol !== "https:" || url.port) return null;
  let id;
  if (url.hostname === "youtu.be") {
    id = url.pathname.replace(/^\/|\/$/g, "");
  } else if (["youtube.com", "www.youtube.com", "m.youtube.com"].includes(url.hostname)) {
    id = url.pathname === "/watch" ? url.searchParams.get("v") :
      url.pathname.match(/^\/(?:shorts|live|embed)\/([^/]+)\/?$/)?.[1];
  }
  return /^[A-Za-z0-9_-]{11}$/.test(id || "") ? "https://www.youtube.com/watch?v=" + id : null;
}

export function isGofileDownload(value) {
  const url = new URL(value);
  return url.protocol === "https:" && !url.port && !url.username && !url.password &&
    /^(store|cold)[a-z0-9-]*\.gofile\.io$/.test(url.hostname) && url.pathname.startsWith("/download/web/");
}

async function gofileSession(api, url) {
  if (!isGofileDownload(url) || !api.cookies) return undefined;
  try {
    const cookie = await api.cookies.get({url, name: "accountToken"});
    return cookie?.value || undefined;
  } catch {
    return undefined;
  }
}

export function makeRequest(item) {
  if (item.state !== "in_progress" || item.paused || item.incognito || item.byExtensionId
      || item.danger !== "safe" || !directUrl(item.url)) {
    return null;
  }
  const url = directUrl(item.finalUrl || item.url);
  if (!url) return null;

  const request = makeEnqueue(url, {
    filename: (item.filename || "").split(/[\\/]/).pop() || "download",
  });
  if (Number.isSafeInteger(item.totalBytes) && item.totalBytes > 0) {
    request.expectedBytes = item.totalBytes;
  }
  const referrer = directUrl(item.referrer);
  if (referrer && new URL(referrer).origin === new URL(url).origin) request.referrer = referrer;
  if (item.mime) request.mime = item.mime;
  return request;
}

export function makeEnqueue(url, metadata = {}) {
  return {
    ...metadata,
    action: "enqueue",
    url,
    requestId: crypto.randomUUID(),
    expiresAt: Date.now() + handoffTimeout,
  };
}

export async function enqueue(api, request) {
  const gofileToken = await gofileSession(api, request.url);
  if (gofileToken) request = {...request, gofileToken};
  const reply = await nativeRequest(api, {...request, browserPopup: true});
  if (reply?.ok !== true || reply.requestId !== request.requestId || !reply.id) {
    const message = reply?.error || "The desktop app did not accept the file.";
    if (isGofileDownload(request.url) && /HTTP Error (401|403)|browser session/i.test(message)) {
      throw new Error(gofileToken ?
        "GoFile rejected this session. Refresh the GoFile page and try again." :
        "GoFile has no active session for this file. Refresh the GoFile page and try again.");
    }
    throw new Error(message);
  }
  // Older hosts open their own window. New hosts let the active browser own it.
  if (reply.port !== undefined) {
    if (!Number.isInteger(reply.port) || reply.port < 1 || reply.port > 65535 ||
        !/^[a-f0-9]{32}$/.test(reply.id)) throw new Error("Invalid transfer address.");
    const url = `http://127.0.0.1:${reply.port}/transfer.html?id=${reply.id}`;
    try {
      await api.windows.create({url, type: "popup", focused: true, width: 680, height: 400});
    } catch {
      try {
        await api.tabs.create({url, active: true});
      } catch (error) {
        await nativeRequest(api, {action: "dismiss", id: reply.id, expiresAt: Date.now() + 3000}).catch(() => {});
        throw error;
      }
    }
  }
  return reply;
}

export function describeFailure(error) {
  const message = String(error?.message || "");
  if (/^GoFile (rejected this session|has no active session)/.test(message)) return message;
  if (/native messaging host|desktop app disconnected|desktop app timed out/i.test(message)) {
    return "Desktop connection unavailable. Check the extension setup.";
  }
  if (/HTTP Error (401|403)|browser session|different file/i.test(message)) {
    return "The site only provided this file to the browser session.";
  }
  if (/standalone audio or video/i.test(message)) return message;
  if (/^(YouTube support needs|Select a YouTube video)/.test(message)) return message;
  return "FetchX could not start this file. Try opening the desktop app.";
}

export async function handoff(item, api, suggest = () => {}) {
  let filenamePending = true;

  async function finishFilename(cancel = false) {
    if (!filenamePending) return;
    filenamePending = false;
    // Chrome accepts a filename response only while the item is still in progress.
    // Send the cancellation in the same turn, before Chrome can save a small file.
    const [current] = await api.downloads.search({id: item.id});
    if (current?.state !== "in_progress") return;
    suggest();
    if (cancel) await api.downloads.cancel(item.id);
  }

  try {
    await capture(item, api, finishFilename);
  } finally {
    await finishFilename();
  }
}

async function capture(item, api, finishFilename) {
  const {captureEnabled} = await api.storage.local.get({captureEnabled: true});
  if (!captureEnabled) return;
  const request = makeRequest(item);
  if (!request) {
    if (item.state === "in_progress" && !item.paused && !item.incognito && !item.byExtensionId &&
        item.danger === "safe" && /^(blob:|data:)/i.test(item.url)) {
      const lastOutcome = await reviewBrowserDownload(api, item, finishFilename);
      await api.storage.local.set({lastOutcome, lastReason: "Browser-generated file"});
    } else if (!item.incognito && !item.byExtensionId) {
      await api.storage.local.set({lastOutcome: "Continued in the browser",
        lastReason: "Chrome flagged this file or the link could not be handed off."});
    }
    return;
  }

  let accepted = false;
  let outcome;
  let reason = "";
  try {
    await enqueue(api, request);
    accepted = true;
    await finishFilename(true);
    const [canceled] = await api.downloads.search({id: item.id});
    if (canceled?.state === "complete") throw new Error("The browser already saved the file.");
    if (canceled?.error === "USER_CANCELED") {
      await api.downloads.erase({id: item.id}).catch(() => {});
    }
    outcome = "Sent to FetchX Download Manager";
  } catch (error) {
    outcome = accepted ? "Queued in FetchX. Check the browser copy." : "Continued in the browser";
    if (!accepted) {
      reason = describeFailure(error);
      outcome = await reviewBrowserDownload(api, item, finishFilename, reason);
    }
  }
  await api.storage.local.set({lastOutcome: outcome, lastReason: reason});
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
