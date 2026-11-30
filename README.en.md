# AI Usage Tray

[한국어](README.md)

Track usage limits and active tasks for Claude Code, Codex, and Antigravity from a desktop widget and system tray.

![Korean full widget and English compact widget showing the pixel rabbit and next recharge](docs/widget-preview.png)

The screenshots use sample data. [Browser dashboard preview](docs/dashboard-preview.png)

![Pixel robot rabbit animations for idle, working, input needed, completion, and recharge](docs/rabbit_state.gif)

## Release history

| Version | Highlights |
| --- | --- |
| [v1.0.4](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.4) | Tray version and app update checks, completion recovery after a backend restart, improved Antigravity activity selection, and nonstandard Codex quota windows. |
| [v1.0.3](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.3) | Improved Antigravity and Claude Code activity, a 5-minute default refresh, safer background checks, widget reconnection, and Windows setup and removal. |
| [v1.0.2](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.2) | Five pixel rabbit animations, next recharge countdown, and 1-, 3-, 5-, or 10-minute refresh. Fixes recurring Windows Terminal pop-ups and missed Codex activity. |
| [v1.0.1](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.1) | Larger widget, five-hour and weekly meters with reset times, reset notices, and improved desktop app switching. |
| [v1.0.0](https://github.com/hoyo870/agent-usage-tray/releases/tag/v1.0.0) | Initial Windows release with usage for three agents, a desktop widget, completion alerts, and launch at sign-in. |

## Install on Windows

1. Download `AI-Usage-Tray-Setup-x64.exe` from the [latest release](https://github.com/hoyo870/agent-usage-tray/releases/latest).
2. Quit any running copy from the tray menu, then run the installer. **Launch at login** is enabled on a fresh install. Upgrades keep the existing selection.
3. Open the tray menu using the rabbit and bar-chart icon in the Windows notification area. If the icon is hidden, expand the system tray overflow.

The Windows x64 installer includes Electron and Python. To look up usage for an agent, install its CLI and sign in using that CLI. You can use AI Usage Tray with any subset of the three agents.

## Use the widget and tray

- Drag the top of the widget to move it. The chevron switches between full and compact views. Both views show five-hour and weekly usage and task status. Hover over either usage meter to see when its limit resets. Full view also shows task titles.
- The pixel rabbit has idle, typing, input needed, unread completion, and recharge animations. Click the rabbit to open the agent it is showing. **Next recharge** shows the earliest upcoming reset for a limit you have used.
- Click an agent card to bring its desktop app forward or launch it. The Codex card also recognizes the unified ChatGPT desktop app. On Windows, if the Antigravity desktop app is unavailable, the card opens Gemini when installed. When Antigravity or Gemini is already running, the widget attempts to activate the existing window. The Antigravity completion highlight stays visible when Gemini opens.
- The tray shows five-hour and seven-day usage. Set **Usage refresh interval** to 1, 3, 5, or 10 minutes. The default is 5 minutes, and your selection is saved between launches. Select **Refresh now** to check manually.
- Right-click the tray icon to see the current app version. Starting with v1.0.4, installed Windows x64 builds check GitHub for stable releases shortly after launch and every hour. Choose **Check for app updates** to check immediately. In-app installation requires approval and verifies the publisher signature, version, and SHA‑256. If setup or startup fails, the updater restores the previous version. For unsigned releases, the tray links to the GitHub release page for manual installation.
- Select **Language** from the tray menu to switch between English and Korean. Use **Open dashboard** to see available model, reasoning effort, and reset times.
- **Completion alerts** use local session events. The available task states and completion events depend on the agent.
- The widget shows a **usage limit reset** notice when an automatic or manual refresh confirms a five-hour or weekly reset. Reopen the widget to see notices detected while it was hidden.

A number prefixed with `~` is a saved reading. A dash means usage is unavailable. Task titles and state come from local agent records. The browser dashboard is served on the local computer.

Antigravity activity uses local records from both the desktop app and CLI. Claude Code uses local session records and can also read active session signals on Windows.

The tray skips Antigravity usage checks when the CLI's slash commands are disabled. The browser dashboard displays reset and last checked times in the computer's local time zone.

## Build

Use Python 3.12 or newer for development builds. On Windows, pass [rcedit](https://github.com/electron/rcedit/releases) and [NSIS](https://nsis.sourceforge.io/Download) to build the x64 installer.

```powershell
python -B tray/build.py windows-x64 --resource-editor "C:\path\rcedit-x64.exe" --installer "C:\path\makensis.exe"
```

For in-app installation of signed releases, pass the Windows code-signing certificate's SHA‑256 fingerprint via `--update-signer-sha256` and Authenticode-sign the resulting installer with that certificate.

### macOS

**Verification status** Package structure and integrity were checked for earlier Apple Silicon and Intel ZIPs. Installing and running v1.0.4 on a Mac remain unverified.

On macOS, run the command for your architecture. `--mac-pkg` uses macOS `pkgbuild`. The `.app` ZIP can also be created in WSL by passing a Linux `rcodesign` executable via `--signer`. The build uses ad-hoc signing. Developer ID signing and Apple notarization are separate.

```sh
python3 -B tray/build.py mac-arm64 --mac-pkg
python3 -B tray/build.py mac-x64 --mac-pkg
```

The build checks Electron and Python downloads against pinned SHA-256 digests. Output goes to `tray/dist/`. Run `python -B server.py --open` to open just the local dashboard from source.

## License

Project code is released under the [MIT license](LICENSE). See the [third-party notices](THIRD_PARTY_NOTICES.md) for bundled components and the quota reader. AI Usage Tray is an independent project.
