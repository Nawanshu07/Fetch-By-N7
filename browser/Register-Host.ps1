param(
    [string]$HostPath = (Join-Path $PSScriptRoot '..\desktop\engine\native\bin\Release\XDownload.NativeHost.exe')
)

$ErrorActionPreference = 'Stop'
$executable = Get-Item -LiteralPath $HostPath
if ($executable.PSIsContainer -or $executable.Extension -ne '.exe') {
    throw 'Provide the path to the built Fetch by N7 native host executable.'
}

$hostName = 'com.xdownload.manager'
$extensionId = 'hccdimglfikaddnpffeaamcoikepbbna'
$configDir = Join-Path $env:LOCALAPPDATA 'XDownloadManager\browser'
[IO.Directory]::CreateDirectory($configDir) | Out-Null
$manifestPath = Join-Path $configDir "$hostName.json"
$manifest = [ordered]@{
    name = $hostName
    description = 'Fetch by N7 Download Manager browser connection'
    path = $executable.FullName
    type = 'stdio'
    allowed_origins = @("chrome-extension://$extensionId/")
}
[IO.File]::WriteAllText($manifestPath, ($manifest | ConvertTo-Json), [Text.UTF8Encoding]::new($false))

foreach ($browserPath in 'Software\Google\Chrome', 'Software\Microsoft\Edge') {
    $key = [Microsoft.Win32.Registry]::CurrentUser.CreateSubKey("$browserPath\NativeMessagingHosts\$hostName")
    try {
        $key.SetValue('', $manifestPath, [Microsoft.Win32.RegistryValueKind]::String)
    }
    finally {
        $key.Dispose()
    }
}

Write-Output "Registered the Fetch by N7 browser connection for this Windows user."
Write-Output ("Load the unpacked extension from " + (Join-Path $PSScriptRoot 'extension'))
