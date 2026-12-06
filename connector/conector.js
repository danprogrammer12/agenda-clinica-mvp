// Conector de Salutis para el equipo de la clínica. Uso: npm start   (abre la pantalla con la dirección de panel.txt)
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import sql from 'mssql';
import { agendaNotInstalled, createPanel, createSalutis, createStore, syncOnce } from './nucleo.js';

const dir = path.join(path.dirname(fileURLToPath(import.meta.url)), 'datos');
const PORT = Number(process.env.CONECTOR_PUERTO || 4780);
const store = createStore(path.join(dir, 'config.json'));
let lastStatus = 'Sin configurar.';
let timer;

async function withSql(c, work) {
  const [server, instanceName] = c.servidor.split('\\');
  const pool = new sql.ConnectionPool({
    server, ...(instanceName ? {} : { port: c.puerto }), database: c.base, user: c.usuario, password: c.clave,
    options: { instanceName, encrypt: true, trustServerCertificate: c.certificadoPropio },
    connectionTimeout: 10_000, requestTimeout: 30_000,
  });
  await pool.connect();
  try { return await work(pool); } finally { await pool.close(); }
}

const reader = (c) => ({ codigos, desde, hasta }) => withSql(c, async (pool) => {
  const run = (proc) => pool.request()
    .input('codigos', sql.VarChar(500), codigos.join(',')).input('desde', sql.Char(8), desde).input('hasta', sql.Char(8), hasta)
    .execute(proc);
  // Con 05_sp_salutis_citas_paciente.sql instalado llegan también nombre, documento, teléfono y convenio; si no, solo el turno.
  let r;
  try { r = await run('dbo.sp_salutis_citas_paciente'); } catch (err) {
    if (!agendaNotInstalled(err)) throw err;
    r = await run('dbo.sp_salutis_turnos_ocupados');
  }
  const text = (v) => String(v ?? '').trim();
  // Las horas mal escritas en citas01 se descartan: una sola invalidaría todo el envío.
  return r.recordset.map((x) => ({
    numero: String(x.numero), codigoMed: String(x.codigo_med).trim(), fecha: String(x.fecha), hora: String(x.hora).trim(),
    horaFin: x.hora_fin ? String(x.hora_fin).trim() : null,
    ...(x.paciente === undefined ? {} : {
      paciente: { nombre: text(x.paciente), tipoDoc: text(x.tipo_doc), documento: text(x.documento), telefono: text(x.telefono), admin: text(x.admin), tipoCita: text(x.tipo_cita) },
    }),
  })).filter((x) => /^([01]\d|2[0-3]):[0-5]\d$/.test(x.hora));
});

// Simulación del registro de citas: SIEMPRE con @simular = 1 (esta versión del conector nunca escribe en citas01).
// Si el procedimiento no está instalado o falta el permiso, el error sube y la vuelta lo informa.
const simulator = (c) => (jobs) => withSql(c, async (pool) => {
  const out = [];
  for (const j of jobs) {
    const base = { id: j.id, startAt: j.startAt, professionalId: j.professionalId };
    try {
      const r = await pool.request()
        .input('id_salutis', sql.VarChar(40), j.idSalutis).input('codigo_med', sql.VarChar(20), j.codigoMed).input('cod_proc', sql.VarChar(20), j.codProc)
        .input('fecha', sql.Char(8), j.fecha).input('hora', sql.Char(5), j.hora).input('tipo_doc', sql.Char(2), j.tipoDoc)
        .input('documento', sql.VarChar(16), j.documento).input('admin', sql.VarChar(10), j.admin).input('primera_vez', sql.Bit, j.primeraVez ? 1 : 0)
        .input('usuario', sql.VarChar(50), j.usuario).input('nro_aut', sql.VarChar(30), j.nroAut)
        .input('simular', sql.Bit, 1)
        .output('resultado', sql.VarChar(30)).output('numero', sql.Numeric(18, 0)).output('mensaje', sql.VarChar(200))
        .execute('dbo.sp_salutis_crear_cita');
      out.push({ ...base, resultado: String(r.output.resultado ?? 'SIN_RESULTADO'), mensaje: String(r.output.mensaje ?? '').slice(0, 200) });
    } catch (err) {
      if (agendaNotInstalled(err)) throw err;
      out.push({ ...base, resultado: 'ERROR_SQL', mensaje: String(err.message).slice(0, 200) });
    }
  }
  return out;
});

// Turnos definidos por agenda. null: el procedimiento (04_sp_salutis_agenda.sql) aún no está instalado.
const agendaReader = (c) => ({ codigos }) => withSql(c, async (pool) => {
  try {
    const r = await pool.request().input('codigos', sql.VarChar(8000), codigos.join(',')).execute('dbo.sp_salutis_agenda');
    const text = (v) => String(v ?? '').trim();
    return r.recordset.map((x) => ({ codigo: text(x.codigo), dia: text(x.dia), inicio: text(x.inicio), fin: text(x.fin) }))
      .filter((x) => x.codigo && x.dia && x.inicio && x.fin);
  } catch (err) {
    if (agendaNotInstalled(err)) return null;
    throw err;
  }
});

async function test(c) {
  const lines = [];
  try { await reader(c)({ codigos: ['0'], desde: '20000101', hasta: '20000101' }); lines.push('✔ SQL Server'); } catch (e) { lines.push(`✖ SQL Server: ${e.message}`); }
  try { lines.push(await agendaReader(c)({ codigos: ['0'] }) ? '✔ Turnos definidos' : '— Turnos definidos: falta instalar 04_sp_salutis_agenda.sql'); } catch (e) { lines.push(`✖ Turnos definidos: ${e.message}`); }
  try { const r = await createSalutis(c).config(); lines.push(`✔ Salutis (${r.codigos.length} códigos de agenda registrados)`); } catch (e) { lines.push(`✖ Salutis: ${e.message}`); }
  return lines.join('\n');
}

async function loop() {
  clearTimeout(timer);
  const c = store.load();
  if (!c) return;
  try {
    const r = await syncOnce({ salutis: createSalutis(c), readSlots: reader(c), readAgenda: agendaReader(c), simulate: simulator(c) });
    lastStatus = r.codigos ? `${new Date().toLocaleString('es-CO')}: ${r.fetched} turnos enviados.` : 'Sin códigos de agenda en Salutis (panel → SaludSystem12).';
    if (r.agenda != null) lastStatus += ` ${r.agenda} turnos de agenda guardados.`;
    if (r.simuladas) lastStatus += ` ${r.simuladas} citas simuladas.`;
    if (r.simulacionError) lastStatus += ` Simulación de citas sin hacer: ${r.simulacionError}`;
    if (r.agendaError) lastStatus += ` Turnos de agenda sin enviar: ${r.agendaError}`;
  } catch (e) {
    lastStatus = `${new Date().toLocaleString('es-CO')}: error: ${e.message}`;
  }
  console.log(lastStatus);
  clearTimeout(timer);
  timer = setTimeout(loop, c.cada * 1000);
}

const key = crypto.randomBytes(24).toString('hex');
createPanel({
  key, port: () => PORT, store, status: () => lastStatus, onTest: test,
  onSave: async (c) => { store.save(c); await loop(); return `Guardado.\n${lastStatus}`; },
}).listen(PORT, '127.0.0.1', () => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'panel.txt'), `http://127.0.0.1:${PORT}/?k=${key}\n`);
  console.log(`Pantalla de configuración: abra la dirección guardada en ${path.join(dir, 'panel.txt')}`);
  loop().catch((e) => console.error(e.message));
});
