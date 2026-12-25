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
let stopSharing;
let requested = false;
const share = byId("share");
const sharing = byId("sharing");
async function refresh(key, socket, method = "GET") {
  try {
    const reply = await fetch("/sharing", {
      method,
      headers: { Authorization: key },
      cache: "no-store",
    });
    if (!reply.ok) throw new Error("Sharing unavailable");
    const state = await reply.json();
    if (channel !== socket) return;
    shared = state.shared === true;
    if (shared) requested = false;
    share.textContent = shared ? "Stop sharing" : "Share browser";
    share.disabled = false;
    sharing.textContent = shared
      ? "Sharing agent tabs · Until stopped"
      : requested
        ? "Check Chrome’s permission prompt"
        : "Browser private";
  } catch {
    if (channel === socket) sharing.textContent = "Reconnect to check sharing";
  }
}
share.onclick = () => {
  if (!remote || share.disabled) return;
  if (
    !shared &&
    !confirm(
      "Share this server browser until you stop it? All projects and processes on the T3 Linux account can use separate tabs with the same sign-ins, copy the current web page, follow links and run searches. This continues after disconnect and restart. Keep private pages out of this browser.",
    )
  )
    return;
  share.disabled = true;
  sharing.textContent = shared ? "Stopping…" : "Checking access…";
  if (shared) return stopSharing();
  requested = true;
  remote.sendKey(0xffe9, "AltLeft", true);
  remote.sendKey(0xffe1, "ShiftLeft", true);
  remote.sendKey(0x0059, "KeyY");
  remote.sendKey(0xffe1, "ShiftLeft", false);
  remote.sendKey(0xffe9, "AltLeft", false);
};

function lock(message) {
  clearInterval(poll);
  stopSharing = undefined;
  requested = false;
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
      stopSharing = () => refresh(key, socket, "POST");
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
