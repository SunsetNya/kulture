# Instala Kulture para quien lo ejecuta, sin permisos de administrador. Volver a pasarlo lo pone al día sin tocar los trabajos.
#   -Destino <carpeta>   otro sitio.   -Prueba   solo copia los archivos: ni accesos directos, ni consola, ni IAs, ni abrirlo
param([string]$Destino = (Join-Path $env:LOCALAPPDATA 'Programs\Kulture'), [switch]$Prueba)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
function Paso($t) { Write-Host "  $t" -ForegroundColor Cyan }
Write-Host "`n  KULTURE`n" -ForegroundColor Magenta
try {
  if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 17763) { throw 'Kulture necesita Windows 10 (versión 1809 o posterior) de 64 bits, o Windows 11.' }
  $paquete = Get-ChildItem $PSScriptRoot -Filter 'kulture-*.zip' | Select-Object -First 1
  if (-not $paquete) { throw 'Faltan archivos. Extrae el zip entero antes de abrir INSTALAR.bat (clic derecho > Extraer todo).' }
  $version = $paquete.BaseName -replace '^kulture-', ''
  $node = Join-Path $Destino 'runtime\node.exe'; $carpeta = Join-Path $Destino "versions\$version"; $cual = Join-Path $Destino 'version.json'

  Paso "Copiando la versión $version…"
  # Si ya estaba en marcha, tiene sus archivos cogidos. Solo se cierra el de esta carpeta
  Get-Process node -ErrorAction SilentlyContinue | Where-Object { $_.Path -eq $node } | Stop-Process -Force
  Start-Sleep -Milliseconds 300
  foreach ($d in 'runtime', 'bin', 'versions') { New-Item -ItemType Directory -Force (Join-Path $Destino $d) | Out-Null }
  Copy-Item (Join-Path $PSScriptRoot 'node.exe') $node -Force
  Copy-Item (Join-Path $PSScriptRoot 'NODE-LICENSE.txt') (Join-Path $Destino 'runtime\LICENSE.txt') -Force
  foreach ($f in 'kulture.mjs', 'kulture.ico', 'desinstalar.ps1') { Copy-Item (Join-Path $PSScriptRoot $f) (Join-Path $Destino $f) -Force }
  $nueva = Join-Path $Destino "versions\.$version"
  foreach ($d in $nueva, $carpeta) { if (Test-Path $d) { Remove-Item $d -Recurse -Force } }
  New-Item -ItemType Directory $nueva | Out-Null
  & (Join-Path $env:SystemRoot 'System32\tar.exe') -xf $paquete.FullName -C $nueva
  if ($LASTEXITCODE) { throw 'No se ha podido abrir el paquete. Vuelve a bajar el zip: puede haber llegado cortado.' }
  Move-Item $nueva $carpeta
  $antes = if (Test-Path $cual) { (Get-Content $cual -Raw | ConvertFrom-Json).current }
  $ahora = [ordered]@{ current = $version }
  if ($antes -and $antes -ne $version -and (Test-Path (Join-Path $Destino "versions\$antes"))) { $ahora.previous = $antes }
  [IO.File]::WriteAllText($cual, ($ahora | ConvertTo-Json))
  [IO.File]::WriteAllText((Join-Path $Destino 'bin\kulture.cmd'), "@`"%~dp0..\runtime\node.exe`" `"%~dp0..\kulture.mjs`" %*`r`n")
  $lanzador = Join-Path $Destino 'kulture.mjs'
  $dice = & $node $lanzador version | ConvertFrom-Json
  if ($dice.version -ne $version) { throw 'Se ha copiado, pero no arranca en este equipo.' }

  if (-not $Prueba) {
    Paso 'Creando los accesos directos…'
    $shell = New-Object -ComObject WScript.Shell
    foreach ($d in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
      $l = $shell.CreateShortcut((Join-Path $d 'Kulture.lnk'))
      $l.TargetPath = $node; $l.Arguments = "`"$lanzador`" open"; $l.WorkingDirectory = $Destino
      $l.IconLocation = (Join-Path $Destino 'kulture.ico') + ',0'; $l.Description = 'Lo que modelan tus IAs, en directo'; $l.WindowStyle = 7; $l.Save()
    }
    # La orden «kulture» en la consola: la usan las IAs que no hablan MCP. Se lee y se escribe sin desarrollar las variables que tenga el PATH
    $bin = Join-Path $Destino 'bin'; $clave = [Microsoft.Win32.Registry]::CurrentUser.OpenSubKey('Environment', $true)
    $path = [string]$clave.GetValue('Path', '', 'DoNotExpandEnvironmentNames')
    if (($path -split ';') -notcontains $bin) { $clave.SetValue('Path', (($path.TrimEnd(';'), $bin | Where-Object { $_ }) -join ';'), 'ExpandString') }
    $clave.Close()
    # Cambiar una variable cualquiera avisa a Windows de que hay cambios
    [Environment]::SetEnvironmentVariable('KULTURE_AVISO', '1', 'User'); [Environment]::SetEnvironmentVariable('KULTURE_AVISO', $null, 'User')
    $u = 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Uninstall\Kulture'
    New-Item $u -Force | Out-Null
    $datos = @{ DisplayName = 'Kulture'; Publisher = 'SunsetNya'; DisplayIcon = (Join-Path $Destino 'kulture.ico'); InstallLocation = $Destino; URLInfoAbout = 'https://github.com/SunsetNya/kulture'
      UninstallString = "powershell -NoProfile -ExecutionPolicy Bypass -File `"$(Join-Path $Destino 'desinstalar.ps1')`"" }
    foreach ($k in $datos.Keys) { Set-ItemProperty $u $k $datos[$k] }
    foreach ($k in 'NoModify', 'NoRepair') { Set-ItemProperty $u $k 1 -Type DWord }

    Paso 'Presentando Kulture a tus IAs…'
    $ias = (& $node $lanzador connect | ConvertFrom-Json).agents
    if (-not $ias) { Write-Host '    No se ha encontrado ninguna. Cuando instales una, conéctala desde los ajustes de Kulture.' -ForegroundColor Yellow }
    foreach ($a in $ias) {
      if ($a.state -eq 'connected') { Write-Host "    $($a.name): conectada. $($a.reload)" -ForegroundColor Green } else { Write-Host "    $($a.name): no se ha podido. $($a.trouble)" -ForegroundColor Yellow }
    }
    Paso 'Abriendo Kulture…'
    & $node $lanzador open | Out-Null
  }
  Write-Host "`n  Listo. Abre una conversación nueva en tu IA y pídele algo, por ejemplo:" -ForegroundColor Green
  Write-Host "  «Hazme en Kulture una radio antigua de madera y un render»`n"
  if (-not $Prueba) { Read-Host '  Pulsa Intro para cerrar' | Out-Null }
} catch {
  Write-Host "`n  No se ha podido instalar: $($_.Exception.Message)`n" -ForegroundColor Red
  exit 1
}
