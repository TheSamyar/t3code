import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeTest from "node:test";
import * as NodeVM from "node:vm";

const source = NodeFS.readFileSync(new URL("extension/worker.js", import.meta.url), "utf8");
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
  const run = NodeVM.runInNewContext(research + "\nresearch", {
    document,
    location,
    HTMLInputElement: Field,
    URL,
    Event,
  });
  return { run, field, location, document, clicked: () => clicked };
}

NodeTest.test("research controls and explicit search", () => {
  const p = page();
  NodeAssert.deepEqual([...p.run({ op: "read" }).controls], ["Questions"]);
  NodeAssert.ok(p.run({ op: "open", label: "Delete report" }).error);
  NodeAssert.ok(p.run({ op: "open", label: "Questions" }).ok);
  NodeAssert.equal(p.clicked(), "Questions");
  NodeAssert.ok(p.run({ op: "search", keyword: "electric car lease" }).ok);
  NodeAssert.equal(p.field.value, "electric car lease");
  NodeAssert.equal(p.clicked(), "Search");
  NodeAssert.equal(p.run({ op: "read" }).text, "Research");
});

NodeTest.test("block login, Google, verification, hidden tabs and ambiguous actions", () => {
  const p = page();
  p.location.href = "https://accounts.google.com";
  NodeAssert.ok(p.run({ op: "read" }).error);
  p.location.href = "https://example.com";
  for (const path of ["/en/users/sign_in", "/billing", "/api", "/settings", "/en/profile"]) {
    p.location.pathname = path;
    NodeAssert.ok(p.run({ op: "read" }).error);
  }
  p.location.pathname = "/en/reports/example";
  p.document.visibilityState = "hidden";
  NodeAssert.ok(p.run({ op: "read" }).error);
  p.document.visibilityState = "visible";
  p.document.body.innerText = "Verify you are human";
  NodeAssert.ok(p.run({ op: "search", keyword: "example" }).error);
  NodeAssert.equal(p.clicked(), undefined);
});

NodeTest.test("shared access follows the active web tab and pauses at private pages", () => {
  const p = page();
  for (const url of [
    "https://example.org/",
    "https://app.example.net/analytics",
    "http://example.com/",
  ]) {
    p.location.href = url;
    NodeAssert.equal(p.run({ op: "read" }).site, p.location.hostname);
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
    NodeAssert.ok(p.run({ op: "read" }).error, url);
  }
  p.location.href = "https://example.org/overview";
  NodeAssert.equal(p.run({ op: "read" }).site, "example.org");
});

NodeTest.test("background tabs keep the same private-page checks", () => {
  const p = page();
  p.document.visibilityState = "hidden";
  NodeAssert.ok(p.run({ op: "probe" }).error);
  NodeAssert.equal(p.run({ op: "read", owned: true }).text, "Research");
  p.location.href = "https://example.org/settings";
  NodeAssert.ok(p.run({ op: "read", owned: true }).error);
  p.location.href = "https://example.org/";
  p.document.body.innerText = "Verify your identity";
  NodeAssert.ok(p.run({ op: "open", owned: true, label: "Questions" }).error);
  NodeAssert.equal(p.clicked(), undefined);
});

NodeTest.test("parallel agents never steer another agent or the viewer", async () => {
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
        NodeAssert.equal(command.owned, true);
        NodeAssert.notEqual(target.tabId, 1);
        return [{ result: { site: new URL(url).hostname } }];
      },
    },
    tabs: {
      onRemoved: listener,
      async create(opts) {
        NodeAssert.equal(opts.active, false);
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
  const route = NodeVM.runInNewContext(source + "\nroute", { chrome, URL });
  const send = (owner, op, site) => route({ owner, op, site }, 0);
  await Promise.all([send("a", "visit", "example.org"), send("b", "visit", "example.net")]);
  NodeAssert.equal((await send("a", "read")).site, "example.org");
  NodeAssert.equal((await send("b", "read")).site, "example.net");
  active = 2;
  NodeAssert.ok((await send("c", "read")).error);
  active = 1;
  NodeAssert.equal((await send("c", "read")).site, "example.com");
  await send("a", "visit", "example.edu");
  NodeAssert.equal((await send("a", "read")).site, "example.edu");
  NodeAssert.equal(pages.size, 4);
  await send("a", "close");
  NodeAssert.equal((await send("b", "read")).site, "example.net");
  NodeAssert.equal(pages.get(1), "https://example.com/");
  NodeAssert.equal(pages.size, 3);
});

NodeTest.test(
  "only the extension approval page can start sharing and needs Chrome permission",
  async () => {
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
    NodeVM.runInNewContext(source, { chrome, URL });
    const message = { op: "startSharing" };
    NodeAssert.equal(
      handler(message, { id: "test", url: "https://example.com/" }, NodeAssert.fail),
      false,
    );
    NodeAssert.equal(handler(message, { id: "other", url }, NodeAssert.fail), false);
    const approve = () => new Promise((resolve) => handler(message, { id: "test", url }, resolve));
    NodeAssert.equal((await approve()).started, false);
    NodeAssert.equal(shared, false);
    granted = true;
    NodeAssert.equal((await approve()).started, true);
    NodeAssert.equal(shared, true);
  },
);
