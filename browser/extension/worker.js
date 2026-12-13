import {handoff} from "./handoff.js";

chrome.downloads.onDeterminingFilename.addListener((item, suggest) => {
  // Holding filename determination also catches files that arrive in a single packet.
  handoff(item, chrome).catch(() => {}).finally(() => suggest());
  return true;
});
