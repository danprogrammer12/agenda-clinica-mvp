-- Usuario de SQL Server para el puente de Salutis. Mínimo privilegio: solo puede EJECUTAR los dos procedimientos sp_salutis_*.
-- (Cadena de propiedad: los procedimientos son de dbo y las tablas también; no necesita permisos sobre las tablas.)
-- Ejecutar DESPUÉS de 01_sp_salutis_crear_cita.sql. Cambie la clave antes de ejecutar y guárdela solo en el gestor de secretos.
USE master;
IF SUSER_ID('salutis_puente') IS NULL CREATE LOGIN salutis_puente WITH PASSWORD = 'PON_AQUI_UNA_CLAVE_LARGA_Y_UNICA', CHECK_POLICY = ON, DEFAULT_DATABASE = SDIVINA;
USE SDIVINA;
IF USER_ID('salutis_puente') IS NULL CREATE USER salutis_puente FOR LOGIN salutis_puente;
GRANT EXECUTE ON dbo.sp_salutis_crear_cita TO salutis_puente;
GRANT EXECUTE ON dbo.sp_salutis_turnos_ocupados TO salutis_puente;
-- Para mover el usuario a otra máquina o restringir por IP, hágalo en el firewall de la clínica (puerto 1433 no se abre a internet).
