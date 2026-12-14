# XDownload Manager

XDownload is a Windows download manager with a desktop queue and an optional Chrome or Edge extension. It can split a supported file across two selected Windows network adapters and report how many bytes each connection delivered.

## Install on Windows

Run `XDownload-Setup-x64.exe` for a per-user installation on Windows x64. Keep **Enable downloads from Chrome and Edge** selected to register the browser connection and open the setup guide at the end. The guide walks you through loading the extension once in each browser profile you use. See the [installer guide](installer/README.md) for the steps and build instructions.

The desktop queue supports individual and bulk pause and resume, retry, live speed and ETA, sorting, and clearing completed history. **Settings** controls the default save folder and how many transfers run at once. The folder applies to both manual and browser downloads.

## Run from source

Install Python 3.12 or later and the .NET 10 SDK. Run these commands from the repository root:

```powershell
dotnet build .\prototype\XDownload.Prototype.csproj -c Release
python .\desktop\engine\app.py
```

The launcher opens the dashboard in a dedicated browser app window when Chrome or Edge is installed. The local dashboard is available at `http://127.0.0.1:49371/`. The queue is stored under `%LOCALAPPDATA%\XDownloadManager\data`. Files go to your Downloads folder by default.

## Set up browser capture from source

```powershell
.\desktop\engine\native\Build.ps1
.\browser\Register-Host.ps1
```

Open **Browser extension** in the app for the setup guide, then load `browser\extension` from this repository. GoFile handoff automatically uses the active GoFile session. Supported direct downloads appear in the desktop queue. The browser continues its own download if the desktop host declines the request. See the [browser setup guide](browser/README.md).

## YouTube quality

Choose **YouTube quality** in the browser popup or when pasting a YouTube link into the desktop app. The default is 1080p. **Best available** selects the highest compatible MP4. The setup bundles FFmpeg to join separate video and audio tracks without re-encoding. The queue shows the actual downloaded resolution.

## Use two connections

In **New download**, select up to two adapters. Eligible servers must support byte ranges and identify the same file with a strong ETag. The app can fall back to a single stream. The speed improvement depends on independent internet links and the server's capacity. The [benchmark guide](prototype/README.md#compare-two-real-connections) compares each link alone with both in use.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the folder layout and test commands, [GOAL.md](GOAL.md) for project scope, and [PROGRESS.md](PROGRESS.md) for verified milestones.
