-- Verificación de SOLO LECTURA antes de activar el envío de citas desde Salutis. No escribe nada y no muestra datos de pacientes.
-- Ejecutar completo en SSMS (base SDIVINA) y pasar los resultados (se pueden copiar con Ctrl+A, Ctrl+C sobre cada cuadrícula).
USE SDIVINA;

-- 1) ¿Qué objetos de Salutis están instalados? (NULL = no instalado)
SELECT OBJECT_ID('dbo.sp_salutis_crear_cita')       AS crear_cita,
       OBJECT_ID('dbo.salutis_cita_log')            AS log_tabla,
       OBJECT_ID('dbo.sp_salutis_turnos_ocupados')  AS ocupados,
       OBJECT_ID('dbo.sp_salutis_citas_paciente')   AS pacientes,
       OBJECT_ID('dbo.sp_salutis_agenda')           AS agenda;

-- 2) Estados de las citas (¿una cita cancelada cambia de estado o pasa a otra tabla?)
SELECT estado, COUNT(*) AS n FROM dbo.citas01 WHERE fecha_cons >= '20260901' GROUP BY estado;
SELECT COUNT(*) AS filas_canceladas FROM dbo.citas01_cancelada;

-- 3) Orden del nombre en citas01.paciente (solo se muestra el patrón, no el nombre):
--    1 = nombre, snombre, sapellido (como arma el procedimiento) · 0 = otro orden
SELECT TOP 200
       SUM(CASE WHEN c.paciente = LTRIM(RTRIM(ISNULL(p.nombre,'') + ' ' + ISNULL(p.snombre,'') + ' ' + ISNULL(p.sapellido,''))) THEN 1 ELSE 0 END) AS coincide_con_el_procedimiento,
       COUNT(*) AS revisadas
  FROM (SELECT TOP 200 codigo, tipo_c, paciente FROM dbo.citas01 WHERE fecha_cons >= '20260901' ORDER BY fechahora_asig DESC) c
  JOIN dbo.paciente p ON p.codigo = c.codigo AND p.tipo_c = c.tipo_c;

-- 4) Médicos y EPS activos (el procedimiento asume estado = 2)
SELECT 'medicos01' AS tabla, estado, COUNT(*) AS n FROM dbo.medicos01 GROUP BY estado
UNION ALL SELECT 'admin', estado, COUNT(*) FROM dbo.admin GROUP BY estado;

-- 5) Permisos del usuario del puente (debe tener solo EXECUTE)
SELECT dp.permission_name, OBJECT_NAME(dp.major_id) AS objeto
  FROM sys.database_permissions dp JOIN sys.database_principals u ON u.principal_id = dp.grantee_principal_id
 WHERE u.name = 'salutis_puente';
