-- =====================================================================
-- SALUTIS — 014 · Endurecimiento de permisos en Supabase
-- Hallazgo (2026-11-18, al migrar el proyecto Supabase de staging): la tabla agent_usage (011) quedó con RLS activo pero conservó
-- los permisos TRUNCATE, TRIGGER y REFERENCES de los roles `anon` y `authenticated` (el RLS no gobierna TRUNCATE).
-- Corrección: se retiran los permisos de esas tablas y se cambian los permisos por omisión del esquema para que las tablas
-- futuras nazcan sin acceso para esos roles. En un PostgreSQL sin esos roles (desarrollo local) no hace nada.
-- =====================================================================
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM pg_roles WHERE rolname = 'anon') THEN
    EXECUTE 'REVOKE ALL ON ALL TABLES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL SEQUENCES IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'REVOKE ALL ON ALL FUNCTIONS IN SCHEMA public FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON TABLES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON SEQUENCES FROM anon, authenticated';
    EXECUTE 'ALTER DEFAULT PRIVILEGES IN SCHEMA public REVOKE ALL ON FUNCTIONS FROM anon, authenticated';
  END IF;
END $$;
