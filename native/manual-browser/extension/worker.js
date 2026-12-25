// This function runs only in the main frame, on an explicit tool call.
// Keep the checks inside the injected function so navigation cannot bypass them.
function research(command) {
  const blocked = {
    error: "Private or restricted page. Ask the user to finish in Manual browser.",
  };
  function permitted(url) {
    const { hostname, protocol, port, username, password, pathname, search, hash } = url;
    const host = hostname.toLowerCase().replace(/\.$/, "");
    if (
      !["https:", "http:"].includes(protocol) ||
      port ||
      username ||
      password ||
      !host.includes(".") ||
      /(?:^|\.)(?:localhost|local|internal|home|lan|onion|test|invalid|arpa)$/.test(host) ||
      /(?:^|\.)(?:accounts?|signin|login|sso|idp|auth|oauth|passwords?|vault|payments?|wallet|myaccount|banking|checkout|pay|identity|billing)\./.test(
        host,
      ) ||
      /(?:^|\.)(?:chromewebstore\.google\.com|1password\.com|bitwarden\.com|lastpass\.com|appleid\.apple\.com|challenges\.cloudflare\.com)$/.test(
        host,
      ) ||
      /(?:\.\d+|\])$/.test(host)
    )
      return false;
    let path;
    try {
      path = decodeURIComponent(pathname + "#" + hash);
    } catch {
      return false;
    }
    if (
      /(?:^|[/#_-])(?:users?\/sign|sign[-_]?in|sign[-_]?up|log[-_]?in|log[-_]?out|auth|oauth2?|sso|register|passwords?|passkeys?|access|accounts?|admin|settings|billing|checkout|payments?|api|invite|verify|verification|mfa|otp|2fa|challenge|security|profile|tokens?|secrets?|credentials?|recovery|wallet|banking|private[-_]?key|api[-_]?keys?)(?:$|[/#?_-])/i.test(
        path,
      )
    )
      return false;
    return !/(?:^|[?&#])(?:code|.*token|auth|key|password|secret|session|signature|otp)=/i.test(
      search + hash,
    );
  }

  if (command.op === "validate") return { ok: permitted(new URL(command.url)) };
  if (
    !permitted(location) ||
    !document.body ||
    (command.owned !== true && document.visibilityState !== "visible")
  )
    return blocked;
  const visible = (node) =>
    node.checkVisibility({ checkVisibilityCSS: true, checkOpacity: true }) &&
    node.getClientRects().length > 0 &&
    !node.closest("[hidden],[aria-hidden=true]");
  if (
    [
      ...document.querySelectorAll(
        'input[type=password],input[autocomplete=one-time-code],input[autocomplete^="cc-"],iframe[src*="challenges.cloudflare.com"],iframe[src*="captcha"],[data-private]',
      ),
    ].some(visible) ||
    /verify you are human|checking your browser|just a moment\.\.\.|verify your identity|sign in to your existing account|authentication required|recovery (?:codes|phrase)|private key|backup codes|one.time (?:password|code)|enter (?:a |your )?(?:security|verification) code/i.test(
      document.body.innerText.slice(0, 8000),
    )
  )
    return blocked;
  if (command.op === "probe") {
    // Never return a URL to the agent. Only copy an eligible foreground page.
    return location.protocol === "https:" ? { url: location.href } : blocked;
  }
  const root = document.querySelector("main, [role=main]") || document.body;
  const label = (el) =>
    (el.innerText || el.getAttribute("aria-label") || el.title || "")
      .trim()
      .replace(/\s+/g, " ")
      .slice(0, 140);
  const risk =
    /delete|remove|upgrade|manage|payment|account|password|profile|subscribe|email|purchase|invite|api key|billing|credit card|sign.in|log.out|share|export|download|cancel|connect|publish|save|create|new search|generate|add to|start trial|buy|unsubscribe|confirm|checkout|revoke|edit|transfer|reset|install|authorize|send|release|destroy|deactivate|approve|accept|merge|deploy/i;
  const filter =
    /^(?:reports?|questions?|prepositions?|comparisons?|alphabeticals?|related|visuali[sz]ation|data|results?|volume|keywords?|people also ask|numbers|list view|wheel|history|next|previous|show more|view more|load more|overview|analytics|dashboard|details|next page|previous page|\d+)(?:\s+\(?[\d,]+\)?)?$/i;
  function safe(el) {
    const text = label(el);
    if (!text || risk.test(text) || el.disabled || el.closest("form,[role=dialog]")) return false;
    if (el.matches("a")) {
      return (
        el.origin === location.origin &&
        (!el.target || el.target === "_self") &&
        !el.hasAttribute("download") &&
        permitted(el) &&
        !risk.test(el.href)
      );
    }
    return filter.test(text) && !el.matches("[type=submit]");
  }
  const choices = [...root.querySelectorAll("a[href],button,[role=tab],[role=button]")].filter(
    (el) => visible(el) && safe(el),
  );
  if (command.op === "read") {
    const offset = Number.isSafeInteger(command.offset) ? Math.max(0, command.offset) : 0;
    const text = root.innerText;
    return {
      site: location.hostname,
      text: text.slice(offset, offset + 12000),
      total: text.length,
      controls: choices.slice(0, 100).map(label),
    };
  }
  if (command.op === "open") {
    const matches = choices.filter((el) => label(el) === command.label);
    if (matches.length !== 1)
      return { error: "Read your page and choose a unique navigation or filter label." };
    matches[0].click();
    return { ok: true };
  }
  if (
    command.op === "search" &&
    typeof command.keyword === "string" &&
    command.keyword.trim() &&
    command.keyword.length <= 120 &&
    !/[\x00-\x1f]/.test(command.keyword)
  ) {
    const fields = [
      ...document.querySelectorAll("input[type=search],input[type=text],input:not([type])"),
    ].filter(
      (el) =>
        visible(el) &&
        !el.disabled &&
        !el.readOnly &&
        !el.closest("[role=dialog]") &&
        /keyword|topic|search|seed|^q\b/i.test(
          [el.name, el.placeholder, el.getAttribute("aria-label")].join(" "),
        ),
    );
    if (fields.length !== 1) return { error: "Open a single search form in your tab." };
    const field = fields[0];
    const container =
      field.form || field.closest("[role=search]") || field.parentElement.parentElement;
    const buttons = [...container.querySelectorAll("button")].filter(
      (el) => visible(el) && /^(?:search|start search|search now|get results)$/i.test(label(el)),
    );
    if (
      buttons.length !== 1 ||
      (field.form?.action && new URL(field.form.action).origin !== location.origin)
    )
      return { error: "No unique search button. Ask the user to run this search." };
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(
      field,
      command.keyword.trim(),
    );
    field.dispatchEvent(new Event("input", { bubbles: true }));
    field.dispatchEvent(new Event("change", { bubbles: true }));
    if (!buttons[0].isConnected || buttons[0].disabled || field.value !== command.keyword.trim())
      return { error: "Check the search field in Chrome." };
    buttons[0].click();
    return { ok: true };
  }
  return { error: "Unsupported research action." };
}

async function execute(id, command) {
  try {
    const [entry] = await chrome.scripting.executeScript({
      target: { tabId: id, frameIds: [0] },
      func: research,
      args: [command],
    });
    return entry.result || { error: "No page available." };
  } catch {
    return { error: "Page unavailable or restricted by Chrome." };
  }
}

const sites = { origins: ["https://*/*", "http://*/*"] };
let port;
let generation = 0;

async function enabled() {
  return (
    (await chrome.storage.local.get("shared")).shared === true &&
    (await chrome.permissions.contains(sites))
  );
}

const tabs = new Map();
const busy = new Set();
const unavailable = { error: "Agent tab unavailable. Start with research_visit." };

chrome.tabs.onRemoved.addListener((id) => {
  for (const [owner, tab] of tabs) {
    if (tab === id) tabs.delete(owner);
  }
});

async function release(owner) {
  const id = tabs.get(owner);
  if (id !== undefined) {
    tabs.delete(owner);
    await chrome.tabs.remove(id).catch(() => {});
  }
  return { closed: true };
}

async function route(command, current) {
  const { op, owner } = command;
  if (op === "close") return release(owner);
  if (!["visit", "read", "open", "search"].includes(op)) return { error: "Unknown action." };
  let id = tabs.get(owner);
  let url;
  if (op === "visit") {
    const site = command.site;
    if (
      typeof site !== "string" ||
      !/^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/i.test(site) ||
      site.length > 253 ||
      !research({ op: "validate", url: "https://" + site }).ok
    )
      return { error: "Enter a public website hostname." };
    url = "https://" + site + "/";
  } else if (id === undefined) {
    if (op !== "read") return unavailable;
    const [active] = await chrome.tabs.query({
      active: true,
      lastFocusedWindow: true,
      windowType: "normal",
    });
    if (!active?.id || [...tabs.values()].includes(active.id) || current !== generation)
      return unavailable;
    const probe = await execute(active.id, { op: "probe" });
    if (!probe.url) return probe;
    url = probe.url;
  }
  if (current !== generation) return unavailable;
  if (id === undefined) {
    const tab = await chrome.tabs.create({ url, active: false });
    if (current !== generation) {
      await chrome.tabs.remove(tab.id).catch(() => {});
      return unavailable;
    }
    id = tab.id;
    tabs.set(owner, id);
  } else if (url) {
    await chrome.tabs.update(id, { url });
  }
  if (op === "visit") return { ok: true };
  // A background navigation can take longer than the tool call. Never act on
  // the previous document, or fall back to a different tab when this one closes.
  for (let n = 0; n < 31; n++) {
    const tab = await chrome.tabs.get(id);
    if (current !== generation || tabs.get(owner) !== id) return unavailable;
    if (!tab.pendingUrl && tab.status === "complete")
      return execute(id, {
        op,
        offset: command.offset,
        label: command.label,
        keyword: command.keyword,
        owned: true,
      });
    if (op !== "read") break;
    await new Promise((resolve) => setTimeout(resolve, 100));
  }
  return { error: "Page loading. Retry research_read." };
}

function sendReply(connection, requestId, result) {
  // Chrome native messaging ports take a single JSON message.
  // oxlint-disable-next-line unicorn/require-post-message-target-origin
  connection.postMessage({ requestId, result });
}

async function stop(requestId) {
  generation++;
  const prior = port;
  port = undefined;
  await chrome.storage.local.set({ shared: false });
  await chrome.action.setBadgeText({ text: "" });
  await chrome.permissions.remove(sites);
  await Promise.all([...tabs.keys()].map(release));
  if (requestId !== undefined && prior) sendReply(prior, requestId, { stopped: true });
  else prior?.disconnect();
}

async function connect() {
  const current = generation;
  if (!(await enabled()) || current !== generation || port) return;
  const host = chrome.runtime.connectNative("local.t3.research");
  port = host;
  host.onDisconnect.addListener(() => {
    void chrome.runtime.lastError;
    if (port === host) {
      port = undefined;
      generation++;
      void Promise.all([...tabs.keys()].map(release));
      chrome.action.setBadgeText({ text: "!" });
      setTimeout(connect, 3000);
    }
  });
  host.onMessage.addListener(async (command) => {
    if (port !== host || current !== generation) return;
    const { owner, requestId } = command;
    if (command.op === "stop") return stop(requestId);
    if (!(await enabled())) {
      if (port === host) await stop();
      return;
    }
    if (port !== host || current !== generation) return;
    let result;
    if (!owner || busy.has(owner)) {
      result = { error: "Tab busy. Retry after the current operation." };
    } else {
      busy.add(owner);
      try {
        result = await route(command, current);
      } catch {
        result = unavailable;
      } finally {
        busy.delete(owner);
      }
    }
    if (port === host && current === generation) sendReply(host, requestId, result);
  });
  chrome.action.setBadgeText({ text: "ON" });
}

async function startSharing() {
  if (!(await chrome.permissions.contains(sites))) return false;
  await chrome.storage.local.set({ shared: true });
  await connect();
  return !!port;
}

// The viewer can open the page. Only a user gesture in Chrome can grant access.
chrome.runtime.onMessage.addListener((message, sender, reply) => {
  if (
    message?.op !== "startSharing" ||
    sender.id !== chrome.runtime.id ||
    sender.url !== chrome.runtime.getURL("share.html")
  )
    return false;
  startSharing().then(
    (started) => reply({ started }),
    () => reply({ started: false }),
  );
  return true;
});

chrome.action.onClicked.addListener(async () => {
  if (port) return stop();
  // Chrome owns the permission dialog. No website or MCP call can grant access.
  if (!(await chrome.permissions.request(sites))) return;
  await startSharing();
});
chrome.permissions.onRemoved.addListener(async () => {
  if (port && !(await chrome.permissions.contains(sites))) await stop();
});
chrome.runtime.onStartup.addListener(connect);
chrome.runtime.onInstalled.addListener(connect);
