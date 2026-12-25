import RFB from "./novnc/core/rfb.js";
import keysyms from "./novnc/core/input/keysymdef.js";

// Chrome's minimum window width exceeds a portrait phone. Ask for a wider
// desktop, but let noVNC use the actual viewport to scale pixels and touches.
class ChromeDisplay extends RFB {
  _requestRemoteResize() {
    this.sizingDesktop = true;
    try {
      super._requestRemoteResize();
    } finally {
      this.sizingDesktop = false;
    }
  }

  _screenSize() {
    const size = super._screenSize();
    if (!this.sizingDesktop || !size.w || !size.h) return size;
    const scale = Math.max(1, 560 / size.w, 360 / size.h);
    return { w: Math.round(size.w * scale), h: Math.round(size.h * scale) };
  }
}

const byId = (id) => document.getElementById(id);
const status = byId("status");
const password = byId("password");
const keyboard = byId("keyboard");
let remote;
let channel;
let poll;
let shared = false;
let changeSharing;
let requested = 0;
let pending = false;
let shareError = "";
const share = byId("share");
const sharing = byId("sharing");
async function refresh(key, socket, action = "status") {
  if (pending && action === "status") return;
  const method = action === "status" ? "GET" : "POST";
  try {
    const reply = await fetch(action === "request" ? "/sharing/request" : "/sharing", {
      method,
      headers: { Authorization: key },
      cache: "no-store",
    });
    if (!reply.ok) throw new Error("Sharing unavailable");
    const state = await reply.json();
    if (channel !== socket || (pending && action === "status")) return;
    if (shared !== state.shared || action !== "status") shareError = "";
    shared = state.shared === true;
    if (shared || action === "stop") requested = 0;
    else if (action === "request") requested = Date.now();
    share.textContent = shared ? "Stop sharing" : requested ? "Reopen setup" : "Share browser";
    sharing.textContent =
      shareError ||
      (shared
        ? "Sharing agent tabs · Until stopped"
        : !requested
          ? "Browser private"
          : Date.now() - requested < 20000
            ? "In Chrome, click Share with agents, then Allow."
            : "Still private. In Chrome, open Extensions → Server browser sharing for T3 Code.");
  } catch {
    if (channel !== socket) return;
    if (action === "request")
      shareError = "Open Chrome’s Extensions menu → Server browser sharing for T3 Code.";
    if (action === "stop") shareError = "Couldn’t stop sharing. Try again.";
    sharing.textContent = shareError || "Reconnect to check sharing";
  } finally {
    if (channel === socket) {
      if (action !== "status") pending = false;
      share.disabled = pending;
    }
  }
}
share.onclick = () => {
  if (!remote || share.disabled || !changeSharing) return;
  pending = true;
  share.disabled = true;
  sharing.textContent = shared ? "Stopping…" : "Opening Chrome’s sharing page…";
  changeSharing(shared ? "stop" : "request");
};

function lock(message) {
  clearInterval(poll);
  changeSharing = undefined;
  requested = 0;
  shareError = "";
  pending = false;
  shared = false;
  share.disabled = true;
  remote?.disconnect();
  remote = undefined;
  channel?.close();
  channel = undefined;
  keyboard.blur();
  keyboard.value = "";
  byId("session").hidden = true;
  byId("gate").hidden = false;
  byId("display").replaceChildren();
  byId("submit").disabled = false;
  status.textContent = message;
}

byId("unlock").onsubmit = (event) => {
  event.preventDefault();
  if (channel) return;
  byId("submit").disabled = true;
  status.textContent = "Opening your private display…";
  const socket = new WebSocket("ws://" + location.host + "/screen");
  channel = socket;
  socket.onopen = () => {
    socket.send(password.value);
    password.value = "";
  };
  socket.onclose = (event) => {
    if (channel !== socket) return;
    const message =
      event.code === 4003
        ? "Check your password. After five attempts, wait a minute."
        : event.code === 4009
          ? "Disconnect the other device first."
          : "Connection closed. Try again.";
    lock(message);
  };
  socket.onmessage = (event) => {
    if (!event.data.startsWith("ready ")) return lock("Could not start Chrome.");
    byId("session").hidden = false;
    byId("gate").hidden = true;
    try {
      remote = new ChromeDisplay(byId("display"), socket, { shared: false });
      remote.scaleViewport = true;
      remote.resizeSession = true;
      remote.addEventListener("disconnect", () => {
        if (channel === socket) lock("Disconnected. Unlock to reconnect.");
      });
      const key = event.data.slice(6);
      changeSharing = (action) => refresh(key, socket, action);
      remote.addEventListener("connect", () => {
        refresh(key, socket);
        poll = setInterval(() => refresh(key, socket), 2000);
      });
      socket.send("start");
    } catch {
      lock("Could not display Chrome. Reopen this link on your device.");
    }
  };
};

byId("disconnect").onclick = () =>
  lock(
    shared
      ? "Disconnected. Sharing stays on until you stop it."
      : "Disconnected. Your profile stays on the server.",
  );
byId("enter").onclick = () => remote?.sendKey(0xff0d, "Enter");
byId("keys").onclick = () => {
  keyboard.value = " ";
  keyboard.focus();
};
keyboard.oninput = (event) => {
  if (event.isComposing) return;
  if (event.inputType === "deleteContentBackward") remote?.sendKey(0xff08, "Backspace");
  else
    for (const char of event.data ?? keyboard.value.slice(1)) {
      remote?.sendKey(keysyms.lookup(char.codePointAt(0)));
    }
  keyboard.value = " ";
};
keyboard.onkeydown = (event) => {
  if (event.key === "Enter") {
    event.preventDefault();
    remote?.sendKey(0xff0d, "Enter");
  }
};
window.addEventListener("pagehide", () => lock("Unlock to reconnect."));
