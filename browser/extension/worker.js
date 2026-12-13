import {describeFailure, directUrl, enqueue, handoff, makeEnqueue} from "./handoff.js";

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Holding filename determination also catches files that arrive in a single packet.
  handoff(item, chrome).catch(() => {}).finally(() => suggest());
  return true;
});

const mediaKinds = new Set(["audio", "video"]);
const menu = "xdownload-send";

async function send(url, mediaKind) {
  url = directUrl(url);
  if (!url || (mediaKind && /\.(m3u8|mpd)(?:$|\?)/i.test(url))) {
    return {ok: false, error: "This player needs a standalone audio or video file."};
  }
  let result;
  try {
    await enqueue(chrome, makeEnqueue(url, {mediaKind}));
    result = {ok: true};
  } catch (error) {
    result = {ok: false, error: describeFailure(error)};
  }
  await chrome.storage.local.set({
    lastOutcome: result.ok ? "Sent to XDownload Manager" : "XDownload could not accept the file",
    lastReason: result.error || "",
  });
  return result;
}

chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (message?.action !== "enqueue-media" || sender.id !== chrome.runtime.id ||
      !sender.tab || sender.tab.incognito || !directUrl(sender.url) ||
      !mediaKinds.has(message.mediaKind)) return false;
  send(message.url, message.mediaKind).then(reply, () => reply({ok: false, error: "Reload the page and try again."}));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => chrome.contextMenus.create({
    id: menu,
    title: "Download with XDownload",
    contexts: ["audio", "video", "link"],
    targetUrlPatterns: ["http://*/*", "https://*/*"],
  }));
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (info.menuItemId !== menu || tab?.incognito) return;
  send(info.srcUrl || info.linkUrl, mediaKinds.has(info.mediaType) ? info.mediaType : undefined)
    .then(result => chrome.action.setBadgeText({text: result.ok ? "OK" : "!", tabId: tab?.id}))
    .catch(() => {});
});
