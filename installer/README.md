# Windows x64 installer

Run `XDownload-Setup-x64.exe`. Setup installs for the current user, adds a Start menu shortcut, and includes the runtimes for downloads. The desktop shortcut is optional.

1. Keep **Enable downloads from Chrome and Edge** selected if you want automatic browser capture. Setup registers the browser connection and opens the browser setup guide when you click **Finish**.
2. In the guide, open Extensions for your browser. Turn on **Developer mode**, choose **Load unpacked**, and paste the folder path from XDownload into the folder picker. Repeat for each browser profile you use.
3. Open the XDownload toolbar popup and check that it shows **Desktop connection ready**. Supported downloads, including GoFile downloads from the active browser session, go to XDownload automatically.

Find the guide again under **Set up browser capture** in the Start menu or **Browser extension** in the app. If the installed extension is already loaded, click its reload button on the browser's Extensions page after an update.

Use **Installed apps → XDownload Manager → Uninstall** to remove the program. Completed downloads and the per-user queue under `%LOCALAPPDATA%\XDownloadManager\data` stay on disk. Setup uses the bundled Windows application icon and produces an unsigned executable.

## Build

On a Windows x64 build machine, install the .NET 10 SDK and Inno Setup 6. Windows supplies the .NET Framework compiler used for the two small launchers. Run the following command from the repository root.

```powershell
.\installer\Build.ps1
```

The build downloads the official Python 3.14.11 Windows x64 embeddable package and checks its SHA-256 against the published release checksum. It retains a verified archive in the user's build cache. The transfer engine is published for `win-x64`. [Python release files](https://www.python.org/downloads/release/python-31411/)

The setup also bundles yt-dlp, QuickJS, and FFmpeg for YouTube downloads. FFmpeg joins separate audio and video tracks without re-encoding. The build verifies the release hashes and bundles the programs' notices. [yt-dlp release](https://github.com/yt-dlp/yt-dlp/releases/tag/2026.12.12) · [QuickJS release](https://github.com/quickjs-ng/quickjs/releases/tag/v0.18.0) · [FFmpeg Windows build](https://github.com/GyanD/codexffmpeg/releases/tag/9.1) · [FFmpeg source](https://ffmpeg.org/releases/ffmpeg-9.1.tar.xz)

The optional switches `-Compiler` and `-Dotnet` select particular build tool executables. Output is written to `installer\dist\XDownload-Setup-x64.exe`.

## Isolated installation check

For verification, add `/XDOWNLOADTEST /VERYSILENT /SUPPRESSMSGBOXES /NORESTART /NOICONS` and `/DIR="<temporary folder>"` to the installer command. This mode skips browser host registration, user shortcuts and the Installed apps entry. Run `unins000.exe /VERYSILENT /SUPPRESSMSGBOXES /NORESTART` inside the test folder to uninstall. Assign separate `XDOWNLOAD_DATA_DIR`, `XDOWNLOAD_DOWNLOAD_DIR` and `XDOWNLOAD_PORT` values when launching a test instance alongside a live installation.
