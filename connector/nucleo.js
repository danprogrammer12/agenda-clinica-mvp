// Lógica del conector (sin dependencias, para poder probarla): configuración, cifrado, sincronización y pantalla local.
import { spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const SECRETS = ['clave', 'llave'];

/** Cifrado de Windows (DPAPI, de este equipo). El dato viaja por la entrada estándar, nunca en la línea de órdenes. */
function dpapi(op, text) {
  const input = op === 'Protect' ? Buffer.from(text, 'utf8').toString('base64') : text;
  const script = `Add-Type -AssemblyName System.Security; $b=[Convert]::FromBase64String([Console]::In.ReadToEnd().Trim());`
    + `[Convert]::ToBase64String([Security.Cryptography.ProtectedData]::${op}($b,$null,'LocalMachine'))`;
  const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', script], { input, encoding: 'utf8' });
  if (r.status !== 0) throw new Error('No se pudo cifrar o descifrar con Windows');
  return op === 'Protect' ? r.stdout.trim() : Buffer.from(r.stdout.trim(), 'base64').toString('utf8');
}
export const windowsCrypto = { protect: (t) => dpapi('Protect', t), unprotect: (t) => dpapi('Unprotect', t) };

export function createStore(file, cipher = windowsCrypto) {
  return {
    load() {
      if (!fs.existsSync(file)) return null;
      const c = JSON.parse(fs.readFileSync(file, 'utf8'));
      for (const k of SECRETS) c[k] = cipher.unprotect(c[k]);
      return c;
    },
    save(c) {
      const out = { ...c };
      for (const k of SECRETS) out[k] = cipher.protect(c[k]);
      fs.mkdirSync(path.dirname(file), { recursive: true });
      fs.writeFileSync(file, JSON.stringify(out, null, 2));
    },
  };
}

/** Valida lo escrito en la pantalla. Un secreto en blanco conserva el guardado, salvo que cambie su destino. */
export function mergeConfig(input, saved) {
  const t = (k) => String(input[k] ?? '').trim();
  const c = {
    servidor: t('servidor'), puerto: Number(t('puerto') || 1433), base: t('base') || 'SDIVINA', usuario: t('usuario'),
    certificadoPropio: Boolean(input.certificadoPropio), url: t('url').replace(/\/+$/, ''), cada: Math.min(Math.max(Number(t('cada')) || 120, 30), 3600),
    clave: String(input.clave ?? ''), llave: t('llave'),
  };
  if (!c.servidor || !c.usuario || !c.url) throw new Error('Complete servidor SQL, usuario y dirección de Salutis');
  const url = new URL(c.url);
  if (url.protocol !== 'https:' && !['127.0.0.1', 'localhost'].includes(url.hostname)) throw new Error('La dirección de Salutis debe empezar por https://');
  // Nunca se envía un secreto guardado a un destino distinto del que se escribió con él.
  if (!c.clave && saved && saved.servidor === c.servidor && saved.puerto === c.puerto) c.clave = saved.clave;
  if (!c.llave && saved && saved.url === c.url) c.llave = saved.llave;
  if (!c.clave || !c.llave) throw new Error('Escriba la clave de SQL y la llave del conector');
  return c;
}

export function createSalutis(c, fetchImpl = fetch) {
  const call = async (route, body) => {
    const res = await fetchImpl(`${c.url}/api/connector${route}`, {
      method: body ? 'POST' : 'GET', redirect: 'error', signal: AbortSignal.timeout(30_000),
      headers: { Authorization: `Bearer ${c.llave}`, 'Content-Type': 'application/json' }, body: body ? JSON.stringify(body) : undefined,
    });
    const data = await res.json().catch(() => ({}));
    if (!res.ok) throw new Error(`Salutis respondió ${res.status}: ${data.error ?? 'sin detalle'}`);
    return data;
  };
  return {
    config: () => call('/config'), busy: (slots) => call('/busy', { slots }), agenda: (turnos) => call('/agenda', { turnos }),
    outbox: () => call('/outbox'), outboxResult: (results) => call('/outbox/result', { results }),
  };
}

/** 2812: el procedimiento no existe todavía. 229: existe pero falta el permiso. */
export const agendaNotInstalled = (err) => [2812, 229].includes(err?.number);

/**
 * Turnos definidos: es opcional y nunca interrumpe el envío de los ocupados. Una lista vacía no se envía.
 * `readAgenda` devuelve null si el procedimiento aún no está instalado.
 */
async function syncAgenda({ salutis, readAgenda, codigos }) {
  if (!readAgenda) return {};
  try {
    const turnos = await readAgenda({ codigos });
    if (!turnos?.length) return { agenda: null };
    return { agenda: (await salutis.agenda(turnos)).saved };
  } catch (err) {
    return { agenda: null, agendaError: err.message };
  }
}

/**
 * Cola de salida en SIMULACIÓN: pide a Salutis las citas confirmadas, las valida con sp_salutis_crear_cita (@simular=1, nunca escribe)
 * y devuelve el resultado. Opcional y aislada: un fallo aquí no interrumpe el envío de los turnos ocupados.
 * `simulate(jobs)` devuelve [{ id, startAt, professionalId, resultado, mensaje }].
 */
export async function syncOutbox({ salutis, simulate }) {
  if (!simulate) return {};
  try {
    const { mode, jobs } = await salutis.outbox();
    if (mode !== 'SIMULAR' || !jobs.length) return { simuladas: 0 };
    const results = await simulate(jobs);
    await salutis.outboxResult(results);
    return { simuladas: results.length };
  } catch (err) {
    return { simuladas: null, simulacionError: agendaNotInstalled(err) ? 'falta instalar 01_sp_salutis_crear_cita.sql o dar permiso EXECUTE a salutis_puente' : err.message };
  }
}

/** Una vuelta: códigos desde Salutis → turnos desde SQL → entrega. Si algo falla, no se envía nada (no se borra por error). */
export async function syncOnce({ salutis, readSlots, readAgenda, simulate }) {
  const { codigos, desde, hasta } = await salutis.config();
  if (!codigos.length) return { codigos: 0, fetched: 0 };
  const slots = await readSlots({ codigos, desde, hasta });
  const r = await salutis.busy(slots);
  return { codigos: codigos.length, fetched: r.fetched, ...await syncAgenda({ salutis, readAgenda, codigos }), ...await syncOutbox({ salutis, simulate }) };
}

const page = (k, c, status) => {
  const v = (name, extra = '') => String(c?.[name] ?? extra).replace(/[&<>"]/g, (x) => `&#${x.charCodeAt(0)};`);
  const field = (name, label, value, type = 'text') => `<label>${label}<input name="${name}" type="${type}" value="${value}" autocomplete="off"></label>`;
  return `<!doctype html><html lang="es"><meta charset="utf-8"><title>Conector Salutis</title>
<style>body{font:15px system-ui;max-width:520px;margin:24px auto;padding:0 12px}label{display:block;margin:10px 0}input:not([type=checkbox]){display:block;width:100%;padding:6px}button{padding:8px 14px;margin-right:8px}pre{white-space:pre-wrap;background:#f2f4f7;padding:10px}</style>
<h1>Conector Salutis</h1><p>Solo lectura: copia a Salutis hora, profesional y número de las citas, y los turnos definidos. De los pacientes, solo nombre, documento, teléfono y convenio de las citas programadas, para el calendario del personal. También puede SIMULAR (sin escribir) el registro de citas confirmadas en Salutis.</p>
<form id="f">${field('servidor', 'Servidor SQL (ej. localhost o localhost\\NOMBRE)', v('servidor', 'localhost'))}
${field('puerto', 'Puerto (se ignora con instancia con nombre)', v('puerto', 1433))}${field('base', 'Base de datos', v('base', 'SDIVINA'))}
${field('usuario', 'Usuario SQL', v('usuario', 'salutis_puente'))}${field('clave', `Clave SQL${c ? ' (en blanco: se conserva)' : ''}`, '', 'password')}
<label><input type="checkbox" name="certificadoPropio" ${c?.certificadoPropio ? 'checked' : ''}> El SQL Server usa un certificado propio</label>
${field('url', 'Dirección de Salutis', v('url', 'https://agenda-clinica-mvp.vercel.app'))}${field('llave', `Llave del conector${c ? ' (en blanco: se conserva)' : ''}`, '', 'password')}
${field('cada', 'Actualizar cada (segundos)', v('cada', 120))}
<button value="probar">Probar conexión</button><button value="guardar">Guardar y activar</button></form>
<pre id="r">${status.replace(/[&<]/g, (x) => `&#${x.charCodeAt(0)};`)}</pre>
<script>document.getElementById('f').onsubmit=async e=>{e.preventDefault();const f=e.target,d=Object.fromEntries(new FormData(f));
const r=document.getElementById('r');r.textContent='Un momento…';
const res=await fetch('/'+e.submitter.value+'?k=${k}',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(d)});r.textContent=(await res.json()).mensaje}</script></html>`;
};

/** Pantalla local. Escucha solo en 127.0.0.1, exige la clave de la dirección y rechaza otros nombres de host y orígenes. */
export function createPanel({ key, port, store, status, onTest, onSave }) {
  return http.createServer(async (req, res) => {
    const url = new URL(req.url, 'http://x');
    const hosts = [`127.0.0.1:${port()}`, `localhost:${port()}`];
    const given = Buffer.from(url.searchParams.get('k') ?? '');
    const allowed = hosts.includes(req.headers.host) && given.length === key.length && crypto.timingSafeEqual(given, Buffer.from(key))
      && (!req.headers.origin || hosts.includes(req.headers.origin.replace(/^http:\/\//, '')));
    const send = (code, body, type = 'application/json') => {
      res.writeHead(code, { 'Content-Type': `${type}; charset=utf-8`, 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer', 'X-Frame-Options': 'DENY' });
      res.end(typeof body === 'string' ? body : JSON.stringify(body));
    };
    if (!allowed) return send(403, { mensaje: 'No autorizado' });
    try {
      if (req.method === 'GET' && url.pathname === '/') return send(200, page(key, store.load(), status()), 'text/html');
      if (req.method !== 'POST' || !['/probar', '/guardar'].includes(url.pathname) || req.headers['content-type'] !== 'application/json') return send(404, { mensaje: 'No existe' });
      let raw = '';
      for await (const chunk of req) { raw += chunk; if (raw.length > 10_000) throw new Error('Datos demasiado grandes'); }
      const config = mergeConfig(JSON.parse(raw), store.load());
      return send(200, { mensaje: await (url.pathname === '/probar' ? onTest(config) : onSave(config)) });
    } catch (err) {
      return send(200, { mensaje: `Error: ${err.message}` });
    }
  });
}
