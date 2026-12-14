# XDownload Manager progress

**Current phase** — Version 0.6.0 supports selectable YouTube quality and MP4 audio/video joining. The two-internet-link speed comparison is pending.

## Milestones

- [x] Define product goals, engineering approach, UI direction, and acceptance checks.
- [x] Verify socket binding, parallel ranges, and file assembly with Windows integration checks.
- [x] Build the desktop dashboard and verify direct browser download handoff.
- [x] Build the Windows setup and verify installation, packaged queue operation, and uninstall.
- [ ] Prove one HTTPS file can be assembled from ranges fetched concurrently over two Windows network adapters.
- [ ] Build the download engine and verify recovery and single-stream fallback.
- [ ] Build and test the desktop MVP.
- [ ] Benchmark throughput and verify Windows packaging.

## Work log

Add an entry when you finish a work session or hand off in-progress work. Keep earlier entries so the next agent can see why decisions were made. If scope changes, update [GOAL.md](GOAL.md) and record the change here.

### 2026-12-09 — Codex — Initial plan

- **Changed** — Created `GOAL.md`, `PROGRESS.md`, and `AGENTS.md`. Defined Windows as the initial target and named the real two-adapter test as the first engineering milestone.
- **Verified** — Reviewed IDM's segmentation documentation, Microsoft's adapter and socket documentation, and RFC 9110's range semantics. Hardware behavior and throughput are pending.
- **Next** — Build a small HTTPS range-fetching prototype and run it with home internet plus a USB tether on mobile data. Capture per-adapter transfer evidence and compare the assembled file's SHA-256 to the test fixture.

### 2026-12-09 — Codex — Windows networking prototype

- **Changed** — Added `prototype/` with a C#/.NET 10 CLI, Windows socket binding, separate HTTP connection pools per adapter, parallel range downloads, SHA-256 verification, and benchmark instructions. Added build output exclusions in `.gitignore`. Installed a per-user SDK under `%LOCALAPPDATA%\XDownloadManager\dotnet`. Its first run generated an untrusted localhost development certificate.
- **Verified** — Release build passed without warnings or errors. The IPv4 and IPv6 loopback tests verified overlapping requests, connection reuse, redirects, and clean rejection of changed files, bad ranges, truncated responses, and mismatched hashes. A local 512 KiB fixture used both Wi-Fi and VirtualBox Host-Only adapters, with 384 KiB and 128 KiB completed respectively and a matching hash.
- **Verified on Wi-Fi** — Downloaded 11,133,606 bytes in 11 ranges over HTTPS and matched the SHA-256 from a separate full download. Selecting the host-only adapter for that public origin failed cleanly and left no output or partial file.
- **Next** — Connect a second independent internet uplink over USB tethering or another adapter. Run the [three-way comparison](prototype/README.md#compare-two-real-connections) and record bytes per adapter, hashes, and elapsed times. Wi-Fi was the only adapter with an internet gateway during this session.

### 2026-12-12 — Browser extension agent — Chrome and Edge capture

- **Changed** — Added the Manifest V3 extension, capture switch, desktop status, and matching app icons in `browser/extension`, plus per-user host registration and setup instructions in `browser/`.
- **Verified** — Six handoff tests passed. Verified the Windows native host registration for Chrome and Edge and checked its framed ping response. The host executable required a stream-flush fix for an open browser connection, which the engine agent applied.
- **Handoff** — Load the unpacked `browser/extension` folder in each regular browser profile where capture is desired. The integration agent is exercising real browser clicks with the registered host.

### 2026-12-13 — Codex, engine agent, and integration agent — Desktop and browser development build

- **Changed** — Finished the light and dark dashboard, queue, transfer monitor, adapter selection, and extension setup in `desktop/ui/`. The engine agent built the SQLite queue and native bridge in `desktop/engine/`, reusing the Windows range worker in `prototype/`. Added quickstart instructions and updated the project scope for browser capture.
- **Verified** — Built the C# worker and native host. Passed three desktop queue tests, IPv4 and IPv6 range tests, and six extension tests. Chromium dashboard checks exercised a real file download, the details view, theme switching, and navigation at 550 px. The integration agent verified clicked downloads with an isolated Chromium profile in `tests/browser-handoff.cjs`. Codex reran the harness and confirmed ordinary and instant downloads arrived once with matching bytes, and the browser handled both capture-disabled and host-unavailable cases.
- **Setup** — Registered the native host for this Windows user in Chrome and Edge. The unpacked extension can be enabled in each regular browser profile through its extensions page.
- **Next** — Compare two independent physical links and verify packaging. Browser downloads that require session cookies or browser-generated URLs still use the browser.

### 2026-12-13 — Codex — Browser capture diagnostics and media buttons

- **Changed** — Added a per-player XDownload button and a browser context-menu action for direct media and file links. The host checks that a media request resolves to a standalone file. Automatic capture clears its canceled Chrome entry after desktop acceptance. The popup reports why rejected handoffs stayed in Chrome.
- **Verified** — In isolated Chromium, ordinary and instant attachments completed exactly once in the desktop queue and left no browser copy. The media buttons downloaded matching WAV and WebM files. Playlist handling, disabled capture, and host-unavailable fallback also passed. All six extension tests and three desktop queue tests passed.
- **Regular Chrome profile** — The prior build recorded a fallback but kept no reason. Its specific download URL and failure remain unverified. Browser automation could not reload the installed extension in the regular profile. Reload the unpacked extension to use 0.2.0.

### 2026-12-13 — Codex — GoFile browser sessions

- **Changed** — Added the GoFile-only connection in extension 0.3.0. With permission, the extension supplies the existing GoFile cookie to the local desktop for GoFile storage downloads. The desktop keeps it in memory and strips it on redirects.
- **Verified** — Chrome's fallback reason reported that the file required the browser session. The GoFile storage URL returned HTTP 200 with HTML to a request without credentials. GoFile's public account script confirmed it sets the `accountToken` cookie. Seven extension tests, four desktop tests, and the isolated Chromium handoff suite passed. Scoped-cookie tests verified no redirect forwarding or queue persistence.
- **Remaining** — The live archive requires the user's GoFile permission in regular Chrome. The existing Chrome transfer was left in place.

### 2026-12-14 — Codex, packaging agent, and integration agent — Windows setup and queue redesign

- **Changed** — Refreshed the logo and desktop UI. Added row and bulk controls, sorting, speed and ETA, a failed filter, and configurable default folder and transfer count. Queue updates now release SQLite cursors before the next write. Clearing completed history is a single database operation.
- **Browser** — Extension 0.4.0 uses the active GoFile session automatically for eligible GoFile file downloads. Removed the dedicated connection switch. The standard extension installation or reload enables the GoFile site permission. The desktop still scopes the cookie to GoFile storage and keeps it out of persistent settings and history.
- **Setup** — Added an Inno Setup build in `installer/` with bundled Python, a self-contained Windows transfer engine, native browser messaging, and shortcuts. The unsigned executable is `installer/dist/XDownload-Setup-x64.exe`.
- **Verified** — Seven extension tests, four desktop unit tests, live Chromium capture and media tests, and the real-transfer queue suite passed. Chromium confirmed immediate access to a synthetic GoFile session after loading the extension. In an isolated install on the development machine, the bundled transfer worker and native host ran, queue tests passed against the installed build, and uninstall succeeded. The live GoFile archive was left undisturbed and the new setup has not been tested on a separate clean Windows machine.

### 2026-12-14 — Codex — Chrome filename handoff

- **Changed** — Reply to Chrome's filename request while the download ID is still active, then cancel and erase Chrome's copy after desktop acceptance. Skip the filename reply if Chrome has already removed the item. Bumped the extension and installer to 0.4.1.
- **Verified** — Eight extension unit tests passed, including the filename/cancel/erase order and the missing-ID case. The isolated Chrome for Testing 158 run captured regular and instant files once, showed an empty extension error log, and passed media and fallback checks. A fresh isolated setup contained the exact patched extension files and uninstalled successfully.
- **Remaining** — Reload 0.4.1 in the regular browser profile. Chrome's existing error entry records the prior run.

### 2026-12-14 — Codex — YouTube player and right-click downloads

- **Changed** — Added an XDownload button for YouTube Watch and Shorts players and a dedicated YouTube page context command. Both send the current video to the desktop queue. The engine resolves eligible public videos to a combined MP4 and downloads the media through the existing transfer worker. Updated the setup to bundle yt-dlp and QuickJS with verified release hashes.
- **Verified** — In an isolated Chrome session, clicking the button on the live Blender Foundation YouTube watch page saved a complete MP4 in the desktop queue. Repeated the transfer using the bundled QuickJS path from a player fixture and checked in-page navigation. The mocked context-menu test verified a YouTube-specific job with the expected video and title. Ten extension and four desktop unit tests passed.
- **Setup** — Rebuilt 0.5.0. A clean-install execution check was blocked by the command policy. Verified the staged embeddable Python can run the same yt-dlp artifact and that the pinned QuickJS binary launches.
- **Remaining** — Reload the updated extension in the regular Chrome profile. Combined MP4 availability varies by video, and resuming a YouTube job starts that file transfer again.

### 2026-12-14 — Codex — Diagnose YouTube download failures

- **Changed** — Serializes YouTube lookups and backs off for two minutes after an HTTP 429. Separates rate limits, access restrictions, unavailable formats, and connection errors. Failed video jobs provide an **Open on YouTube** action.
- **Verified** — A previously working public video returned HTTP 429 and an access challenge. The new desktop queue reported the 429 explicitly without saving a file. Five desktop tests and ten browser unit tests passed, including a check that a second queued video does not launch an extractor while YouTube is rate-limiting requests. A Chromium handoff check covered GoFile access and direct-media capture.
- **Remaining** — YouTube still controls access to an eligible stream. An active YouTube restriction can prevent the file from downloading in XDownload.

### 2026-12-14 — Codex — YouTube quality and repository layout

- **Changed** — Defaulted YouTube downloads to 1080p and added quality controls in the extension popup and desktop Add Download form. Persisted each job's choice and displayed the actual delivered height. Added FFmpeg to the installer for joining video and audio tracks without re-encoding.
- **Repository** — Centralized generated-file exclusions in the root `.gitignore` and documented the source layout, build requirements, and tests in `CONTRIBUTING.md`.
- **Verified** — A live YouTube lookup returned separate 1080p video and audio tracks. A controlled media test joined synthetic 1920×1080 video and AAC into a single MP4 and verified both streams with FFmpeg. Desktop queue, extension handoff, automatic GoFile access, and generated-file ignore checks passed.
- **Remaining** — Actual quality depends on the source formats. A full live 1080p download was not part of verification.

### 2026-12-14 — Codex — Guided Windows setup and Markdown ignore rule

- **Changed** — Added `*.md` to `.gitignore` for new local Markdown files and retained the tracked project docs. Updated `installer/XDownload.iss` and `installer/Launcher.cs` so setup 0.6.1 opens the browser guide when capture is selected. Added the guide, browser launch actions, and installed extension path in `desktop/engine/app.py` and `desktop/ui/`. Updated `README.md`, `browser/README.md`, and `installer/README.md` with the installed and source setup instructions.
- **Verified** — Built setup 0.6.1, installed it in an isolated directory, launched the packaged service, checked the extension path, and uninstalled it. Chromium verified the guide, folder-path copy, manual fallback, and browser launch request. The browser handoff harness verified automatic GoFile session access, capture without duplicates, media buttons, and browser fallback. All 17 queue, extension, and quality unit tests passed. Git ignored new Markdown at the root and in a nested directory.
- **Remaining** — The isolated installer test skipped per-user browser registration and shortcuts. Chrome and Edge users load the extension once per profile. The Windows installer is unsigned.

## Entry template

```markdown
### YYYY-MM-DD — Agent name — Short task title

- **Changed** — Summary and paths touched.
- **Verified** — Checks run and observed results. Mention anything still unverified.
- **Next** — Remaining work, blockers, or handoff details.
```
