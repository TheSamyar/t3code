import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { test } from "node:test";
import { runInNewContext } from "node:vm";

const source = readFileSync(new URL("extension/worker.js", import.meta.url), "utf8");
const research = source.slice(
  source.indexOf("function research("),
  source.indexOf("async function execute("),
);

function page() {
  let clicked;
  class Field {
    name = "keyword";
    get value() {
      return this.word;
    }
    set value(word) {
      this.word = word;
    }
    dispatchEvent() {}
  }
  const element = {
    checkVisibility: () => true,
    getClientRects: () => [{}],
    closest: () => null,
    matches: () => false,
    isConnected: true,
    getAttribute: () => null,
  };
  const button = (innerText) => ({
    ...element,
    innerText,
    click: () => {
      clicked = innerText;
    },
  });
  const field = Object.assign(new Field(), element, {
    form: { querySelectorAll: () => [button("Search")] },
  });
  const root = {
    innerText: "Research",
    querySelectorAll: (selector) =>
      selector.startsWith("input")
        ? [field]
        : [button("Questions"), button("Delete report"), button("Search keywords")],
  };
  const document = {
    body: root,
    visibilityState: "visible",
    querySelector: () => root,
    querySelectorAll: (selector) => (selector.startsWith("input[type=search]") ? [field] : []),
  };
  const location = new URL("https://example.com/en/reports/example");
  const run = runInNewContext(research + "\nresearch", {
    document,
    location,
    HTMLInputElement: Field,
    URL,
    Event,
  });
  return { run, field, location, document, clicked: () => clicked };
}

test("research controls and explicit search", () => {
  const p = page();
  assert.deepEqual([...p.run({ op: "read" }).controls], ["Questions"]);
  assert.ok(p.run({ op: "open", label: "Delete report" }).error);
  assert.ok(p.run({ op: "open", label: "Questions" }).ok);
  assert.equal(p.clicked(), "Questions");
  assert.ok(p.run({ op: "search", keyword: "electric car lease" }).ok);
  assert.equal(p.field.value, "electric car lease");
  assert.equal(p.clicked(), "Search");
  assert.equal(p.run({ op: "read" }).text, "Research");
});

test("block login, Google, verification, hidden tabs and ambiguous actions", () => {
  const p = page();
  p.location.href = "https://accounts.google.com";
  assert.ok(p.run({ op: "read" }).error);
  p.location.href = "https://example.com";
  for (const path of ["/en/users/sign_in", "/billing", "/api", "/settings", "/en/profile"]) {
    p.location.pathname = path;
    assert.ok(p.run({ op: "read" }).error);
  }
  p.location.pathname = "/en/reports/example";
  p.document.visibilityState = "hidden";
  assert.ok(p.run({ op: "read" }).error);
  p.document.visibilityState = "visible";
  p.document.body.innerText = "Verify you are human";
  assert.ok(p.run({ op: "search", keyword: "example" }).error);
  assert.equal(p.clicked(), undefined);
});

test("shared access follows the active web tab and pauses at private pages", () => {
  const p = page();
  for (const url of [
    "https://example.org/",
    "https://app.example.net/analytics",
    "http://example.com/",
  ]) {
    p.location.href = url;
    assert.equal(p.run({ op: "read" }).site, p.location.hostname);
  }
  for (const url of [
    "chrome://settings/",
    "file:///tmp/test",
    "https://example.org/#/login",
    "http://localhost:17940",
    "https://127.0.0.1/",
    "https://example.net/?token=test",
    "https://accounts.google.com/",
    "https://example.org/auth",
    "https://example.org/password",
    "https://example.org/#/billing",
  ]) {
    p.location.href = url;
    assert.ok(p.run({ op: "read" }).error, url);
  }
  p.location.href = "https://example.org/overview";
  assert.equal(p.run({ op: "read" }).site, "example.org");
});

test("background tabs keep the same private-page checks", () => {
  const p = page();
  p.document.visibilityState = "hidden";
  assert.ok(p.run({ op: "probe" }).error);
  assert.equal(p.run({ op: "read", owned: true }).text, "Research");
  p.location.href = "https://example.org/settings";
  assert.ok(p.run({ op: "read", owned: true }).error);
  p.location.href = "https://example.org/";
  p.document.body.innerText = "Verify your identity";
  assert.ok(p.run({ op: "open", owned: true, label: "Questions" }).error);
  assert.equal(p.clicked(), undefined);
});

test("parallel agents never steer another agent or the viewer", async () => {
  const pages = new Map([[1, "https://example.com/"]]);
  let next = 2;
  let active = 1;
  const listener = { addListener() {} };
  const chrome = {
    action: { onClicked: listener },
    permissions: { onRemoved: listener },
    runtime: { onStartup: listener, onInstalled: listener, onMessage: listener },
    scripting: {
      async executeScript({ target, args: [command] }) {
        const url = pages.get(target.tabId);
        if (command.op === "probe") return [{ result: { url } }];
        assert.equal(command.owned, true);
        assert.notEqual(target.tabId, 1);
        return [{ result: { site: new URL(url).hostname } }];
      },
    },
    tabs: {
      onRemoved: listener,
      async create(opts) {
        assert.equal(opts.active, false);
        const id = next++;
        pages.set(id, opts.url);
        return { id };
      },
      async update(id, { url }) {
        pages.set(id, url);
      },
      async query() {
        return [{ id: active }];
      },
      async get() {
        return { status: "complete" };
      },
      async remove(id) {
        pages.delete(id);
      },
    },
  };
  const route = runInNewContext(source + "\nroute", { chrome, URL });
  const send = (owner, op, site) => route({ owner, op, site }, 0);
  await Promise.all([send("a", "visit", "example.org"), send("b", "visit", "example.net")]);
  assert.equal((await send("a", "read")).site, "example.org");
  assert.equal((await send("b", "read")).site, "example.net");
  active = 2;
  assert.ok((await send("c", "read")).error);
  active = 1;
  assert.equal((await send("c", "read")).site, "example.com");
  await send("a", "visit", "example.edu");
  assert.equal((await send("a", "read")).site, "example.edu");
  assert.equal(pages.size, 4);
  await send("a", "close");
  assert.equal((await send("b", "read")).site, "example.net");
  assert.equal(pages.get(1), "https://example.com/");
  assert.equal(pages.size, 3);
});

test("only the extension approval page can start sharing and needs Chrome permission", async () => {
  let handler;
  let granted = false;
  let shared = false;
  const url = "chrome-extension://test/share.html";
  const listener = { addListener() {} };
  const chrome = {
    action: { onClicked: listener, setBadgeText() {} },
    tabs: { onRemoved: listener },
    permissions: { onRemoved: listener, contains: async () => granted },
    storage: {
      local: {
        get: async () => ({ shared }),
        set: async (state) => {
          shared = state.shared;
        },
      },
    },
    runtime: {
      id: "test",
      getURL: () => url,
      onStartup: listener,
      onInstalled: listener,
      onMessage: {
        addListener(fn) {
          handler = fn;
        },
      },
      connectNative: () => ({ onDisconnect: listener, onMessage: listener }),
    },
  };
  runInNewContext(source, { chrome, URL });
  const message = { op: "startSharing" };
  assert.equal(handler(message, { id: "test", url: "https://example.com/" }, assert.fail), false);
  assert.equal(handler(message, { id: "other", url }, assert.fail), false);
  const approve = () => new Promise((resolve) => handler(message, { id: "test", url }, resolve));
  assert.equal((await approve()).started, false);
  assert.equal(shared, false);
  granted = true;
  assert.equal((await approve()).started, true);
  assert.equal(shared, true);
});
