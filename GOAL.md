# XDownload Manager

## Product goal

Build a Windows desktop download manager that can use two internet connections to download one file faster. A user can paste a link, choose where to save it, and optionally combine two connections such as home Ethernet and a phone's USB tether. The app shows how much speed and data each connection contributes. If one connection drops, the app can finish on the other when the server still serves the same file.

IDM is the reference for download behavior. Its documentation describes dynamically splitting the remaining work and reusing available connections. XDownload Manager will apply that idea across network adapters and have an original desktop interface. [IDM documentation](https://support.internetdownloadmanager.com/support/segmentation.html)

## How one file uses two connections

1. Probe the server with a small HTTP byte-range request. A valid `206 Partial Content` response reveals the range and total file size. Start with files that provide a strong ETag so both paths can verify they received the same version. [HTTP Semantics, RFC 9110](https://www.rfc-editor.org/rfc/rfc9110.html#section-14)
2. Open separate HTTP connections for each selected Windows adapter. Apply the outgoing interface to each socket before connecting and keep connection pools separate by adapter. Recheck binding when reconnecting or following a redirect. Windows exposes adapter discovery and outgoing interface selection for IPv4 and IPv6. Confirm the behavior on real hardware in the prototype. [Adapter discovery](https://learn.microsoft.com/en-us/windows/win32/api/iphlpapi/nf-iphlpapi-getadaptersaddresses), [IPv4 socket options](https://learn.microsoft.com/en-us/windows/win32/winsock/ipproto-ip-socket-options), [IPv6 socket options](https://learn.microsoft.com/en-us/windows/win32/winsock/ipproto-ipv6-socket-options)
3. Give each connection a different byte range from the same file. Workers request more work as they finish, so the faster connection naturally handles more bytes. Start with queued ranges and add dynamic splitting of the remaining ranges once benchmarks show where it helps.
4. Check each response's byte offsets, total length, and file validator before accepting its data. Write segments at the correct offsets in a temporary file and persist completed ranges for safe resumption. Publish the finished file only after the entire byte range is accounted for. Verify a checksum when a trusted one is available. [RFC 9110 on combining partial responses](https://www.rfc-editor.org/rfc/rfc9110.html#section-15.3.7.3)
5. Requeue unfinished ranges if a link drops. If the origin ignores range requests, use a single stream. If the file changes, discard the stale partial data before restarting. If a link rejects the URL or session, continue on the usable path when its file identity is still valid.

### Where the speed comes from

Two independent 100 Mbps links could approach 200 Mbps combined if the server, local storage, and remaining network path can keep up. That would be close to twice the throughput of either link alone. A 100 Mbps connection plus a 20 Mbps connection has a combined ceiling of about 120 Mbps before overhead. Ethernet and Wi-Fi through the same router can share the same internet bottleneck, and some servers cap total throughput or restrict requests from multiple IP addresses.

The first hardware test should use home Ethernet or Wi-Fi plus USB tethering over the phone's mobile data. Two Wi-Fi networks can be explored later when Windows has two usable Wi-Fi adapters. Acceleration applies to eligible downloads inside the app.

## First usable release

- Paste an HTTP or HTTPS URL, choose a destination, and add it to the download queue.
- Pause, resume, retry, or cancel downloads and open completed files or their folders. Restore the queue after restarting the app.
- Use the default connection for everyday downloads. Let the user opt into two selected adapters and explicitly allow any connection Windows reports as metered. Show which adapter is active and how much data it used.
- Support ordinary single-stream downloads, segmented downloads over one adapter, and segmented downloads over two adapters when the origin supports them. Explain when a transfer falls back to a single connection or needs to restart.
- Capture eligible direct HTTP and HTTPS downloads from Chrome and Edge through a local native messaging host. GoFile uses the current browser session automatically. Additional authenticated sites, schedules, and other platforms remain future work.
- Show an XDownload button on YouTube players and queue an available MP4 for the selected quality. Join separate compatible video and audio tracks when needed. A right-click command uses the same queue path.

## Desktop interface

Keep the download queue in view with one primary **Add download** action. Each row shows filename, status, progress, speed, and estimated time when available. Selecting a download opens a details panel with a live speed chart, a segmented progress bar, and a breakdown by adapter. Keep network selection and metered permission easy to find in the add-download flow.

Design the queue, add-download flow, and details panel together before implementing the desktop shell. Explore a compact layout with crisp typography, light and dark themes, clear keyboard focus, and subtle motion that respects reduced-motion settings. Verify common flows at 100% and 150% Windows scaling, including empty, reconnecting, paused, and failed states.

## Milestones and acceptance checks

See the [prototype instructions](prototype/README.md) for the CLI and benchmark commands.

| Milestone | Deliverable and acceptance check |
| --- | --- |
| 1. Windows feasibility prototype | From a CLI, fetch disjoint ranges of one file simultaneously over Ethernet or Wi-Fi and a USB tether on mobile data. Use a controlled HTTPS origin with byte-range support and a strong ETag. Record socket interface and local address, transferred bytes on both paths, and origin-observed source addresses when available. Verify the assembled file against the fixture's SHA-256 and record an initial timing for each adapter alone and both together. |
| 2. Download engine | Implement bounded concurrency, a shared range queue, temporary writes, retries and persisted progress. Verify disconnect and app-restart recovery, changed validators, no range support, malformed ranges, and interrupted responses. Confirm the final hash after successful recovery. |
| 3. Desktop MVP | Deliver the queue, add-download flow, and per-adapter details. Exercise the full download flow with a single connection, both connections, and one unplugged during transfer. Verify metered opt-in, fallback messages, and keyboard operation. |
| 4. Performance and packaging | Compare elapsed time and useful throughput for each adapter alone and both together. Use the same large file, origin, and total concurrency budget for the segmented runs. Repeat runs, record transfer logs and hashes, and report the gain over the faster adapter. Test the installer on a clean Windows system. |

## Open decisions

- The app uses a local Python and SQLite queue with the C# range downloader for explicitly selected adapters. The dashboard runs in a dedicated Chrome or Edge app window. The Windows x64 setup bundles both runtimes and can register the browser messaging host.
- Set default concurrency and chunk sizing from measurements. Treat near-double speed as a favorable case to demonstrate, with published numbers tied to the test setup.
