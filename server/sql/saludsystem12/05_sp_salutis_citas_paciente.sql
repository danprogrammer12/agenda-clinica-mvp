-- Citas programadas con los datos del paciente que Salutis muestra en su calendario (nombre, documento, teléfono, convenio).
-- SOLO LECTURA: crea UN procedimiento y concede EXECUTE a salutis_puente. No modifica tablas ni datos.
-- Es igual a sp_salutis_turnos_ocupados más cinco columnas; el conector lo usa si existe y, si no, usa el anterior.
-- Requiere el usuario creado por 00_solo_lectura.sql (o 02_login_puente.sql).
USE SDIVINA;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
CREATE OR ALTER PROCEDURE dbo.sp_salutis_citas_paciente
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
         h.fin                         AS hora_fin,
         LTRIM(RTRIM(c.paciente))      AS paciente,
         LTRIM(RTRIM(c.tipo_c))        AS tipo_doc,
         LTRIM(RTRIM(c.codigo))        AS documento,
         LTRIM(RTRIM(c.telefono))      AS telefono,
         LTRIM(RTRIM(c.admin))         AS admin,        -- código de la EPS / convenio (citas01.admin)
         LTRIM(RTRIM(c.convenio))      AS tipo_cita     -- '1- PRIMERA VEZ', '2- CONTROL'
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
IF USER_ID('salutis_puente') IS NOT NULL
  GRANT EXECUTE ON dbo.sp_salutis_citas_paciente TO salutis_puente;
ELSE
  PRINT 'AVISO: no existe el usuario salutis_puente; cree el usuario y vuelva a ejecutar este script.';
GO
