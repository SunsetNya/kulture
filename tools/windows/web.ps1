# Kulture, one-line installer:  irm https://github.com/SunsetNya/kulture/releases/latest/download/install.ps1 | iex
$ErrorActionPreference = 'Stop'
[Net.ServicePointManager]::SecurityProtocol = 'Tls12'
$dir = Join-Path $env:TEMP ('kulture-' + [guid]::NewGuid().ToString('N').Substring(0, 8))
New-Item -ItemType Directory $dir | Out-Null
try {
  Write-Host $(if ((Get-UICulture).TwoLetterISOLanguageName -eq 'es') { '  Bajando Kulture...' } else { '  Downloading Kulture...' }) -ForegroundColor Cyan
  $ProgressPreference = 'SilentlyContinue'
  $zip = Join-Path $dir 'kulture.zip'
  Invoke-WebRequest -UseBasicParsing 'https://github.com/SunsetNya/kulture/releases/latest/download/Kulture-Windows.zip' -OutFile $zip
  & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $zip -C $dir
  & powershell -NoProfile -ExecutionPolicy Bypass -File (Join-Path $dir 'archivos\instalar.ps1')
} finally { Remove-Item $dir -Recurse -Force -ErrorAction SilentlyContinue }
