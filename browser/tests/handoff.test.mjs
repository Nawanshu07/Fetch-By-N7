import assert from "node:assert/strict";
import test from "node:test";
import {handoff, makeRequest, youtubeVideo} from "../extension/handoff.js";

const item = {
  state: "in_progress", danger: "safe", id: 9,
  url: "https://example.org/download", finalUrl: "https://cdn.example.org/file.zip#top",
  filename: "C:\\Downloads\\file.zip", totalBytes: 13507, mime: "application/zip",
};

function event() {
  const listeners = new Set();
  return {
    addListener: listener => listeners.add(listener),
    removeListener: listener => listeners.delete(listener),
    fire: value => { for (const listener of listeners) listener(value); },
  };
}

function browser(enabled, reply) {
  const events = [];
  let current = item;
  const port = {
    onMessage: event(), onDisconnect: event(),
    postMessage(request) {
      events.push("sent");
      queueMicrotask(() => {
        if (!reply) {
          port.onDisconnect.fire();
          return;
        }
        events.push("reply");
        port.onMessage.fire(reply(request));
      });
    },
    disconnect() {},
  };
  const api = {
    events,
    runtime: {connectNative: () => port, onConnect: event(), getURL: path => "chrome-extension://test/" + path},
    windows: {create: async ({url}) => {
      const reply = event();
      const channel = {name: url.split("#")[1], sender: {url}, onDisconnect: event(), onMessage: reply,
        postMessage: () => reply.fire(true)};
      api.runtime.onConnect.fire(channel);
    }},
    storage: {local: {
      get: async () => ({captureEnabled: enabled}),
      set: async value => events.push(value.lastOutcome),
    }},
    downloads: {
      cancel: async id => {
        events.push("cancel " + id);
        current = {state: "interrupted", error: "USER_CANCELED"};
      },
      search: async () => current ? [current] : [],
      erase: async ({id}) => {
        events.push("erase " + id);
        current = undefined;
      },
    },
  };
  return api;
}

test("hands off a direct download with a basename and useful metadata", () => {
  const request = makeRequest(item);
  const {requestId, expiresAt, ...fields} = request;
  assert.match(requestId, /^[0-9a-f-]{36}$/);
  assert.ok(expiresAt > Date.now());
  assert.deepEqual(fields, {action: "enqueue", url: "https://cdn.example.org/file.zip",
    filename: "file.zip", expectedBytes: 13507, mime: "application/zip"});
});

test("leaves private, unsafe, and unsupported downloads in the browser", () => {
  for (const change of [
    {incognito: true}, {state: "complete"}, {paused: true}, {byExtensionId: "another"},
    {danger: "uncommon"}, {url: "blob:https://example.org/id"}, {finalUrl: "file:///local"},
    {url: "https://user:pass@example.org/file"},
  ]) {
    assert.equal(makeRequest({...item, ...change}), null);
  }
});

test("answers filename determination before canceling and erasing", async () => {
  const api = browser(true, request => ({requestId: request.requestId, ok: true, id: "job-3"}));
  await handoff(item, api, () => api.events.push("suggest"));
  assert.deepEqual(api.events, ["sent", "reply", "suggest", "cancel 9", "erase 9", "Sent to FetchX Download Manager"]);
});

test("leaves downloads in the browser on failed, unavailable, or mismatched host", async () => {
  for (const response of [null, () => ({ok: false}), () => ({requestId: "wrong", ok: true, id: "job-3"})]) {
    const api = browser(true, response);
    await handoff(item, api, () => api.events.push("suggest"));
    assert.equal(api.events.includes("cancel 9"), false);
    assert.deepEqual(api.events.slice(-2), ["suggest", "Approved in the browser"]);
  }
});

test("never calls suggest or cancel when Chrome has already removed the download", async () => {
  const api = browser(true, request => ({requestId: request.requestId, ok: true, id: "job-3"}));
  api.downloads.search = async () => [];
  await handoff(item, api, () => api.events.push("suggest"));
  assert.deepEqual(api.events, ["sent", "reply", "Sent to FetchX Download Manager"]);
});

test("disabled capture never contacts the host", async () => {
  const api = browser(false);
  await handoff(item, api);
  assert.deepEqual(api.events, []);
});

test("reports both copies if the browser cannot cancel an accepted handoff", async () => {
  const api = browser(true, request => ({requestId: request.requestId, ok: true, id: "job-3"}));
  api.downloads.cancel = async () => { throw new Error("Download already completed"); };
  await handoff(item, api);
  assert.equal(api.events.at(-1), "Queued in FetchX. Check the browser copy.");
});

test("automatically reads the GoFile cookie only for a supported transfer", async () => {
  const gofile = "https://store-na-phx-1.gofile.io/download/web/folder/file.rar";
  for (const [url, expected] of [[gofile, true],
    ["https://store.gofile.io.example.org/download/web/file.rar", false]]) {
    let checked = false;
    const api = browser(true, request => {
      assert.equal(request.gofileToken, expected ? "fake-token" : undefined);
      return {ok: true, requestId: request.requestId, id: "job"};
    });
    api.cookies = {get: async details => {
      checked = true;
      assert.deepEqual(details, {url: gofile, name: "accountToken"});
      return {value: "fake-token"};
    }};
    await handoff({...item, finalUrl: url}, api);
    assert.equal(checked, expected);
    assert.equal(api.events.at(-1), "Sent to FetchX Download Manager");
  }
});

test("resolves YouTube watch, shared, and Shorts links to the same video", () => {
  const normal = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
  for (const url of [normal + "&list=example", "https://youtu.be/aqz-KE-bpKQ?t=4",
    "https://m.youtube.com/shorts/aqz-KE-bpKQ"]) {
    assert.equal(youtubeVideo(url), normal);
  }
  for (const url of ["https://www.youtube.com/playlist?list=example", "https://youtube.com.example/watch?v=aqz-KE-bpKQ",
    "https://www.youtube.com/watch?v=invalid", "blob:https://www.youtube.com/example"]) {
    assert.equal(youtubeVideo(url), null);
  }
});

test("the YouTube context menu submits a video job instead of its HTML page", async () => {
  const watch = "https://www.youtube.com/watch?v=aqz-KE-bpKQ";
  const api = browser(true, (request) => {
    assert.equal(request.kind, "youtube");
    assert.equal(request.url, watch);
    assert.equal(request.filename, "Video title");
    assert.equal(request.quality, "2160");
    return {ok: true, requestId: request.requestId, id: "job"};
  });
  const done = new Promise((resolve) => api.action = {setBadgeText: resolve});
  api.downloads.onDeterminingFilename = event();
  api.storage.local.get = async () => ({youtubeQuality: "2160"});
  api.runtime.onMessage = event();
  api.runtime.onInstalled = event();
  let click;
  api.contextMenus = {onClicked: {addListener: (listener) => click = listener}};
  globalThis.chrome = api;
  try {
    await import("../extension/worker.js");
    click({menuItemId: "xdownload-youtube", pageUrl: watch}, {id: 9, url: watch, title: "Video title - YouTube"});
    const result = await done;
    assert.equal(result.text, "OK");
  } finally {
    delete globalThis.chrome;
  }
});
