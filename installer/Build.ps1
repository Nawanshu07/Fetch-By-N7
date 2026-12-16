param([string]$Compiler, [string]$Dotnet)
$ErrorActionPreference = 'Stop'
$repo = (Resolve-Path (Join-Path $PSScriptRoot '..')).Path
if (!$Compiler) {
    $Compiler = @(
        (Join-Path $env:LOCALAPPDATA 'Programs\Inno Setup 6\ISCC.exe'),
        (Join-Path ${env:ProgramFiles(x86)} 'Inno Setup 6\ISCC.exe'),
        (Get-Command ISCC.exe -ErrorAction SilentlyContinue).Source
    ) | Where-Object { $_ -and (Test-Path -LiteralPath $_) } | Select-Object -First 1
}
if (!$Compiler) { throw 'Install Inno Setup 6 or pass -Compiler with the path to ISCC.exe.' }
if (!$Dotnet) {
    $Dotnet = Join-Path $env:LOCALAPPDATA 'XDownloadManager\dotnet\dotnet.exe'
    if (!(Test-Path -LiteralPath $Dotnet)) { $Dotnet = (Get-Command dotnet).Source }
}
$csc = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
$stage = Join-Path $env:TEMP ('XDownload-setup-' + [guid]::NewGuid().ToString('N'))
$cache = Join-Path $env:LOCALAPPDATA 'XDownloadManager\build-cache'
$pythonZip = Join-Path $cache 'python-3.14.11-embed-amd64.zip'
$pythonHash = '52B9775FE08EB7344068FB2EA161482CD78FDCCBBE921603271CD60AAAEC5964'
$youtubeCache = Join-Path $cache 'youtube-2026.12.12'
$ffmpegCache = Join-Path $cache 'ffmpeg-9.1'
$outputDir = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force -Path $stage,$cache,$outputDir,$youtubeCache,$ffmpegCache | Out-Null

function Get-ReleaseFile($Url, $Path, $Sha256) {
    if (!(Test-Path -LiteralPath $Path) -or ($Sha256 -and (Get-FileHash -LiteralPath $Path).Hash -ne $Sha256)) {
        & curl.exe -fLsS --retry 2 --max-time 120 $Url -o $Path
        if ($LASTEXITCODE -ne 0) { throw "Could not download $Url" }
    }
    if ($Sha256 -and (Get-FileHash -LiteralPath $Path).Hash -ne $Sha256) { throw "Checksum mismatch for $Path" }
}

try {
    if (!(Test-Path -LiteralPath $pythonZip) -or (Get-FileHash $pythonZip).Hash -ne $pythonHash) {
        Invoke-WebRequest -UseBasicParsing 'https://www.python.org/ftp/python/3.14.11/python-3.14.11-embed-amd64.zip' -OutFile $pythonZip
    }
    if ((Get-FileHash $pythonZip).Hash -ne $pythonHash) { throw 'Python archive checksum mismatch.' }
    $pythonDir = Join-Path $stage 'runtime\python'
    Expand-Archive -LiteralPath $pythonZip -DestinationPath $pythonDir
    $utf8 = [Text.UTF8Encoding]::new($false)
    [IO.File]::WriteAllLines((Join-Path $pythonDir 'python314._pth'), @('python314.zip', '.', '..\..\desktop\engine'), $utf8)

    $engineDir = Join-Path $stage 'desktop\engine'
    $hostDir = Join-Path $engineDir 'native\bin\Release'
    $browserDir = Join-Path $stage 'browser'
    $transfer = Join-Path $stage 'runtime\transfer'
    $youtubeDir = Join-Path $stage 'runtime\youtube'
    New-Item -ItemType Directory -Path $hostDir,$browserDir,$transfer,$youtubeDir -Force | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $repo 'desktop\engine') -File -Filter '*.py' |
        Where-Object { $_.Name -notlike 'test_*.py' } | Copy-Item -Destination $engineDir
    Copy-Item -LiteralPath (Join-Path $repo 'desktop\ui') -Recurse -Destination (Join-Path $stage 'desktop')
    Copy-Item -LiteralPath (Join-Path $repo 'browser\extension') -Recurse -Destination $browserDir
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'com.xdownload.manager.json') -Destination $stage
    [IO.File]::WriteAllText((Join-Path $hostDir 'python-path.txt'), '..\..\..\..\..\runtime\python\python.exe', $utf8)

    Get-ReleaseFile 'https://github.com/yt-dlp/yt-dlp/releases/download/2026.12.12/yt-dlp' (Join-Path $youtubeCache 'yt-dlp.pyz') '64DC23FCD1838B1C085D20B4E60C63ADD7D8847F93348F58F28DC91DDF9A07CF'
    Get-ReleaseFile 'https://github.com/quickjs-ng/quickjs/releases/download/v0.18.0/qjs-windows-x86_64.exe' (Join-Path $youtubeCache 'qjs.exe') 'FF03398D74EA6E6BD3A8E58058F7003225ABCAC229D7D57775B7AAAE812A49C7'
    Get-ReleaseFile 'https://raw.githubusercontent.com/quickjs-ng/quickjs/v0.18.0/LICENSE' (Join-Path $youtubeCache 'QuickJS-LICENSE.txt')
    Get-ReleaseFile 'https://raw.githubusercontent.com/yt-dlp/yt-dlp/2026.12.12/LICENSE' (Join-Path $youtubeCache 'yt-dlp-LICENSE.txt')
    Get-ReleaseFile 'https://raw.githubusercontent.com/yt-dlp/yt-dlp/2026.12.12/THIRD_PARTY_LICENSES.txt' (Join-Path $youtubeCache 'yt-dlp-THIRD-PARTY.txt')
    foreach ($file in 'yt-dlp.pyz','qjs.exe','QuickJS-LICENSE.txt','yt-dlp-LICENSE.txt','yt-dlp-THIRD-PARTY.txt') {
        Copy-Item -LiteralPath (Join-Path $youtubeCache $file) -Destination $youtubeDir
    }
    $ffmpegZip = Join-Path $cache 'ffmpeg-9.1-essentials_build.zip'
    Get-ReleaseFile 'https://github.com/GyanD/codexffmpeg/releases/download/9.1/ffmpeg-9.1-essentials_build.zip' $ffmpegZip 'B9BBBB3ACECE000CBEEC994F856649354E52C773807841E78908374B24D658FD'
    $ffmpegStage = Join-Path $ffmpegCache 'release'
    New-Item -ItemType Directory -Force -Path $ffmpegStage | Out-Null
    & tar.exe -xf $ffmpegZip -C $ffmpegStage 'ffmpeg-9.1-essentials_build/bin/ffmpeg.exe' 'ffmpeg-9.1-essentials_build/LICENSE' 'ffmpeg-9.1-essentials_build/README.txt'
    if ($LASTEXITCODE -ne 0) { throw 'FFmpeg archive extraction failed.' }
    $ffmpegFiles = Join-Path $ffmpegStage 'ffmpeg-9.1-essentials_build'
    Copy-Item -LiteralPath (Join-Path $ffmpegFiles 'bin\ffmpeg.exe') -Destination $ffmpegCache -Force
    Copy-Item -LiteralPath (Join-Path $ffmpegCache 'ffmpeg.exe') -Destination $youtubeDir
    Copy-Item -LiteralPath (Join-Path $ffmpegFiles 'LICENSE') -Destination (Join-Path $youtubeDir 'FFmpeg-LICENSE.txt')
    Copy-Item -LiteralPath (Join-Path $ffmpegFiles 'README.txt') -Destination (Join-Path $youtubeDir 'FFmpeg-README.txt')

    $icon = Join-Path $repo 'desktop\ui\assets\app-icon.ico'
    & $csc /nologo /target:winexe /platform:x64 "/win32icon:$icon" /reference:System.Windows.Forms.dll "/out:$stage\FetchX Download Manager.exe" (Join-Path $PSScriptRoot 'Launcher.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Desktop launcher compilation failed.' }
    & $csc /nologo /target:exe /platform:x64 "/win32icon:$icon" "/out:$hostDir\XDownload.NativeHost.exe" (Join-Path $repo 'desktop\engine\native\NativeHost.cs')
    if ($LASTEXITCODE -ne 0) { throw 'Browser bridge compilation failed.' }

    & $Dotnet publish (Join-Path $repo 'prototype\XDownload.Prototype.csproj') -c Release -r win-x64 --self-contained true -p:PublishSingleFile=true -p:IncludeNativeLibrariesForSelfExtract=true -p:DebugType=None -p:DebugSymbols=false -o $transfer --nologo
    if ($LASTEXITCODE -ne 0) { throw 'Transfer engine publish failed.' }
    $sdkDir = Split-Path -Parent (Get-Command $Dotnet).Source
    foreach ($license in 'LICENSE.txt','ThirdPartyNotices.txt') {
        Copy-Item -LiteralPath (Join-Path $sdkDir $license) -Destination $transfer
    }
    & $Compiler /Qp "/DRepo=$repo" "/DStage=$stage" (Join-Path $PSScriptRoot 'XDownload.iss')
    if ($LASTEXITCODE -ne 0) { throw 'Installer compilation failed.' }
    $setup = Join-Path $outputDir 'FetchX-Setup-x64.exe'
    Copy-Item -LiteralPath $setup -Destination $repo -Force
    Get-Item -LiteralPath $setup | Select-Object FullName,Length
}
finally {
    $absolute = (Resolve-Path -LiteralPath $stage).Path
    $temp = (Resolve-Path -LiteralPath $env:TEMP).Path.TrimEnd('\')
    if ((Split-Path -Parent $absolute) -eq $temp -and (Split-Path -Leaf $absolute) -match '^XDownload-setup-[a-f0-9]{32}$') {
        Remove-Item -LiteralPath $absolute -Recurse -Force
    }
}
