# Salutis: revision de SOLO LECTURA del servidor de SaludSystem12. No instala ni cambia nada.
# Uso (en el servidor): powershell -ExecutionPolicy Bypass -File .\verificar-servidor.ps1 [-Instancia 'localhost\NOMBRE']
# Usa la autenticacion de Windows de quien lo ejecuta; no pide ni guarda claves.
param(
  [string]$Instancia = 'localhost',
  [string]$HostNube = 'aws-0-us-west-2.pooler.supabase.com'
)

'== Windows'
Get-CimInstance Win32_OperatingSystem | Select-Object Caption, Version, @{n='RamLibreGB';e={[math]::Round($_.FreePhysicalMemory/1MB,1)}} | Format-List
'== Discos'
Get-CimInstance Win32_LogicalDisk -Filter 'DriveType=3' | Select-Object DeviceID, @{n='LibreGB';e={[math]::Round($_.FreeSpace/1GB,1)}} | Format-Table -AutoSize
'== Node'
if (Get-Command node -ErrorAction SilentlyContinue) { node --version } else { 'No instalado' }
'== Servicios SQL'
Get-Service *SQL* | Select-Object Name, Status | Format-Table -AutoSize
'== Salida a la nube'
foreach ($p in 5432, 6543) { "{0}: {1}" -f $p, (Test-NetConnection $HostNube -Port $p -WarningAction SilentlyContinue).TcpTestSucceeded }
'== SQL Server (base SDIVINA)'
try {
  $cn = New-Object System.Data.SqlClient.SqlConnection "Server=$Instancia;Database=SDIVINA;Integrated Security=True;Connect Timeout=10"
  $cn.Open()
  $consultas = [ordered]@{
    'Version'  = "SELECT @@VERSION AS version"
    'Tablas'   = "SELECT TABLE_NAME FROM INFORMATION_SCHEMA.TABLES WHERE TABLE_NAME IN ('citas01','citas01_cancelada','paciente','medicos01','medicoshora_variable','procedimientos','admin')"
    'Dias'     = "SELECT DISTINCT LTRIM(RTRIM(dia)) AS dia FROM dbo.medicoshora_variable"
    'Estados de citas (90 dias)' = "SELECT estado, COUNT(*) AS n FROM dbo.citas01 WHERE fecha_cons >= DATEADD(DAY,-90,GETDATE()) GROUP BY estado"
    'Objetos de Salutis ya creados' = "SELECT name FROM sys.objects WHERE name LIKE '%salutis%'"
  }
  foreach ($titulo in $consultas.Keys) {
    "-- $titulo"
    try {
      $tabla = New-Object System.Data.DataTable
      (New-Object System.Data.SqlClient.SqlDataAdapter $consultas[$titulo], $cn).Fill($tabla) | Out-Null
      $tabla | Format-Table -AutoSize -Wrap
    } catch { "Error: $($_.Exception.Message)" }
  }
  $cn.Close()
} catch { "No se pudo conectar: $($_.Exception.Message)" }
