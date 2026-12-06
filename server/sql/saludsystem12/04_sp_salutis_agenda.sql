-- Turnos definidos por médico (dbo.medicoshora_variable), para que Salutis ofrezca exactamente esas horas.
-- SOLO LECTURA: crea UN procedimiento y concede EXECUTE a salutis_puente. No modifica tablas ni datos. Sin datos de pacientes.
-- Requiere SQL Server 2016 SP1 o posterior y el usuario creado por 00_solo_lectura.sql (o 02_login_puente.sql).
USE SDIVINA;
GO
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO
-- No se filtran filas mal escritas aquí: el conector y Salutis descartan día vacío y horas inválidas.
CREATE OR ALTER PROCEDURE dbo.sp_salutis_agenda
  @codigos VARCHAR(8000)      -- 'cod1,cod2,cod3' (medicoshora_variable.codigo = agenda del médico)
AS
BEGIN
  SET NOCOUNT ON;
  SELECT DISTINCT
         LTRIM(RTRIM(x.codigo)) AS codigo,
         LTRIM(RTRIM(x.dia))    AS dia,
         LTRIM(RTRIM(x.inicio)) AS inicio,
         LTRIM(RTRIM(x.fin))    AS fin
    FROM dbo.medicoshora_variable x
   WHERE CHARINDEX(',' + LTRIM(RTRIM(x.codigo)) + ',', ',' + REPLACE(@codigos, ' ', '') + ',') > 0
     AND LTRIM(RTRIM(x.dia)) <> '';
END
GO
IF USER_ID('salutis_puente') IS NOT NULL
  GRANT EXECUTE ON dbo.sp_salutis_agenda TO salutis_puente;
ELSE
  PRINT 'AVISO: no existe el usuario salutis_puente; cree el usuario y vuelva a ejecutar este script.';
GO
