-- =====================================================================
-- SALUTIS — 012 · D22: la columna del nivel de verificación no cabía el valor WHATSAPP_OTRO_TELEFONO (22 caracteres)
-- Error latente de la migración 007: el valor estaba permitido por el CHECK pero nunca se había insertado.
-- =====================================================================
ALTER TABLE appointments ALTER COLUMN verification TYPE VARCHAR(30);
