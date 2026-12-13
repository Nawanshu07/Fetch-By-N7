$ErrorActionPreference = 'Stop'
$output = Join-Path $PSScriptRoot 'bin\Release'
New-Item -ItemType Directory -Path $output -Force | Out-Null
$source = Join-Path $PSScriptRoot 'NativeHost.cs'
$executable = Join-Path $output 'XDownload.NativeHost.exe'
$compiler = Join-Path $env:WINDIR 'Microsoft.NET\Framework64\v4.0.30319\csc.exe'
& $compiler /nologo /target:exe "/out:$executable" $source
if ($LASTEXITCODE -ne 0) { throw 'Native host compilation failed.' }
$python = & python -c "import sys; print(sys.executable)"
if ($LASTEXITCODE -ne 0) { throw 'Python 3 is required.' }
[IO.File]::WriteAllText((Join-Path $output 'python-path.txt'), $python.Trim())
Write-Output $executable
