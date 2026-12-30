# Quita Kulture de este equipo. Los trabajos, en la carpeta Kulture del usuario, se quedan.
param([switch]$Prueba)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
$es = (Get-UICulture).TwoLetterISOLanguageName -eq 'es'
function T($enEspanol, $english) { if ($es) { $enEspanol } else { $english } }
$aqui = $PSScriptRoot; $node = Join-Path $aqui 'runtime\node.exe'
# Lo que sigue borra una carpeta entera: solo si de verdad es la de Kulture
if (-not ((Test-Path (Join-Path $aqui 'version.json')) -and (Test-Path (Join-Path $aqui 'kulture.mjs')) -and (Test-Path (Join-Path $aqui 'versions')))) { Write-Host (T 'Esta carpeta no es la de Kulture: no se borra nada.' 'This is not the Kulture folder: nothing was deleted.') -ForegroundColor Red; exit 1 }
if (-not $Prueba) {
  try { & $node (Join-Path $aqui 'kulture.mjs') connect --remove | Out-Null } catch {}
  foreach ($d in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
    $l = Join-Path $d 'Kulture.lnk'
    if ((Test-Path $l) -and (New-Object -ComObject WScript.Shell).CreateShortcut($l).TargetPath -eq $node) { Remove-Item $l }
  }
  $bin = Join-Path $aqui 'bin'; $clave = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
  $path = [string]$clave.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
  if (($path -split ';') -contains $bin) { $clave.SetValue('Path', (($path -split ';' | Where-Object { $_ -ne $bin }) -join ';'), 'ExpandString') }
  $clave.Close()
  Remove-Item 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Kulture' -Recurse -ErrorAction SilentlyContinue
}
Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node } | Stop-Process -Force
Start-Sleep -Milliseconds 500
Set-Location $env:TEMP
Remove-Item $aqui -Recurse -Force
Write-Host ("`n  " + (T 'Kulture se ha quitado. Tus trabajos siguen en ' 'Kulture has been removed. Your work is still in ') + (Join-Path $env:USERPROFILE 'Kulture') + "`n") -ForegroundColor Green
if (-not $Prueba) { Read-Host ('  ' + (T 'Pulsa Intro para cerrar' 'Press Enter to close')) | Out-Null }
