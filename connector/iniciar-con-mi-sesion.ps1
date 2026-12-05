# Arranca el conector al iniciar sesión de ESTE usuario, sin permisos de administrador. Para quitarlo: -Quitar
param([switch]$Quitar)
$ErrorActionPreference = 'Stop'
$nombre = 'Conector Salutis'
if ($Quitar) { Stop-ScheduledTask -TaskName $nombre; Unregister-ScheduledTask -TaskName $nombre -Confirm:$false; return }
$node = (Get-Command node).Source
# conhost --headless: sin ventana visible.
$accion = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument "--headless `"$node`" conector.js" -WorkingDirectory $PSScriptRoot
$inicio = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$ajustes = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName $nombre -Action $accion -Trigger $inicio -Settings $ajustes -Force | Out-Null
