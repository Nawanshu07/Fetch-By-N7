# XDownload browser extension

## Connect Chrome or Edge

1. From the project root, build the native host with `.\desktop\engine\native\Build.ps1`, then run `.\browser\Register-Host.ps1`. Pass `-HostPath` with the full path to the executable if you use a custom build location.
2. In Chrome open `chrome://extensions`. In Edge open `edge://extensions`. Turn on **Developer mode**, choose **Load unpacked**, and select the project's `browser\extension` folder.
3. Open **XDownload Manager** from the browser's extensions menu. **Desktop connection ready** confirms the browser can reach the host. The **Capture downloads** switch controls automatic handoff.

Clicking a direct HTTP or HTTPS download sends the file to the desktop queue. The extension waits for the app to acknowledge the job before canceling the browser's copy. If the host is unavailable, rejects the download, or times out, the browser continues. A small amount of data can arrive in the browser while the app accepts the job.

Blob URLs, private browsing downloads, and downloads flagged by the browser stay in the browser. The extension sends the download URL, proposed filename, and available file metadata. Downloads that depend on a signed-in session or form submission may need the browser's download flow. Turn off **Capture downloads** in the popup for that file. The extension never reads browser cookies or page content.

The setup registers a native host for the current Windows user in Chrome and Edge. Moving the project or host executable requires rerunning the registration command. To remove the integration, remove the extension in the browser's extensions page.
