(() => {
  if (chrome.extension.inIncognitoContext) return;
  const host = document.createElement("div");
  host.style.cssText = "all:initial!important;position:fixed!important;inset:0!important;pointer-events:none!important;z-index:2147483646!important";
  const shadow = host.attachShadow({mode: "open"});
  const style = new CSSStyleSheet();
  style.replaceSync(`
    button { position:absolute; display:flex; align-items:center; gap:7px; padding:5px 9px 5px 5px;
      min-height:32px; border:1px solid #5b443d; border-radius:8px; cursor:pointer;
      background:#221f25; color:#fff5ec; pointer-events:auto; box-shadow:0 2px 10px #0006;
      font:600 12px/1.35 system-ui,sans-serif; white-space:nowrap; }
    button:hover { background:#382d31; }
    button:focus-visible { outline:2px solid #fb764f; outline-offset:2px; }
    button:disabled { cursor:wait; }
    button[hidden] { display:none; }
    img { width:22px; height:22px; }
  `);
  shadow.adoptedStyleSheets = [style];
  const controls = new Map();
  const encrypted = new WeakSet();
  const selector = "audio, video";
  let enabled = false;
  let frame = 0;

  function youtubePage(media) {
    if (self !== top || !["www.youtube.com", "youtube.com", "m.youtube.com"].includes(location.hostname)) return null;
    if (!media.closest("#movie_player, ytd-reel-video-renderer[is-active], ytm-player")) return null;
    if (location.pathname === "/watch" && new URL(location.href).searchParams.has("v")) return location.href;
    if (/^\/(shorts|live)\/[^/]+\/?$/.test(location.pathname)) return location.href;
    return null;
  }

  function source(media) {
    const page = youtubePage(media);
    if (page) return page;
    if (media.srcObject || media.mediaKeys || encrypted.has(media)) return null;
    const candidate = media.currentSrc || media.src || Array.from(media.querySelectorAll("source"))
      .find(node => !node.type || media.canPlayType(node.type))?.src;
    if (!candidate) return null;
    try {
      const url = new URL(candidate);
      if (!["http:", "https:"].includes(url.protocol) || url.username || url.password ||
          /\.(m3u8|mpd)$/i.test(url.pathname)) return null;
      return url.href;
    } catch {
      return null;
    }
  }

  const resize = new ResizeObserver(schedule);
  function schedule() {
    if (!frame) frame = requestAnimationFrame(refresh);
  }

  function refresh() {
    frame = 0;
    for (const [media, button] of controls) {
      if (!enabled || !media.isConnected || !source(media)) {
        resize.unobserve(media);
        button.remove();
        controls.delete(media);
      }
    }
    if (!enabled) {
      host.remove();
      return;
    }
    for (const media of document.querySelectorAll(selector)) {
      if (!source(media)) continue;
      const rect = media.getBoundingClientRect();
      const visible = rect.width >= 120 && rect.height >= 22 && rect.bottom > 0 &&
        rect.top < innerHeight && rect.left < innerWidth && rect.right > 0 &&
        getComputedStyle(media).visibility === "visible";
      const button = controls.get(media) || (visible ? createControl(media) : null);
      if (!button) continue;
      button.hidden = !visible;
      if (!visible) continue;
      if (!host.isConnected) document.documentElement.append(host);
      const top = media.localName === "audio" && rect.top > 40 ? rect.top - 36 : rect.top + 6;
      button.style.top = Math.max(4, Math.min(innerHeight - 34, top)) + "px";
      button.style.right = Math.max(8, Math.min(innerWidth - 176, innerWidth - rect.right + 6)) + "px";
    }
  }

  function createControl(media) {
    const button = document.createElement("button");
    button.type = "button";
    const image = document.createElement("img");
    image.src = chrome.runtime.getURL("icons/icon-32.png");
    image.alt = "";
    const label = document.createElement("span");
    const original = "Download with XDownload";
    label.textContent = original;
    button.append(image, label);
    button.addEventListener("click", async event => {
      const url = source(media);
      if (!event.isTrusted || button.disabled || !url) return;
      event.stopPropagation();
      button.disabled = true;
      label.textContent = "Sending…";
      try {
        const response = await chrome.runtime.sendMessage({
          action: "enqueue-media", mediaKind: media.localName, url,
          title: youtubePage(media) ? document.title : undefined,
        });
        label.textContent = response?.ok ? "Added to XDownload" : "Couldn’t send file";
        button.title = response?.error || "";
      } catch {
        label.textContent = "Reload this page";
        button.title = "Reload the page after updating XDownload.";
      }
      setTimeout(() => { label.textContent = original; button.disabled = false; }, 3000);
    });
    shadow.append(button);
    controls.set(media, button);
    resize.observe(media);
    return button;
  }

  for (const name of ["loadstart", "loadedmetadata", "emptied", "play", "encrypted"]) {
    document.addEventListener(name, event => {
      if (name === "encrypted") encrypted.add(event.target);
      schedule();
    }, true);
  }
  const observer = new MutationObserver(records => {
    const mediaNode = node => node.nodeType === 1 &&
      (node.matches("audio, video, source") || node.querySelector("audio, video, source"));
    if (records.some(record => record.type === "attributes" ? mediaNode(record.target) :
        [...record.addedNodes, ...record.removedNodes].some(mediaNode))) schedule();
  });
  observer.observe(document.documentElement, {childList:true, subtree:true, attributes:true, attributeFilter:["src"]});
  addEventListener("scroll", schedule, {passive:true, capture:true});
  addEventListener("resize", schedule, {passive:true});
  addEventListener("popstate", schedule);
  document.addEventListener("yt-navigate-finish", schedule);
  chrome.storage.local.get({mediaButtons:true}).then(settings => {enabled = settings.mediaButtons; schedule();});
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area === "local" && changes.mediaButtons) {
      enabled = changes.mediaButtons.newValue ?? true;
      schedule();
    }
  });
})();
