/**
 * Cliente de SaludSystem12 (SQL Server, base SDIVINA). Solo conoce los dos procedimientos sp_salutis_* (ver server/sql/saludsystem12).
 * El resto del código depende de la INTERFAZ, no de este archivo: las pruebas usan un cliente simulado.
 *
 * Interfaz:
 *   createCita({ idSalutis, codigoMed, codProc, fecha:'yyyymmdd', hora:'HH:MM', tipoDoc, documento, admin, primeraVez, usuario, nroAut, simular })
 *       → { resultado, numero, mensaje }
 *   turnosOcupados({ codigos:[...], desde:'yyyymmdd', hasta:'yyyymmdd' }) → [{ numero, codigoMed, fecha, hora, horaFin|null }]
 *
 * Conexión (variables de entorno, solo en el equipo del puente; nunca en el repositorio):
 *   SALUDSYSTEM_SQL_SERVER, SALUDSYSTEM_SQL_DATABASE (SDIVINA), SALUDSYSTEM_SQL_USER (salutis_puente), SALUDSYSTEM_SQL_PASSWORD,
 *   SALUDSYSTEM_SQL_PORT (1433), SALUDSYSTEM_SQL_ENCRYPT (true), SALUDSYSTEM_SQL_TRUST_CERT (false).
 */
let poolPromise;

export function saludSystemConfigured(env = process.env) {
  return Boolean(env.SALUDSYSTEM_SQL_SERVER && env.SALUDSYSTEM_SQL_USER && env.SALUDSYSTEM_SQL_PASSWORD);
}

async function getPool(env = process.env) {
  if (!saludSystemConfigured(env)) throw new Error('Conexión con SaludSystem12 sin configurar (SALUDSYSTEM_SQL_*)');
  poolPromise ??= (async () => {
    const sql = (await import('mssql')).default;
    const pool = new sql.ConnectionPool({
      server: env.SALUDSYSTEM_SQL_SERVER,
      port: Number(env.SALUDSYSTEM_SQL_PORT || 1433),
      database: env.SALUDSYSTEM_SQL_DATABASE || 'SDIVINA',
      user: env.SALUDSYSTEM_SQL_USER,
      password: env.SALUDSYSTEM_SQL_PASSWORD,
      options: { encrypt: env.SALUDSYSTEM_SQL_ENCRYPT !== 'false', trustServerCertificate: env.SALUDSYSTEM_SQL_TRUST_CERT === 'true' },
      pool: { max: 3, min: 0, idleTimeoutMillis: 30_000 },
      connectionTimeout: 10_000,
      requestTimeout: 20_000,
    });
    pool.on('error', () => { poolPromise = undefined; });   // se reconecta en la siguiente llamada
    await pool.connect();
    return { sql, pool };
  })().catch((err) => { poolPromise = undefined; throw err; });
  return poolPromise;
}

export const saludSystemClient = {
  async createCita(p) {
    const { sql, pool } = await getPool();
    const r = await pool.request()
      .input('id_salutis', sql.VarChar(40), p.idSalutis)
      .input('codigo_med', sql.VarChar(20), p.codigoMed)
      .input('cod_proc', sql.VarChar(20), p.codProc)
      .input('fecha', sql.Char(8), p.fecha)
      .input('hora', sql.Char(5), p.hora)
      .input('tipo_doc', sql.Char(2), p.tipoDoc)
      .input('documento', sql.VarChar(16), p.documento)
      .input('admin', sql.VarChar(10), p.admin)
      .input('primera_vez', sql.Bit, p.primeraVez)
      .input('usuario', sql.VarChar(50), p.usuario || 'SALUTIS')
      .input('nro_aut', sql.VarChar(30), p.nroAut ?? null)
      .input('simular', sql.Bit, p.simular ? 1 : 0)
      .output('resultado', sql.VarChar(30))
      .output('numero', sql.Numeric(18, 0))
      .output('mensaje', sql.VarChar(200))
      .execute('dbo.sp_salutis_crear_cita');
    return { resultado: r.output.resultado, numero: r.output.numero == null ? null : String(r.output.numero), mensaje: r.output.mensaje };
  },

  async turnosOcupados({ codigos, desde, hasta }) {
    if (!codigos.length) return [];
    const { sql, pool } = await getPool();
    const r = await pool.request()
      .input('codigos', sql.VarChar(500), codigos.join(','))
      .input('desde', sql.Char(8), desde)
      .input('hasta', sql.Char(8), hasta)
      .execute('dbo.sp_salutis_turnos_ocupados');
    return r.recordset.map((x) => ({
      numero: String(x.numero), codigoMed: String(x.codigo_med).trim(), fecha: String(x.fecha), hora: String(x.hora).trim(),
      horaFin: x.hora_fin ? String(x.hora_fin).trim() : null,
    }));
  },

  async close() {
    if (!poolPromise) return;
    const { pool } = await poolPromise.catch(() => ({}));
    poolPromise = undefined;
    await pool?.close();
  },
};
