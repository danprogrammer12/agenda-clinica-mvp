// Prueba de conexión con los proveedores. Uso (con las variables del entorno cargadas): npm run probe:providers
//
// SOLO LECTURA: consulta la cuenta de cada proveedor configurado para comprobar que las credenciales sirven. NO envía
// mensajes, no crea nada y no cuesta. Es el primer paso de la activación (docs/INTEGRACIONES.md): hasta que esta
// prueba pase contra el proveedor REAL, la integración figura como «implementada, sin probar».
import { pathToFileURL } from 'node:url';
import { config } from '../../config.js';
import { channelConfigured } from './providers.js';

const TIMEOUT_MS = 10_000;

async function get(url, headers) {
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(TIMEOUT_MS) });
    return { status: res.status, data: await res.json().catch(() => null) };
  } catch (err) {
    return { status: 0, error: err.name === 'TimeoutError' ? 'tiempo agotado' : 'sin conexión' };
  }
}

const verdict = (r, ok) => (r.status === 0 ? { ok: false, detail: `no se pudo conectar (${r.error})` } : ok(r));

export async function probeWhatsApp() {
  const w = config.whatsapp;
  if (!channelConfigured('WHATSAPP')) return { provider: 'WhatsApp (Meta)', configured: false };
  const r = await get(`${w.apiBase}/${w.apiVersion}/${w.phoneNumberId}?fields=display_phone_number,verified_name,quality_rating`, { Authorization: `Bearer ${w.accessToken}` });
  return {
    provider: 'WhatsApp (Meta)', configured: true,
    ...verdict(r, (x) => (x.status === 200
      ? { ok: true, detail: `número ${x.data?.display_phone_number ?? '?'} · nombre verificado: ${x.data?.verified_name ?? '?'} · calidad: ${x.data?.quality_rating ?? '?'}` }
      : { ok: false, detail: `HTTP ${x.status}: ${x.data?.error?.message ?? 'credenciales o id del número incorrectos'}` })),
    pending: [
      !w.otpTemplate && 'WHATSAPP_OTP_TEMPLATE (plantilla de autenticación aprobada)',
      !w.appSecret && 'WHATSAPP_APP_SECRET (firma de los webhooks)',
      !w.verifyToken && 'WHATSAPP_VERIFY_TOKEN (suscripción del webhook)',
    ].filter(Boolean),
  };
}

export async function probeTwilio() {
  const t = config.twilio;
  if (!channelConfigured('SMS')) return { provider: 'SMS (Twilio)', configured: false };
  const r = await get(`${t.apiBase}/2010-04-01/Accounts/${encodeURIComponent(t.accountSid)}.json`, {
    Authorization: `Basic ${Buffer.from(`${t.accountSid}:${t.authToken}`).toString('base64')}`,
  });
  return {
    provider: 'SMS (Twilio)', configured: true,
    ...verdict(r, (x) => (x.status === 200 && x.data?.status === 'active'
      ? { ok: true, detail: `cuenta ${x.data.friendly_name ?? x.data.sid} activa` }
      : { ok: false, detail: `HTTP ${x.status}${x.data?.status ? ` · estado de la cuenta: ${x.data.status}` : ''}` })),
    pending: [!config.publicBaseUrl && 'PUBLIC_BASE_URL (necesaria para validar la firma de los webhooks)'].filter(Boolean),
  };
}

export async function probeResend() {
  const r = config.resend;
  if (!channelConfigured('EMAIL')) return { provider: 'Correo (Resend)', configured: false };
  const domain = (r.from.match(/@([^>\s]+)/) ?? [])[1];
  const res = await get(`${r.apiBase}/domains`, { Authorization: `Bearer ${r.apiKey}` });
  return {
    provider: 'Correo (Resend)', configured: true,
    ...verdict(res, (x) => {
      if (x.status === 401 || x.status === 403) return { ok: false, detail: 'la clave no puede listar dominios (¿clave de solo envío?): no se pudo comprobar el dominio' };
      if (x.status !== 200) return { ok: false, detail: `HTTP ${x.status}` };
      const found = (x.data?.data ?? []).find((d) => d.name === domain);
      return found?.status === 'verified'
        ? { ok: true, detail: `dominio ${domain} verificado` }
        : { ok: false, detail: `el dominio del remitente (${domain}) ${found ? `está en estado «${found.status}»` : 'no aparece en la cuenta'}: verifique SPF, DKIM y DMARC` };
    }),
    pending: [!r.webhookSecret && 'RESEND_WEBHOOK_SECRET (firma de los webhooks)'].filter(Boolean),
  };
}

export const probeAll = () => Promise.all([probeWhatsApp(), probeTwilio(), probeResend()]);

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) {
  const { pool } = await import('../../db/pool.js');
  const results = await probeAll();
  for (const r of results) {
    if (!r.configured) { console.log(`– ${r.provider}: sin credenciales (no configurado)`); continue; }
    console.log(`${r.ok ? '✔' : '✖'} ${r.provider}: ${r.detail}`);
    for (const p of r.pending ?? []) console.log(`    falta: ${p}`);
  }
  console.log('\nLa prueba es de solo lectura: no se envió ningún mensaje. Pasar esta prueba NO prueba el envío ni los webhooks:');
  console.log('siga el procedimiento de activación de docs/INTEGRACIONES.md.');
  process.exitCode = results.some((r) => r.configured && !r.ok) ? 1 : 0;
  await pool.end();
}
