-- Verificaciones de solo lectura ANTES de activar el puente (ejecutar y revisar con admisiones).
-- 1) Orden del nombre en citas01.paciente: debe coincidir con lo que arma sp_salutis_crear_cita (nombre + snombre + sapellido).
SELECT TOP 5 c.paciente, p.nombre, p.snombre, p.sapellido
  FROM dbo.citas01 c JOIN dbo.paciente p ON p.codigo = c.codigo AND p.tipo_c = c.tipo_c
 WHERE c.fecha_cons >= '20260901' ORDER BY c.fechahora_asig DESC;
-- 2) ¿Las citas canceladas conservan estado 2 o cambian de estado / pasan a citas01_cancelada?
SELECT estado, COUNT(*) n FROM dbo.citas01 WHERE fecha_cons >= '20260901' GROUP BY estado;
SELECT TOP 5 * FROM dbo.citas01_cancelada ORDER BY 1 DESC;
-- 3) Simulación (NO escribe): reemplace valores reales y revise @resultado.
DECLARE @r VARCHAR(30), @n NUMERIC(18,0), @m VARCHAR(200);
EXEC dbo.sp_salutis_crear_cita @id_salutis='PRUEBA-0001', @codigo_med='32854357', @cod_proc='890203', @fecha='20261210', @hora='08:00',
     @tipo_doc='CC', @documento='REEMPLAZAR', @admin='ESS007', @primera_vez=1, @simular=1,
     @resultado=@r OUTPUT, @numero=@n OUTPUT, @mensaje=@m OUTPUT;
SELECT @r AS resultado, @n AS numero, @m AS mensaje;
