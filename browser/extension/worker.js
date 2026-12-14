import {describeFailure, directUrl, enqueue, handoff, makeEnqueue, youtubeVideo} from "./handoff.js";

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Holding filename determination also catches files that arrive in a single packet.
  handoff(item, chrome, suggest).catch(() => {});
  return true;
});

const mediaKinds = new Set(["audio", "video"]);
const menu = "xdownload-send";
const youtubeMenu = "xdownload-youtube";

async function send(url, mediaKind, title) {
  const video = youtubeVideo(url);
  const filename = typeof title === "string" ? title.replace(/\s*-\s*YouTube\s*$/i, "").slice(0, 175) : undefined;
  url = directUrl(url);
  if (!url || (mediaKind && /\.(m3u8|mpd)(?:$|\?)/i.test(url))) {
    return {ok: false, error: "This player needs a standalone audio or video file."};
  }
  let result;
  try {
    let request;
    if (video) {
      const {youtubeQuality} = await chrome.storage.local.get({youtubeQuality: "1080"});
      request = makeEnqueue(video, {kind: "youtube", filename, quality: youtubeQuality ?? "1080"});
    } else {
      request = makeEnqueue(url, {mediaKind});
    }
    await enqueue(chrome, request);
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
  const video = youtubeVideo(message.url);
  if (video && video !== youtubeVideo(sender.url)) return false;
  send(message.url, message.mediaKind, message.title)
    .then(reply, () => reply({ok: false, error: "Reload the page and try again."}));
  return true;
});

chrome.runtime.onInstalled.addListener(() => {
  chrome.contextMenus.removeAll(() => {
    chrome.contextMenus.create({
      id: menu,
      title: "Download with XDownload",
      contexts: ["audio", "video", "link"],
      targetUrlPatterns: ["http://*/*", "https://*/*"],
    });
    chrome.contextMenus.create({
      id: youtubeMenu,
      title: "Download this YouTube video with XDownload",
      contexts: ["page", "video", "audio"],
      documentUrlPatterns: ["https://*.youtube.com/watch*", "https://*.youtube.com/shorts/*", "https://*.youtube.com/live/*"],
    });
  });
});

chrome.contextMenus.onClicked.addListener((info, tab) => {
  if (![menu, youtubeMenu].includes(info.menuItemId) || tab?.incognito) return;
  const url = info.menuItemId === youtubeMenu ? info.pageUrl : info.srcUrl || info.linkUrl;
  const video = youtubeVideo(url);
  const title = video && video === youtubeVideo(tab?.url) ? tab.title : undefined;
  send(url, mediaKinds.has(info.mediaType) ? info.mediaType : undefined, title)
    .then(result => chrome.action.setBadgeText({text: result.ok ? "OK" : "!", tabId: tab?.id}))
    .catch(() => {});
});
