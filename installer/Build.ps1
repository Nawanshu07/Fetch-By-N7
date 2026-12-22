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
$outputDir = Join-Path $PSScriptRoot 'dist'
New-Item -ItemType Directory -Force -Path $stage,$cache,$outputDir | Out-Null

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
    New-Item -ItemType Directory -Path $hostDir,$browserDir,$transfer -Force | Out-Null
    Get-ChildItem -LiteralPath (Join-Path $repo 'desktop\engine') -File -Filter '*.py' |
        Where-Object { $_.Name -notlike 'test_*.py' } | Copy-Item -Destination $engineDir
    Copy-Item -LiteralPath (Join-Path $repo 'desktop\ui') -Recurse -Destination (Join-Path $stage 'desktop')
    Copy-Item -LiteralPath (Join-Path $repo 'browser\extension') -Recurse -Destination $browserDir
    Copy-Item -LiteralPath (Join-Path $PSScriptRoot 'com.xdownload.manager.json') -Destination $stage
    [IO.File]::WriteAllText((Join-Path $hostDir 'python-path.txt'), '..\..\..\..\..\runtime\python\python.exe', $utf8)

    Copy-Item -LiteralPath (Join-Path $repo 'LICENSE') -Destination $stage

    $icon = Join-Path $repo 'desktop\ui\assets\app-icon.ico'
    & $csc /nologo /target:winexe /platform:x64 "/win32icon:$icon" /reference:System.Windows.Forms.dll "/out:$stage\FetchN7 Download Manager.exe" (Join-Path $PSScriptRoot 'Launcher.cs')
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
    $setup = Join-Path $outputDir 'FetchN7-Setup-x64.exe'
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
