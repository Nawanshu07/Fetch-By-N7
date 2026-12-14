# Contributing to XDownload Manager

## Project layout

| Folder | Contents |
| --- | --- |
| `browser/` | Unpacked Chrome and Edge extension, native host registration, and extension tests |
| `desktop/engine/` | Local queue, browser bridge, and transfer orchestration |
| `desktop/ui/` | Desktop dashboard and assets |
| `prototype/` | C# transfer engine for Windows network adapters |
| `installer/` | Windows setup build scripts |
| `tests/` | Integration and media regression tests |

The queue and preferences live under `%LOCALAPPDATA%\XDownloadManager\data`. Verified downloads of build dependencies are cached under `%LOCALAPPDATA%\XDownloadManager\build-cache`. Build outputs and installers are ignored by Git.

## Verify changes

Use a Windows x64 development environment with Python, Node.js, and the .NET 10 SDK. Run the commands from the repository root.

```powershell
dotnet build .\prototype\XDownload.Prototype.csproj -c Release
python .\desktop\engine\test_queue.py
node --test .\browser\tests\handoff.test.mjs
python .\tests\test_youtube_quality.py
```

The quality tests use FFmpeg from the installer build cache or your PATH. The Chrome integration harness uses Playwright and a registered native host. Run it with `node .\tests\browser-handoff.cjs` after setting up the extension as described in the [browser guide](browser/README.md).

See the [installer guide](installer/README.md) for packaging. Record implementation and verification work in [PROGRESS.md](PROGRESS.md).
