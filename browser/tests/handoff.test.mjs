import assert from "node:assert/strict";
import test from "node:test";
import {gofilePermission, handoff, makeRequest} from "../extension/handoff.js";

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
  return {
    events,
    runtime: {connectNative: () => port},
    storage: {local: {
      get: async () => ({captureEnabled: enabled}),
      set: async value => events.push(value.lastOutcome),
    }},
    downloads: {
      cancel: async id => events.push("cancel " + id),
      search: async () => [{state: "interrupted", error: "USER_CANCELED"}],
      erase: async ({id}) => events.push("erase " + id),
    },
  };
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

test("cancels the browser download only after acknowledgment for this request", async () => {
  const api = browser(true, request => ({requestId: request.requestId, ok: true, id: "job-3"}));
  await handoff(item, api);
  assert.deepEqual(api.events, ["sent", "reply", "cancel 9", "erase 9", "Sent to XDownload Manager"]);
});

test("leaves downloads in the browser on failed, unavailable, or mismatched host", async () => {
  for (const response of [null, () => ({ok: false}), () => ({requestId: "wrong", ok: true, id: "job-3"})]) {
    const api = browser(true, response);
    await handoff(item, api);
    assert.equal(api.events.includes("cancel 9"), false);
    assert.equal(api.events.at(-1), "Continued in the browser");
  }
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
  assert.equal(api.events.at(-1), "Queued in XDownload. Check the browser copy.");
});

test("reads the GoFile cookie only for a supported transfer with permission", async () => {
  const gofile = "https://store-na-phx-1.gofile.io/download/web/folder/file.rar";
  for (const [url, allowed, expected] of [[gofile, true, true], [gofile, false, false],
    ["https://store.gofile.io.example.org/download/web/file.rar", true, false]]) {
    let checked = false;
    const api = browser(true, request => {
      assert.equal(request.gofileToken, expected ? "fake-token" : undefined);
      return {ok: true, requestId: request.requestId, id: "job"};
    });
    api.permissions = {contains: async request => {
      assert.deepEqual(request, gofilePermission);
      return allowed;
    }};
    api.cookies = {get: async details => {
      checked = true;
      assert.deepEqual(details, {url: gofile, name: "accountToken"});
      return {value: "fake-token"};
    }};
    await handoff({...item, finalUrl: url}, api);
    assert.equal(checked, expected);
    assert.equal(api.events.at(-1), "Sent to XDownload Manager");
  }
});
