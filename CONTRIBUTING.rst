Contributing to Fetch by N7
=======================

Build on Windows x64
--------------------

Install Python 3.12 or later, the .NET 10 SDK and Node.js 22 or later. Run these commands in PowerShell from the repository root.

.. code-block:: powershell

   dotnet build .\prototype\XDownload.Prototype.csproj -c Release
   python .\desktop\engine\app.py

The desktop service listens on the loopback interface. To keep development separate from an installed copy, set the following variables before launching the service.

.. code-block:: powershell

   $env:XDOWNLOAD_PORT = '49372'
   $env:XDOWNLOAD_DATA_DIR = Join-Path $env:TEMP 'fetchn7-dev-data'
   $env:XDOWNLOAD_DOWNLOAD_DIR = Join-Path $env:TEMP 'fetchn7-dev-downloads'

The legacy environment variables, queue path, project filename and native messaging host ID are retained for upgrades.

Run the tests
-------------

.. code-block:: powershell

   node --test browser/tests/handoff.test.mjs
   python -m unittest discover -s desktop/engine

The desktop and browser integration suites use Playwright with Chromium. The browser suite also needs the registered Fetch by N7 native host. Run browser tests on a development machine with the matching installer.

.. code-block:: powershell

   npm install --no-save --package-lock=false playwright
   npx playwright install chromium
   node tests/desktop-queue.cjs
   node tests/browser-handoff.cjs

Project layout
--------------

- **desktop/engine** contains the Python queue, loopback API and browser bridge.
- **desktop/ui** contains the dashboard, transfer window and Fetch logo assets.
- **browser/extension** contains the Chrome and Edge extension.
- **prototype** contains the .NET range downloader and adapter selection.
- **installer** contains the Windows launcher, icon generator and Inno Setup wizard.

For a packaged build, install Inno Setup 6 and run ``.\installer\Build.ps1``. The build downloads the bundled Python runtime and writes ``FetchN7-Setup-x64.exe`` to the repository root and ``installer/dist``. After changing the master logo image, regenerate the icon files with ``node installer/Generate-Icons.cjs``.

Before submitting a change
--------------------------

Describe the problem, your fix and the checks you ran. Include before and after screenshots for UI changes. Use sample filenames and redact private links, cookies and account details. Keep generated installers, local queues and build output out of Git.
