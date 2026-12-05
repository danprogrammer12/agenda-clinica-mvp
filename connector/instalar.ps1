# Deja el conector arrancando con el equipo, como LOCAL SERVICE (sin permisos de administrador). Ejecutar como administrador.
$ErrorActionPreference = 'Stop'
$carpeta = $PSScriptRoot
$node = (Get-Command node).Source
New-Item -ItemType Directory -Force "$carpeta\datos" | Out-Null
# La carpeta de datos: solo administradores, sistema y la cuenta del servicio.
icacls "$carpeta\datos" /inheritance:r /grant '*S-1-5-32-544:(OI)(CI)F' '*S-1-5-18:(OI)(CI)F' '*S-1-5-19:(OI)(CI)M' | Out-Null
$accion = New-ScheduledTaskAction -Execute $node -Argument 'conector.js' -WorkingDirectory $carpeta
$inicio = New-ScheduledTaskTrigger -AtStartup
$cuenta = New-ScheduledTaskPrincipal -UserId 'NT AUTHORITY\LOCAL SERVICE' -LogonType ServiceAccount
$ajustes = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero)
Register-ScheduledTask -TaskName 'Conector Salutis' -Action $accion -Trigger $inicio -Principal $cuenta -Settings $ajustes -Force | Out-Null
Start-ScheduledTask -TaskName 'Conector Salutis'
Start-Sleep -Seconds 5
Get-Content "$carpeta\datos\panel.txt"
