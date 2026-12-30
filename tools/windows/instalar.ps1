# Instala Kulture para quien lo ejecuta, sin permisos de administrador. Volver a pasarlo lo pone al día sin tocar los trabajos.
#   -Destino <carpeta>   otro sitio.   -Prueba   solo copia los archivos: ni accesos directos, ni consola, ni IAs, ni abrirlo
param([string]$Destino = (Join-Path $env:LOCALAPPDATA 'Programs\Kulture'), [switch]$Prueba)
$ErrorActionPreference = 'Stop'
try { [Console]::OutputEncoding = [Text.Encoding]::UTF8 } catch {}
# El idioma en que Windows enseña sus menús: español, o inglés para todos los demás
$es = (Get-UICulture).TwoLetterISOLanguageName -eq 'es'
function T($enEspanol, $english) { if ($es) { $enEspanol } else { $english } }
function Paso($t) { Write-Host "  $t" -ForegroundColor Cyan }
Write-Host "`n  KULTURE`n" -ForegroundColor Magenta
try {
  if (-not [Environment]::Is64BitOperatingSystem -or [Environment]::OSVersion.Version.Build -lt 17763) { throw (T 'Kulture necesita Windows 10 (versión 1809 o posterior) de 64 bits, o Windows 11.' 'Kulture needs 64-bit Windows 10 (version 1809 or later) or Windows 11.') }
  $paquete = Get-ChildItem $PSScriptRoot -Filter 'kulture-*.zip' | Select-Object -First 1
  if (-not $paquete) { throw (T 'Faltan archivos. Extrae el zip entero antes de abrir INSTALL.bat (clic derecho > Extraer todo).' 'Some files are missing. Extract the whole zip before opening INSTALL.bat (right-click > Extract all).') }
  $version = $paquete.BaseName -replace '^kulture-', ''
  $node = Join-Path $Destino 'runtime\node.exe'; $carpeta = Join-Path $Destino "versions\$version"; $cual = Join-Path $Destino 'version.json'

  Paso (T "Copiando la versión $version…" "Copying version $version…")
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
  if ($LASTEXITCODE) { throw (T 'No se ha podido abrir el paquete. Vuelve a bajar el zip: puede haber llegado cortado.' 'The package could not be opened. Download the zip again: it may have arrived incomplete.') }
  Move-Item $nueva $carpeta
  $antes = if (Test-Path $cual) { (Get-Content $cual -Raw | ConvertFrom-Json).current }
  $ahora = [ordered]@{ current = $version }
  if ($antes -and $antes -ne $version -and (Test-Path (Join-Path $Destino "versions\$antes"))) { $ahora.previous = $antes }
  [IO.File]::WriteAllText($cual, ($ahora | ConvertTo-Json))
  [IO.File]::WriteAllText((Join-Path $Destino 'bin\kulture.cmd'), "@`"%~dp0..\runtime\node.exe`" `"%~dp0..\kulture.mjs`" %*`r`n")
  $lanzador = Join-Path $Destino 'kulture.mjs'
  $dice = & $node $lanzador version | ConvertFrom-Json
  if ($dice.version -ne $version) { throw (T 'Se ha copiado, pero no arranca en este equipo.' 'It was copied, but it does not start on this computer.') }

  if (-not $Prueba) {
    Paso (T 'Creando los accesos directos…' 'Creating the shortcuts…')
    $shell = New-Object -ComObject WScript.Shell
    foreach ($d in [Environment]::GetFolderPath('Desktop'), [Environment]::GetFolderPath('Programs')) {
      $l = $shell.CreateShortcut((Join-Path $d 'Kulture.lnk'))
      $l.TargetPath = $node; $l.Arguments = "`"$lanzador`" open"; $l.WorkingDirectory = $Destino
      $l.IconLocation = (Join-Path $Destino 'kulture.ico') + ',0'; $l.Description = (T 'Lo que modelan tus IAs, en directo' 'What your AIs model, live'); $l.WindowStyle = 7; $l.Save()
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

    Paso (T 'Presentando Kulture a tus IAs…' 'Introducing Kulture to your AIs…')
    $ias = (& $node $lanzador connect | ConvertFrom-Json).agents
    if (-not $ias) { Write-Host ('    ' + (T 'No se ha encontrado ninguna. Cuando instales una, conéctala desde los ajustes de Kulture.' 'None were found. When you install one, connect it from the settings of Kulture.')) -ForegroundColor Yellow }
    foreach ($a in $ias) {
      $nombre = if (-not $es) { $a.name -replace '\(escritorio\)', '(desktop)' } else { $a.name }
      $luego = if ($es) { $a.reload } elseif ($a.reload -like 'Abre*') { 'Start a new conversation.' } elseif ($a.reload -like 'Ci*rralo*') { 'Quit it completely, also next to the clock, and open it again.' } else { 'Restart it.' }
      if ($a.state -eq 'connected') { Write-Host ('    ' + (T "${nombre}: conectada. $luego" "${nombre}: connected. $luego")) -ForegroundColor Green } else { Write-Host ('    ' + (T "${nombre}: no se ha podido. $($a.trouble)" "${nombre}: could not be connected, so its settings were left untouched.")) -ForegroundColor Yellow }
    }
    Paso (T 'Abriendo Kulture…' 'Opening Kulture…')
    & $node $lanzador open | Out-Null
  }
  Write-Host ("`n  " + (T 'Listo. Abre una conversación nueva en tu IA y pídele algo, por ejemplo:' 'Done. Start a new conversation in your AI and ask for something, for example:')) -ForegroundColor Green
  Write-Host ('  ' + (T '«Hazme en Kulture una radio antigua de madera y un render»' '"Make an old wooden radio in Kulture and render it"') + "`n")
  if (-not $Prueba) { Read-Host ('  ' + (T 'Pulsa Intro para cerrar' 'Press Enter to close')) | Out-Null }
} catch {
  Write-Host ("`n  " + (T 'No se ha podido instalar: ' 'It could not be installed: ') + $_.Exception.Message + "`n") -ForegroundColor Red
  exit 1
}
