const allow = document.getElementById("allow");
const cancel = document.getElementById("cancel");
const statusText = document.getElementById("status");
cancel.onclick = () => window.close();
allow.onclick = async () => {
  allow.disabled = true;
  cancel.disabled = true;
  statusText.textContent = "Waiting for Chrome’s permission…";
  try {
    const granted = await chrome.permissions.request({ origins: ["https://*/*", "http://*/*"] });
    if (!granted) {
      statusText.textContent = "Chrome didn’t grant access. Choose Share with agents to try again.";
      return;
    }
    const result = await chrome.runtime.sendMessage({ op: "startSharing" });
    if (!result?.started) throw new Error();
    statusText.textContent = "Check the sharing status in the viewer.";
    window.close();
  } catch {
    statusText.textContent =
      "Couldn’t connect to the sharing extension. Try again or reopen the viewer.";
  } finally {
    allow.disabled = false;
    cancel.disabled = false;
  }
};
