-- SALUTIS → SaludSystem12 (SQL Server 2016, base SDIVINA)
-- Procedimiento que registra en dbo.citas01 una cita confirmada en Salutis.
--
-- REVISAR ANTES DE EJECUTAR. Crea solo objetos NUEVOS (dbo.salutis_cita_log y los procedimientos sp_salutis_*);
-- no modifica ninguna tabla ni procedimiento de SaludSystem12.
--
-- Seguridad:
--   * @simular = 1 (valor por defecto): valida todo y devuelve lo que insertaría, SIN escribir en citas01.
--   * Idempotente: la misma @id_salutis nunca crea dos citas (devuelve la ya creada).
--   * Nunca crea pacientes: si el documento no existe en dbo.paciente responde PACIENTE_NO_EXISTE y admisiones
--     lo registra en SaludSystem12 como siempre.
--   * Fechas en formato yyyymmdd (independiente del idioma de la sesión).
--
-- Observaciones de citas01 verificadas el 2026-12-03: sin triggers; único solo el idweb (identity); `numero` es un
-- consecutivo SIN restricción única (SaludSystem12 lo calcula como máximo+1). Por eso aquí se toma con UPDLOCK/HOLDLOCK
-- dentro de una transacción y se verifica que no se duplicó.
SET ANSI_NULLS ON;
SET QUOTED_IDENTIFIER ON;
GO

IF OBJECT_ID('dbo.salutis_cita_log') IS NULL
CREATE TABLE dbo.salutis_cita_log (
  id_salutis  VARCHAR(40)    NOT NULL PRIMARY KEY,     -- código de la cita en Salutis (SOL-000123)
  numero      NUMERIC(18,0)  NOT NULL,                 -- citas01.numero
  idweb       INT            NOT NULL,                 -- citas01.idweb
  codigo_med  VARCHAR(20)    NOT NULL,
  fecha_cons  DATE           NOT NULL,
  hora        CHAR(5)        NOT NULL,
  creado      DATETIME       NOT NULL DEFAULT GETDATE()
);
GO

CREATE OR ALTER PROCEDURE dbo.sp_salutis_crear_cita
  @id_salutis        VARCHAR(40),          -- clave de idempotencia
  @codigo_med        VARCHAR(20),          -- citas01.codigo_Med (cédula/código del médico en SaludSystem12)
  @cod_proc          VARCHAR(20),          -- CUPS (890203, 890303, ...)
  @fecha             CHAR(8),              -- yyyymmdd
  @hora              CHAR(5),              -- HH:MM
  @tipo_doc          CHAR(2),              -- CC, TI, RC, ...
  @documento         VARCHAR(16),          -- paciente.codigo
  @admin             VARCHAR(10),          -- código de EPS (citas01.admin)
  @primera_vez       BIT,                  -- 1 = "1- PRIMERA VEZ", 0 = "2- CONTROL"
  @usuario           VARCHAR(50) = 'SALUTIS',
  @nro_aut           VARCHAR(30) = NULL,
  @validar_horario   BIT = 1,              -- exige que la hora sea un turno definido del médico (medicoshora_variable)
  @simular           BIT = 1,              -- 1 = solo validar; 0 = insertar
  @resultado         VARCHAR(30)   OUTPUT, -- CREADA | YA_EXISTIA | SIMULADA | rechazo (ver abajo)
  @numero            NUMERIC(18,0) OUTPUT,
  @mensaje           VARCHAR(200)  OUTPUT
AS
BEGIN
  SET NOCOUNT ON;
  SET XACT_ABORT ON;
  SET DATEFORMAT ymd;
  SELECT @resultado = NULL, @numero = NULL, @mensaje = NULL;

  -- ---- 1. Entradas ----
  IF @id_salutis IS NULL OR LEN(@id_salutis) < 3 BEGIN SELECT @resultado='ENTRADA_INVALIDA', @mensaje='id_salutis'; RETURN; END
  IF @hora NOT LIKE '[0-2][0-9]:[0-5][0-9]' OR LEFT(@hora,2) > '23' BEGIN SELECT @resultado='ENTRADA_INVALIDA', @mensaje='hora (HH:MM)'; RETURN; END
  IF @fecha NOT LIKE '[2][0-9][0-9][0-9][0-1][0-9][0-3][0-9]' OR TRY_CONVERT(date, @fecha, 112) IS NULL
    BEGIN SELECT @resultado='ENTRADA_INVALIDA', @mensaje='fecha (yyyymmdd)'; RETURN; END
  DECLARE @f DATE = CONVERT(date, @fecha, 112);
  IF @f < CAST(GETDATE() AS date) BEGIN SELECT @resultado='FECHA_PASADA', @mensaje='La fecha ya pasó'; RETURN; END
  IF @usuario IS NULL OR LTRIM(RTRIM(@usuario)) = '' SET @usuario = 'SALUTIS';

  -- ---- 2. Idempotencia ----
  SELECT @numero = l.numero FROM dbo.salutis_cita_log l WHERE l.id_salutis = @id_salutis;
  IF @numero IS NOT NULL BEGIN SELECT @resultado='YA_EXISTIA', @mensaje='La cita ya fue registrada'; RETURN; END

  -- ---- 3. Médico, procedimiento, EPS ----
  IF NOT EXISTS (SELECT 1 FROM dbo.medicos01 WHERE codigo = @codigo_med AND estado = 2)
    BEGIN SELECT @resultado='MEDICO_NO_EXISTE', @mensaje='Médico inexistente o inactivo en SaludSystem12'; RETURN; END
  IF NOT EXISTS (SELECT 1 FROM dbo.procedimientos WHERE codigo = @cod_proc)
    BEGIN SELECT @resultado='CUPS_NO_EXISTE', @mensaje='Procedimiento (CUPS) inexistente'; RETURN; END
  IF NOT EXISTS (SELECT 1 FROM dbo.admin WHERE codigo = @admin AND estado = 2)
    BEGIN SELECT @resultado='EPS_NO_EXISTE', @mensaje='EPS inexistente o inactiva'; RETURN; END

  -- ---- 4. Paciente (nunca se crea) ----
  DECLARE @nombre VARCHAR(100), @sexo NUMERIC(5,0), @edad NUMERIC(9,0), @tel VARCHAR(50), @n INT;
  SELECT @n = COUNT(*) FROM dbo.paciente WHERE codigo = @documento AND tipo_c = @tipo_doc;
  IF @n = 0 BEGIN SELECT @resultado='PACIENTE_NO_EXISTE', @mensaje='Registrar el paciente en SaludSystem12 y reintentar'; RETURN; END
  IF @n > 1 BEGIN SELECT @resultado='PACIENTE_DUPLICADO', @mensaje='Más de un registro con ese documento'; RETURN; END
  SELECT @nombre = LTRIM(RTRIM(ISNULL(p.nombre,'') + ' ' + ISNULL(p.snombre,'') + ' ' + ISNULL(p.sapellido,''))),
         @sexo = p.sexo, @edad = p.edad, @tel = LEFT(p.telefono, 50)
    FROM dbo.paciente p WHERE p.codigo = @documento AND p.tipo_c = @tipo_doc;
  -- Nota: el orden del nombre en citas01.paciente debe verificarse contra una cita existente antes de activar (ver 03_verificacion.sql).

  -- ---- 5. Turno definido del médico ----
  IF @validar_horario = 1
  BEGIN
    DECLARE @dia VARCHAR(12) = CASE (DATEDIFF(DAY, '19000101', @f) % 7)
      WHEN 0 THEN 'LUNES' WHEN 1 THEN 'MARTES' WHEN 2 THEN 'MIERCOLES' WHEN 3 THEN 'JUEVES'
      WHEN 4 THEN 'VIERNES' WHEN 5 THEN 'SABADO' ELSE 'DOMINGO' END;
    IF NOT EXISTS (SELECT 1 FROM dbo.medicoshora_variable h
                    WHERE h.codigo = @codigo_med AND LTRIM(RTRIM(h.dia)) = @dia AND LTRIM(RTRIM(h.inicio)) = @hora)
      BEGIN SELECT @resultado='HORARIO_NO_DEFINIDO', @mensaje='La hora no es un turno definido del médico ese día'; RETURN; END
  END

  -- ---- 6. Choque con una cita vigente del mismo médico, fecha y hora ----
  IF EXISTS (SELECT 1 FROM dbo.citas01 c WHERE c.codigo_Med = @codigo_med AND c.fecha_cons = @f AND c.hora = @hora AND c.estado = 2)
    BEGIN SELECT @resultado='TURNO_OCUPADO', @mensaje='Ese turno ya está ocupado en SaludSystem12'; RETURN; END

  -- ---- 7. El mismo paciente no puede tener dos citas el mismo día con el mismo médico ----
  IF EXISTS (SELECT 1 FROM dbo.citas01 c WHERE c.codigo = @documento AND c.codigo_Med = @codigo_med AND c.fecha_cons = @f AND c.estado = 2)
    BEGIN SELECT @resultado='CITA_DUPLICADA', @mensaje='El paciente ya tiene cita ese día con ese médico'; RETURN; END

  IF @simular = 1
  BEGIN
    SELECT @resultado='SIMULADA', @mensaje='Validaciones correctas; no se insertó nada (@simular=1)';
    RETURN;
  END

  -- ---- 8. Inserción atómica ----
  BEGIN TRAN;
    -- Vuelve a comprobar el turno ya con el candado, y toma el consecutivo.
    IF EXISTS (SELECT 1 FROM dbo.citas01 WITH (UPDLOCK, HOLDLOCK) WHERE codigo_Med = @codigo_med AND fecha_cons = @f AND hora = @hora AND estado = 2)
    BEGIN ROLLBACK; SELECT @resultado='TURNO_OCUPADO', @mensaje='Ese turno acaba de ser ocupado'; RETURN; END

    SELECT @numero = ISNULL(MAX(numero), 0) + 1 FROM dbo.citas01 WITH (UPDLOCK, HOLDLOCK);

    INSERT INTO dbo.citas01
      (estado, numero, codigo_Med, medico, tipo_c, codigo, paciente, cod_proc, fecha_cons, hora,
       admin, convenio, sexo, edad, telefono, nro_aut, usuario)
    VALUES
      (2, @numero, @codigo_med, '', @tipo_doc, @documento, @nombre, @cod_proc, @f, @hora,
       @admin, CASE WHEN @primera_vez = 1 THEN '1- PRIMERA VEZ' ELSE '2- CONTROL' END, @sexo, @edad, @tel, @nro_aut, @usuario);

    DECLARE @idweb INT = SCOPE_IDENTITY();

    -- Sin restricción única en `numero`: si por una carrera con el cliente de SaludSystem12 quedó repetido, se deshace.
    IF (SELECT COUNT(*) FROM dbo.citas01 WHERE numero = @numero) <> 1
    BEGIN ROLLBACK; SELECT @resultado='NUMERO_DUPLICADO', @numero=NULL, @mensaje='Consecutivo en conflicto; reintentar'; RETURN; END

    INSERT INTO dbo.salutis_cita_log (id_salutis, numero, idweb, codigo_med, fecha_cons, hora)
    VALUES (@id_salutis, @numero, @idweb, @codigo_med, @f, @hora);
  COMMIT;

  SELECT @resultado='CREADA', @mensaje='Cita registrada en citas01';
END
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
