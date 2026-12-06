# Conector Salutis (solo lectura)

Probado con SQL Server y el instalador: **no**. Probar primero en el servidor con una persona presente.

1. Requisitos: Windows Server 2016 o posterior, Node 22, SQL Server 2016 SP1 o posterior.
2. Ejecutar `server/sql/saludsystem12/00_solo_lectura.sql` con una clave propia.
3. En Salutis → SaludSystem12: «Generar llave» y poner el código de agenda de cada profesional.
4. Copiar esta carpeta a `C:\SalutisConector` y ejecutar `npm install --omit=dev`.
5. PowerShell como administrador: `powershell -ExecutionPolicy Bypass -File .\instalar.ps1`.
6. Abrir en el servidor la dirección que muestra (cambia en cada reinicio; queda en `datos\panel.txt`), probar y guardar.

Turnos reales (D36): ejecutar además `server/sql/saludsystem12/04_sp_salutis_agenda.sql` (solo lectura; no tiene clave que cambiar) y reiniciar el conector si se actualizaron sus archivos.

Las claves se cifran con Windows (DPAPI del equipo): un administrador de ese servidor puede descifrarlas.
Para detenerlo: anular la llave en Salutis o `Stop-ScheduledTask 'Conector Salutis'`.

Conector en un PC con sesión de usuario (sin administrador): `connector/iniciar-con-mi-sesion.ps1` (`-Quitar` para retirarlo).
