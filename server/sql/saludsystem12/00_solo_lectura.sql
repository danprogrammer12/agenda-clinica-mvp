-- PRIMERA PRUEBA: solo lectura. Crea UN procedimiento que lee turnos ocupados (sin datos del paciente) y un usuario
-- que únicamente puede ejecutarlo. No modifica tablas ni datos. Cambie la clave antes de ejecutar.
USE SDIVINA;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
-- Turnos ocupados por médico (para que Salutis no ofrezca horarios ya tomados en SaludSystem12). Solo lectura.
CREATE OR ALTER PROCEDURE dbo.sp_salutis_turnos_ocupados
  @codigos  VARCHAR(500),     -- 'cod1,cod2,cod3' (citas01.codigo_Med)
  @desde    CHAR(8),          -- yyyymmdd
  @hasta    CHAR(8)           -- yyyymmdd
AS
BEGIN
  SET NOCOUNT ON;
  SET DATEFORMAT ymd;
  SELECT CAST(c.numero AS VARCHAR(40)) AS numero,
         c.codigo_Med                  AS codigo_med,
         CONVERT(CHAR(8), c.fecha_cons, 112) AS fecha,
         c.hora                        AS hora,
         h.fin                         AS hora_fin       -- fin del turno definido; NULL si no está definido (el puente usa la duración del servicio)
    FROM dbo.citas01 c
    OUTER APPLY (SELECT TOP 1 LTRIM(RTRIM(x.fin)) AS fin FROM dbo.medicoshora_variable x
                  WHERE x.codigo = c.codigo_Med AND LTRIM(RTRIM(x.inicio)) = c.hora
                    AND LTRIM(RTRIM(x.dia)) = CASE (DATEDIFF(DAY, '19000101', c.fecha_cons) % 7)
                      WHEN 0 THEN 'LUNES' WHEN 1 THEN 'MARTES' WHEN 2 THEN 'MIERCOLES' WHEN 3 THEN 'JUEVES'
                      WHEN 4 THEN 'VIERNES' WHEN 5 THEN 'SABADO' ELSE 'DOMINGO' END) h
   WHERE c.estado = 2
     AND c.fecha_cons >= CONVERT(date, @desde, 112) AND c.fecha_cons <= CONVERT(date, @hasta, 112)
     AND CHARINDEX(',' + LTRIM(RTRIM(c.codigo_Med)) + ',', ',' + REPLACE(@codigos, ' ', '') + ',') > 0;
END
GO
USE master;
CREATE LOGIN salutis_puente WITH PASSWORD = 'PON_AQUI_UNA_CLAVE_LARGA_Y_UNICA', CHECK_POLICY = ON, DEFAULT_DATABASE = SDIVINA;
GO
USE SDIVINA;
CREATE USER salutis_puente FOR LOGIN salutis_puente;
GRANT EXECUTE ON dbo.sp_salutis_turnos_ocupados TO salutis_puente;
GO
