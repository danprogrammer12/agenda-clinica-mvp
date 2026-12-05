/** Qué falta para que el puente pueda registrar citas. Solo lecturas, en Salutis y en SaludSystem12. */
export async function bridgeChecks({ query, client, configured, settings }) {
  const count = async (sql) => (await query(sql)).rows[0].n;
  const checks = [{ ok: configured, texto: 'Variables SALUDSYSTEM_SQL_* configuradas' }];
  if (configured) {
    try {
      // Un código inexistente: prueba conexión y permiso de ejecución sin traer datos.
      await client.turnosOcupados({ codigos: ['0'], desde: '20000101', hasta: '20000101' });
      checks.push({ ok: true, texto: 'Conexión con SQL Server y procedimiento de lectura' });
    } catch (err) {
      checks.push({ ok: false, texto: `Conexión con SQL Server: ${err.message}` });
    }
  }
  const sinCodigo = await count(`SELECT count(*)::int n FROM professionals p WHERE p.active AND NOT EXISTS
    (SELECT 1 FROM professional_external_codes c WHERE c.professional_id = p.id AND c.active AND c.is_primary)`);
  const sinCups = await count('SELECT count(*)::int n FROM specialties WHERE active AND saludsystem_cups_first IS NULL');
  const eps = await count('SELECT count(*)::int n FROM payers WHERE active AND NOT manual_review');
  checks.push(
    { ok: sinCodigo === 0, texto: `Profesionales activos sin código principal: ${sinCodigo}` },
    { ok: sinCups === 0, texto: `Servicios activos sin CUPS de primera vez: ${sinCups}` },
    { ok: eps > 0, texto: `EPS activas que se envían automáticamente: ${eps}` },
    { ok: settings.enabled, texto: 'Puente activado (ajuste saludsystem_sync.enabled)' },
  );
  return checks;
}
