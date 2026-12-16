import {handoff, nativeRequest} from "./handoff.js";

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Holding filename determination also catches files that arrive in a single packet.
  handoff(item, chrome, suggest).catch(() => {});
  return true;
});

// A closed prompt should release its pending stream, even after a worker restart.
// The desktop ignores dismissal once the user has approved the download.
chrome.windows.onRemoved.addListener(async windowId => {
  const key = "review:" + windowId;
  const id = (await chrome.storage.session.get(key))[key];
  if (!id) return;
  await chrome.storage.session.remove(key);
  await nativeRequest(chrome, {action: "dismiss", id, expiresAt: Date.now() + 3000}).catch(() => {});
});
