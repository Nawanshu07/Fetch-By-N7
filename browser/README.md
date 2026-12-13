# XDownload browser extension

## Connect Chrome or Edge

1. From the project root, build the native host with `.\desktop\engine\native\Build.ps1`, then run `.\browser\Register-Host.ps1`. Pass `-HostPath` with the full path to the executable if you use a custom build location.
2. In Chrome open `chrome://extensions`. In Edge open `edge://extensions`. Turn on **Developer mode**, choose **Load unpacked**, and select the project's `browser\extension` folder.
3. Open **XDownload Manager** from the browser's extensions menu. **Desktop connection ready** confirms the browser can reach the host. The **Capture downloads** switch controls automatic handoff.

If XDownload is already loaded, click its **Reload** button on the extensions page after updating the files. Refresh any media tabs you had open.

## Send a file to XDownload

- Click a direct HTTP or HTTPS download with automatic capture enabled. XDownload waits for the desktop queue to accept it, then cancels the browser transfer and clears its canceled entry.
- Click **Download with XDownload** next to a compatible audio or video player. The **Media download buttons** switch in the popup controls these buttons.
- Right-click a direct file link or compatible media player and choose **Download with XDownload** to send it explicitly.

If the browser retains the download, open the extension popup to see the last handoff reason. A small amount of data can arrive in the browser while the app accepts the job.

## Connect GoFile

If GoFile sends the file only to your browser session, open the XDownload popup and choose **Connect GoFile**. Accept Chrome's GoFile access prompt, then click **Download** on the GoFile page again. An existing Chrome transfer continues separately. If you choose to restart it in XDownload, confirm the new job is receiving bytes before canceling the Chrome copy.

This opt-in lets XDownload read the GoFile account cookie applicable to the requested file. The desktop uses it for that GoFile storage URL, keeps it in memory for the job, and strips it from redirects. The desktop queue stores file information without the cookie. Use **Disconnect GoFile** to revoke the extension's access for future downloads. After the desktop service restarts, start a session-protected GoFile download again from the browser.

Blob URLs, private browsing downloads, and downloads flagged by the browser stay in the browser. Other signed-in or form-based downloads may require the original browser session. Player buttons work with standalone media files. Adaptive playlists, encrypted streams, and blob-based players are outside the current capture scope. The extension checks media elements for their source URL and sends it to the desktop only when you click.

The setup registers a native host for the current Windows user in Chrome and Edge. Moving the project or host executable requires rerunning the registration command. To remove the integration, remove the extension in the browser's extensions page.
