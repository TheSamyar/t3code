# Manual Chrome host for Linux

This is an unofficial prototype for T3 Code. It is not affiliated with or endorsed by T3 Tools. The `t3 browser manual` command is available when running this branch from source. With a released T3 build, open the viewer through the existing preview tunnel or a private port forward. The display service lives outside the T3 runtime so a server update cannot replace it. It serves a single user's private Chrome profile. The ordinary T3 Browser remains the agent interface.

## Install on Ubuntu 24.04 (amd64)

Use a Linux host with systemd and one trusted operator. The installer creates a dedicated `t3-manual` user and a loopback service on port 17940. Review the installer and service unit before running them with sudo. Install Chrome Stable from Google's signed Linux packages. Its sandbox must be enabled. Install the viewer library as an ordinary user. Run the following in this directory.

```sh
sudo apt-get install --no-install-recommends tigervnc-standalone-server xauth openbox python3-aiohttp python3-argon2
npm install --prefix "$HOME/.cache/t3-viewer" --ignore-scripts --no-audit --no-fund @novnc/novnc@1.7.0
./pack "$HOME/.local/share/t3-research-package"
sudo ./install "$HOME/.cache/t3-viewer/node_modules/@novnc/novnc" "$HOME/.local/share/t3-research-package"
sudo python3 -I password.py
sudo systemctl enable --now t3-manual-browser.socket t3-manual-browser.service
```

Use a separate password. To change it, run the password command again and restart the service. After updating files with the installer, restart the service when nobody is connected. To disable access, stop the service and disable the socket.

```sh
sudo systemctl disable --now t3-manual-browser.socket
sudo systemctl disable --now t3-manual-browser.service
```

## Try it without a website account

1. In a private terminal on your own device, forward `ssh -N -L 17940:127.0.0.1:17940 user@host`. In your own browser open [the viewer](http://localhost:17940/) and unlock it.
2. Visit `https://example.com/` inside Chrome. Follow the sharing steps below. Wait for the viewer to report that sharing is on.
3. In two T3 threads with the MCP server configured, use `research_visit` on `example.org` and `example.net` respectively. Verify that `research_read` in each reports its own site and the viewer stays on example.com.
4. Close one agent tab with `research_close`. Verify the other still works. Choose **Stop sharing** in the viewer and check that the remaining client gets an unavailable response. No website credentials are needed for this check.

## Boundaries

Keep port 17940 on loopback. Use a trusted T3 connection and its local preview tunnel or an SSH port forward. Never publish the viewer or enter credentials through an agent-controlled preview. Never send the manual password in chat or as part of a URL. The host and its administrators must be trusted. The display is a remote Linux session with access to the server's network.

A successful unlock starts Chrome under a dedicated Linux user with its own protected home and X11 authorization. The viewer talks to TigerVNC over a private Unix socket. The extension works only after the user grants browser sharing. One viewer at a time can access the display. Disconnect locks the viewer immediately. Chrome exits after 90 seconds without a connection unless there is an active share. Its cookies and files remain in the service account's home. Site policies can still require verification or refuse sign-in.

The noVNC version is pinned because the portrait layout extends its screen sizing methods. Test narrow screens and pointer alignment before upgrading.

## Share the server browser

Choose **Share browser**, select **Share with agents** in the new Chrome tab and choose **Allow** if Chrome asks. Wait for **Sharing agent tabs** before disconnecting. The browser stays available across sites, viewer disconnects and service restarts until you choose **Stop sharing** or run `research_stop`. The viewer itself still locks after 15 idle minutes. Unlocking the viewer and sharing the browser are independent. A private file tells the gateway whether to launch Chrome on startup. Only the Chrome extension can grant agent access. It checks its saved opt-in and Chrome permissions before connecting.

Use this profile only for sites you intend to share. All projects share the same sign-ins, account state and usage limits. Each connected agent can navigate, read page text, follow supported same-site links and run searches in its own background tab. Searches may spend credits. The tool filters common login, payment, verification, private-network and browser-internal pages. Heuristics can miss sensitive information. Stop sharing before working on anything private. Site sessions can expire separately.

The extension runs only in the manual service's mount namespace. Retain the private package signing key outside Git. Bump the extension version and repackage with the same key for upgrades. Its native host checks the local T3 OS user before accepting commands. The trust boundary is this Linux account. Other processes running as that user have the same access during a grant, regardless of the T3 project. Page reads and interactions check the browser origin and private-page filters. Background access is limited to agent-created tabs.

Register `/usr/local/lib/t3-manual-browser/agent.py` with argument `mcp` as an environment-wide stdio MCP server in T3 to make the tools available across projects. Choose the name `t3-research` and enable it only on the host where the service is installed. Restart an existing agent session to refresh its tool list. Configuring the tool does not grant browser access. The following is the server definition for T3’s MCP settings.

```json
{
  "command": "/usr/local/lib/t3-manual-browser/agent.py",
  "args": ["mcp"],
  "enabled": true
}
```

Use `research_visit` with a public HTTPS hostname to start or navigate the session’s tab. Without a visit, the first `research_read` opens a fresh copy of the viewer’s eligible foreground HTTPS page. The copy reloads the URL, so unsaved state may differ. An agent cannot select another agent’s tab by ID. Use `research_open` for a supported navigation label and `research_search` for an authorized keyword search. Complete any verification yourself. `research_close` or disconnecting the MCP client closes only its own tab. `research_stop` revokes access for everyone.

The CLI supports `read`, `visit HOSTNAME`, `open LABEL`, `search KEYWORD`, `close` and `stop`. CLI invocations share a tab within a T3 thread or, outside T3, the shell session. Close it explicitly when finished.

Run `node --test research.test.mjs` and `python3 -B -m unittest test_gateway` locally. For a live concurrency check, run `python3 -B check_concurrency.py` only with a disposable t3-manual-check installation sharing example.com. It uses three MCP clients and the public example domains.
