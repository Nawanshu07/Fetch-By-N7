# Windows networking prototype

The CLI downloads one HTTP(S) file in parallel over one or two selected Windows network adapters. It reports the interface and addresses for each socket and the bytes and ranges completed on each adapter. It accepts a trusted SHA-256 for verification before publishing the file.

## Build and find the adapter names

Run from the repository root in PowerShell with the .NET 10 SDK.

```powershell
$dotnet = 'dotnet'
# On the development machine, use the SDK installed for this project.
# $dotnet = Join-Path $env:LOCALAPPDATA 'XDownloadManager\dotnet\dotnet.exe'

& $dotnet build .\prototype\XDownload.Prototype.csproj -c Release
$cli = '.\prototype\bin\Release\net10.0\XDownload.Prototype.dll'
& $dotnet $cli adapters
```

## Compare two real connections

1. Keep home Ethernet or Wi-Fi active and connect USB tethering over the phone's mobile data. Use the exact names printed by `adapters`, including spaces. Choosing the tether explicitly allows this test to use mobile data.
2. Use the same HTTPS file and total worker count in each run. The file should serve byte ranges with a strong ETag. The public Python archive below is a small smoke-test fixture. Use a larger file on a controlled origin with enough upstream bandwidth for a throughput comparison.
3. Compare the reported Mbps for each link alone and both together. Both adapter totals must be positive in the combined run and all runs must have identical SHA-256 hashes. Repeat with fresh output paths for more stable measurements. The transfer timing includes the initial probe and disk flush. File hashing happens afterward.

```powershell
$url = 'https://www.python.org/ftp/python/3.12.10/python-3.12.10-embed-amd64.zip'
$sha = '4acbed6dd1c744b0376e3b1cf57ce906f9dc9e95e68824584c8099a63025a3c3'
$first = 'Wi-Fi'
$second = 'YOUR USB TETHER ADAPTER NAME'
$run = Join-Path $env:TEMP ('xdownload-' + [guid]::NewGuid().ToString('N'))
New-Item -ItemType Directory -Path $run | Out-Null

& $dotnet $cli download $url (Join-Path $run 'first.zip') --adapter $first --workers 4 --chunk-kib 1024 --sha256 $sha
& $dotnet $cli download $url (Join-Path $run 'second.zip') --adapter $second --workers 4 --chunk-kib 1024 --sha256 $sha
& $dotnet $cli download $url (Join-Path $run 'both.zip') --adapter $first --adapter $second --workers 4 --chunk-kib 1024 --sha256 $sha
```

The prototype uses direct TCP connections with the Windows DNS resolver. It requires a valid byte-range response with a strong ETag on every request and exits if any worker fails. Resume, retry, automatic fallback, and metered-network detection belong to the next stages. Existing output files are protected.

## Run the local integration checks

```powershell
python .\prototype\tests\check_prototype.py $dotnet $cli
```

The checks run on Windows loopback over IPv4 and IPv6. They verify parallel disjoint ranges, connection reuse, redirects, and rejection of invalid or interrupted responses. The real two-link comparison requires two active adapters with working internet access.
