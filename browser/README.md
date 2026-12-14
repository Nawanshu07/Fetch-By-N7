# XDownload browser extension

## Connect Chrome or Edge

If you installed XDownload on Windows, open **Set up browser capture** from the Start menu and follow the guide for your browser profile. The setup registers the native host when you select **Enable downloads from Chrome and Edge**. See the [installer guide](../installer/README.md).

If you run XDownload from source, follow these steps.

1. From the project root, build the native host with `.\desktop\engine\native\Build.ps1`, then run `.\browser\Register-Host.ps1`. Pass `-HostPath` with the full path to the executable if you use a custom build location.
2. In Chrome open `chrome://extensions`. In Edge open `edge://extensions`. Turn on **Developer mode**, choose **Load unpacked**, and select the project's `browser\extension` folder.
3. Open **XDownload Manager** from the browser's extensions menu. **Desktop connection ready** confirms the browser can reach the host. The **Capture downloads** switch controls automatic handoff.

If XDownload is already loaded, click its **Reload** button on the extensions page after updating the files. Refresh any media tabs you had open.

## Send a file to XDownload

- Click a direct HTTP or HTTPS download with automatic capture enabled. XDownload waits for the desktop queue to accept it, then cancels the browser transfer and clears its canceled entry.
- Click **Download with XDownload** next to a compatible audio or video player. The **Media download buttons** switch in the popup controls these buttons.
- Right-click a direct file link or compatible media player and choose **Download with XDownload** to send it explicitly.

If the browser retains the download, open the extension popup to see the last handoff reason. A small amount of data can arrive in the browser while the app accepts the job.

## Download from YouTube

Open a YouTube video and click the XDownload button at the top right of the player. You can also right-click the page and select **Download this YouTube video with XDownload**, or right-click a YouTube video link and select **Download with XDownload**. The current video goes into the desktop queue.

Choose **YouTube quality** in the extension popup before clicking the player or right-click command. The default is 1080p. Each resolution acts as a limit, and **Best available** has no limit. XDownload joins compatible separate audio and video tracks into one MP4 when the resolution requires it. The queue shows the resolution YouTube delivered. A paused YouTube job starts the file again when resumed.

Install the current desktop setup for high-quality YouTube support, then reload the extension and refresh open YouTube tabs. For a pasted link, choose the quality in the desktop app's **New download** dialog.

Failed YouTube jobs show whether YouTube rate-limited the request, required access, or omitted a compatible MP4. When YouTube returns HTTP 429, XDownload waits two minutes before sending another video lookup. Use **Open on YouTube** in the job details to see the video's available download options.

## GoFile downloads

Click **Download** on GoFile with automatic capture enabled. XDownload uses the browser's active GoFile session for eligible files. Browser updates or fresh installs may ask for GoFile site access when the extension is loaded. An existing Chrome transfer continues separately.

The extension reads the account cookie applicable to the requested GoFile storage URL. The desktop keeps it in memory for the job and strips it from redirects. The queue stores file information without the cookie. After the desktop service restarts, start a session-protected GoFile download again from the browser.

Blob URLs, private browsing downloads, and downloads flagged by the browser stay in the browser. Other signed-in or form-based downloads may require the original browser session. Outside YouTube, player buttons send standalone media files. The extension sends a media URL to the desktop only when you click.

The setup registers a native host for the current Windows user in Chrome and Edge. Moving the project or host executable requires rerunning the registration command. To remove the integration, remove the extension in the browser's extensions page.
