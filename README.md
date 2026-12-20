# Kiwi

Kiwi is a small desktop web browser for Windows, built by Orb Corporation as an independent project (not a fork of Chrome/Firefox/Edge/Brave codebases). It uses Rust + `wry`/`tao` and the system Microsoft Edge WebView2 runtime for the actual web engine.

Project contact/context from this build session: Yuna (owner of Orb Corporation). Agent name for this project: **Cedar**.

## What it includes

- Real page rendering through the installed WebView2 runtime (Edge/Chromium engine component already on Windows).
- Tabs: new/close/switch/reopen, next/previous/last, drag reorder, duplicate, mute/unmute, close others/right.
- Omnibox: URL-or-search input, suggestions (bookmarks/history/open tabs/local suggestions), copy/link actions, secure/insecure context indicator.
- Navigation: back/forward/reload/stop/home, loading indicator, HTTP/HTTPS, `file:` open, view-source, error page with retry.
- Search: Google default; selectable DuckDuckGo/Bing/Brave/Startpage/Ecosia.
- Bookmarks: star current page, bookmarks bar, bookmark manager (add/rename/remove/open).
- History: searchable list, open/delete/clear; can be disabled.
- Downloads: save to chosen folder, progress, pause/resume/cancel/open/show/remove, dangerous-file warning (executables/scripts etc.).
- Private tabs: separate WebView2 profile/session, no history recording, private cookie/session data not shown in normal cookie list and cleaned on exit.
- Permissions: site permission prompt (camera/mic/location/notifications etc.), remember decision, view/reset in Settings.
- Site controls: cookies panel, clear browsing data, per-site zoom.
- Find in page, print, zoom controls, fullscreen, context menus, keyboard shortcuts.
- Settings: theme (system/light/dark), accent, density, home page, search provider, download folder, tracking prevention level, HTTPS-first mode, history saving, clear cookies on exit, sleeping tabs timeout.

## Privacy / security model (honest)

- **No Kiwi telemetry/ads/analytics** are built into the app.
- **Storage is local** in the Kiwi data directory (`%LOCALAPPDATA%\Kiwi` by default). Settings/bookmarks/history/download records are stored as JSON and sealed with Windows DPAPI (`CryptProtectData`/`CryptUnprotectData`, current-user scope). This protects data at rest from other Windows users, but not from malware running as the same user.
- **Private tabs** use a separate WebView2 user-data folder under `private-sessions/` and are not written to Kiwi history. On normal app exit, Kiwi closes webviews and removes that private session folder (with a short retry for file locks).
- **Web engine** is Microsoft Edge WebView2 (system component). Kiwi configures available WebView2 privacy/settings options (tracking prevention level, no autofill/password autosave, permission prompts). WebView2/OS/network providers may still have their own behavior outside Kiwi's code.
- **Tracking protection**: Kiwi applies WebView2's built-in tracking prevention level and also blocks a small curated list of common tracker/ad domains when tracking protection is set to Basic/Balanced/Strict. This is best-effort blocking, not a full ad blocker.
- **Family filter (basic)**: optional local block list for common adult domains. It is not a complete parental-control system and can be turned off in Settings.
- **HTTPS-first** is implemented by Kiwi for typed addresses (try HTTPS, then fall back to HTTP when appropriate).
- **Security UI**: Kiwi shows context state (secure/not secure/local/file/source/private). It does not claim to replace the full browser security stack.
- **Dangerous downloads**: Kiwi flags risky extensions and asks before opening them.
- **Extensions (basic)**: unpacked extensions can be installed/enabled/disabled/removed when the installed WebView2 runtime supports it. No extension store, no extension permissions UI, no automatic updates.
- **Passwords (optional)**: password save/autofill can be enabled in Settings; it is handled by WebView2/system, not by a Kiwi password manager or sync.
- **Not included / limits**: no sync account, no Kiwi password manager, no enterprise policies, no full ad blocker, no certificate viewer UI, no guaranteed protection against malicious sites, and no DRM/media codec guarantees beyond WebView2/system codecs. Private mode is local session isolation, not anonymity (network/ISP/DNS/sites can still observe traffic).

## Build (Windows)

Prerequisites:
- Windows 10/11
- Microsoft Edge WebView2 Runtime installed (normally already present)
- Rust stable toolchain (`x86_64-pc-windows-msvc`)

Build:

```powershell
# from repo root
cmd /c scripts\cargo.cmd build
```

Release:

```powershell
cmd /c scripts\cargo.cmd build --release
```

Run:

```powershell
.\target\debug\kiwi.exe
# or
.\target\release\kiwi.exe
```

Useful environment variables:
- `KIWI_DATA_DIR` - override profile/data directory (useful for tests/dev profiles).
- `KIWI_REMOTE_DEBUG_PORT=9222` - enable CDP for automated UI tests.
- `KIWI_HIDE_CONSOLE=1` - hide console window.

## Project layout

- `src/main.rs` - entry point / startup.
- `src/app.rs` - app state, window/chrome coordination, commands, tab logic.
- `src/engine.rs` - WebView2/wry integration, navigation/download/permission wiring.
- `src/store.rs` - local state, DPAPI-sealed persistence.
- `src/search.rs` - URL/search resolution, providers.
- `ui/` - chrome UI (HTML/CSS/JS) loaded into the trusted top WebView.
- `tests/e2e/` - Node + CDP end-to-end tests and local fixture server.

## Tests

The E2E tests use Node.js and CDP (`KIWI_REMOTE_DEBUG_PORT`).

```powershell
# Navigation/core smoke
powershell -NoProfile -ExecutionPolicy Bypass -File tests\e2e\restart.ps1 -Fresh -DataName kiwi-test1
& 'C:\Program Files\nodejs\node.exe' tests\e2e\t1-nav.mjs

# Features (settings/bookmarks/history/downloads/cookies/permissions/private)
powershell -NoProfile -ExecutionPolicy Bypass -File tests\e2e\restart.ps1 -Fresh -DataName kiwi-test2
& 'C:\Program Files\nodejs\node.exe' tests\e2e\t2-features.mjs

# Persistence/restart (uses debug exe by default; launches app itself)
& 'C:\Program Files\nodejs\node.exe' tests\e2e\t3-persist.mjs
```

## Keyboard shortcuts

- `Ctrl+T` new tab
- `Ctrl+Shift+N` new private tab
- `Ctrl+W` close tab
- `Ctrl+Shift+T` reopen closed tab
- `Ctrl+Tab` / `Ctrl+Shift+Tab` next/previous tab
- `Ctrl+1..8` / `Ctrl+9` switch tabs
- `Ctrl+L` / `Alt+D` focus address bar
- `Ctrl+R` / `F5` reload, `Ctrl+Shift+R` hard reload, `Esc` stop
- `Ctrl+F` / `F3` find in page
- `Ctrl+D` bookmark page
- `Ctrl+B` bookmarks bar
- `Ctrl+Shift+O` bookmarks manager
- `Ctrl+H` history
- `Ctrl+J` downloads
- `Ctrl+,` settings
- `Ctrl+P` print
- `Ctrl++` / `Ctrl+-` / `Ctrl+0` zoom
- `F11` fullscreen
- `F12` developer tools

## Measured numbers (this machine)

Measurements are from local test runs on this Windows machine (WebView2 159.0.4402.55) and will vary by hardware/runtime state.

- Debug fresh start (kiwi-test1, from `kiwi.log`): first tab created 1648 ms; new tab page ready 1845 ms; chrome UI ready 1786 ms.
- Debug warm start (same profile): new tab page ready ~1481-1528 ms.
- Debug resident memory after warm start (one tab): `kiwi.exe` ~20.7 MB working set; 7 WebView2 processes total ~320 MB working set (WebView2 is multiprocess).
- Release fresh start (measured): first tab created 1597 ms; new tab page ready 1734 ms; chrome UI ready 1733 ms.
- Release resident memory after fresh start (one tab): `kiwi.exe` ~19.4 MB working set; 7 WebView2 processes total ~337.7 MB working set; total ~357.1 MB.

These are local measurements, not marketing best-cases.

## Status

Core browser flows and the E2E suite above pass on this machine. WebView2 remains a system dependency; behavior can differ with WebView2 version/Windows configuration.
