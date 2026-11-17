import crypto from 'node:crypto';
import { config } from '../../config.js';
import { query, withTransaction } from '../../db/pool.js';
import { badRequest, HttpError } from '../../lib/errors.js';
import { audit } from '../audit/audit.service.js';
import { maskPhone, otpChannels, sendOtp, toE164 } from '../integrations/otp-channels.js';

/**
 * Verificación del teléfono con un código de un solo uso (OTP).
 *
 * Qué demuestra: que quien llena el formulario recibe mensajes en ese teléfono.
 * Qué NO demuestra: que sea el titular del documento. Por eso la solicitud solo se atribuye al
 * paciente (cupo y autorización) cuando el teléfono verificado es el que ya tenía registrado,
 * o cuando el paciente es nuevo (ver appointments.service.js).
 *
 * - El código (6 dígitos) se guarda como HMAC-SHA256 con una clave derivada de JWT_SECRET.
 * - Vence en OTP_TTL_MINUTES; tras OTP_MAX_ATTEMPTS errores queda bloqueado.
 * - Un código pedido de nuevo reemplaza al anterior; hay espera mínima entre reenvíos y topes
 *   por documento y por teléfono (en la base de datos, válidos aunque haya varias instancias).
 * - Al verificarse entrega un comprobante de un solo uso que se consume al crear la solicitud.
 */
const KEY = Buffer.from(crypto.hkdfSync('sha256', config.jwtSecret, 'salutis-otp', 'codigo-v1', 32));
const codeHash = (publicId, code) => crypto.createHmac('sha256', KEY).update(`${publicId}:${code}`).digest('hex');
export const tokenHash = (token) => crypto.createHash('sha256').update(token).digest('hex');

const CHANNEL_LABEL = { WHATSAPP: 'WhatsApp', SMS: 'mensaje de texto (SMS)' };

export function verificationStatus() {
  return { mode: config.portalVerification, channels: otpChannels() };
}

function phoneOrFail(phone) {
  const e164 = toE164(phone);
  if (!e164) {
    throw badRequest('Datos inválidos', [{
      field: 'phone', message: 'Para recibir el código escriba un celular colombiano (10 dígitos) o el número con indicativo, por ejemplo +57…',
    }]);
  }
  return e164;
}

/** Pasos 1–3: genera el código, lo guarda protegido y lo envía por el canal elegido. */
export async function startVerification(req, { documentType, documentNumber, phone, channel }) {
  const to = phoneOrFail(phone);
  const fail = async (status, message, motivo, extra) => {
    await audit(req, { action: 'OTP_SOLICITAR', module: 'portal', entity: 'patient', result: 'FALLO', detail: { canal: channel, motivo } });
    const err = new HttpError(status, message);
    Object.assign(err, extra);
    throw err;
  };
  if (!otpChannels().includes(channel)) {
    await fail(503, `La verificación por ${CHANNEL_LABEL[channel]} todavía no está disponible. Elija otro canal o envíe la solicitud sin verificar.`, 'canal no configurado');
  }

  const o = config.otp;
  const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, '0');
  const publicId = crypto.randomBytes(16).toString('base64url');

  const limited = await withTransaction(async (db) => {
    // Serializa las solicitudes del mismo documento: los topes no se pueden saltar con peticiones simultáneas.
    await db.query('SELECT pg_advisory_xact_lock(hashtext($1))', [`otp:${documentType}:${documentNumber.toUpperCase()}`]);
    const { rows: [c] } = await db.query(
      `SELECT
         count(*) FILTER (WHERE same_doc AND created_at > now() - interval '1 hour')::int AS doc_hour,
         count(*) FILTER (WHERE same_doc)::int AS doc_day,
         count(*) FILTER (WHERE phone = $3 AND created_at > now() - interval '1 hour')::int AS phone_hour,
         max(created_at) FILTER (WHERE same_doc AND phone = $3 AND status = 'ENVIADA') AS last_sent
       FROM (SELECT *, (document_type = $1 AND upper(document_number) = upper($2)) AS same_doc
               FROM phone_verifications
              WHERE created_at > now() - interval '1 day'
                AND ((document_type = $1 AND upper(document_number) = upper($2)) OR phone = $3)) v`,
      [documentType, documentNumber, to],
    );
    if (c.last_sent) {
      const wait = Math.ceil(o.resendSeconds - (Date.now() - new Date(c.last_sent).getTime()) / 1000);
      if (wait > 0) return { status: 429, message: `Espere ${wait} segundos antes de pedir otro código.`, motivo: 'reenvío prematuro', retryAfter: wait };
    }
    if (c.doc_hour >= o.maxPerDocumentHour || c.doc_day >= o.maxPerDocumentDay || c.phone_hour >= o.maxPerPhoneHour) {
      return { status: 429, message: 'Se alcanzó el número máximo de códigos por ahora. Intente más tarde o comuníquese con la Clínica.', motivo: 'tope de códigos' };
    }
    // El código anterior del mismo documento y teléfono deja de servir.
    await db.query(
      `UPDATE phone_verifications SET status = 'REEMPLAZADA'
        WHERE document_type = $1 AND upper(document_number) = upper($2) AND phone = $3 AND status = 'ENVIADA'`,
      [documentType, documentNumber, to],
    );
    await db.query(
      `INSERT INTO phone_verifications (public_id, document_type, document_number, phone, channel, code_hash, max_attempts, expires_at, ip)
       VALUES ($1,$2,$3,$4,$5,$6,$7, now() + make_interval(mins => $8), $9)`,
      [publicId, documentType, documentNumber, to, channel, codeHash(publicId, code), o.maxAttempts, o.ttlMinutes, req.ip ?? null],
    );
    return null;
  });
  if (limited) await fail(limited.status, limited.message, limited.motivo, { retryAfter: limited.retryAfter });

  try {
    const sent = await sendOtp(channel, { to, code, ttlMinutes: o.ttlMinutes });
    const { rows: [row] } = await query(
      `UPDATE phone_verifications SET status = 'ENVIADA', provider = $2, provider_message_id = $3
        WHERE public_id = $1 RETURNING expires_at`,
      [publicId, sent.provider, sent.messageId],
    );
    await audit(req, { action: 'OTP_SOLICITAR', module: 'portal', entity: 'patient', detail: { canal: channel, proveedor: sent.provider } });
    return {
      verificationId: publicId,
      channel,
      sentTo: maskPhone(to),
      expiresAt: row.expires_at,
      maxAttempts: o.maxAttempts,
      resendAfterSeconds: o.resendSeconds,
    };
  } catch (err) {
    // El proveedor no aceptó el mensaje: queda registrado como NO enviado y el paciente lo sabe.
    await query(
      "UPDATE phone_verifications SET status = 'NO_ENVIADA', provider = $2, send_error = left($3, 200) WHERE public_id = $1",
      [publicId, err.provider ?? null, err.message],
    );
    return fail(502, 'No pudimos enviar el código. Intente de nuevo en unos minutos o elija otro canal.', `proveedor: ${String(err.message).slice(0, 80)}`);
  }
}

/** Pasos 4–5: valida el código (vigencia, intentos, un solo uso) y entrega el comprobante. */
export async function checkVerification(req, { verificationId, code }) {
  const outcome = await withTransaction(async (db) => {
    const { rows: [v] } = await db.query(
      `SELECT id, public_id, code_hash, status, attempts, max_attempts, expires_at <= now() AS expired
         FROM phone_verifications WHERE public_id = $1 FOR UPDATE`,
      [verificationId],
    );
    if (!v) return { status: 404, message: 'El código no es válido. Solicite uno nuevo.', motivo: 'inexistente' };
    if (v.status === 'VERIFICADA' || v.status === 'USADA') return { id: v.id, status: 409, message: 'Este código ya fue utilizado. Solicite uno nuevo.', motivo: 'reutilizado' };
    if (v.status === 'BLOQUEADA') return { id: v.id, status: 429, message: 'Superó el número de intentos. Solicite un código nuevo.', motivo: 'bloqueado' };
    if (v.status === 'REEMPLAZADA') return { id: v.id, status: 410, message: 'Ese código fue reemplazado: use el último que recibió.', motivo: 'reemplazado' };
    if (v.status !== 'ENVIADA') return { id: v.id, status: 410, message: 'Ese código no fue enviado. Solicite uno nuevo.', motivo: 'no enviado' };
    if (v.expired) return { id: v.id, status: 410, message: 'El código venció. Solicite uno nuevo.', motivo: 'vencido' };

    const ok = crypto.timingSafeEqual(Buffer.from(codeHash(v.public_id, code)), Buffer.from(v.code_hash));
    if (!ok) {
      const attempts = v.attempts + 1;
      const blocked = attempts >= v.max_attempts;
      await db.query('UPDATE phone_verifications SET attempts = $2, status = $3 WHERE id = $1', [v.id, attempts, blocked ? 'BLOQUEADA' : 'ENVIADA']);
      return blocked
        ? { id: v.id, status: 429, message: 'Superó el número de intentos. Solicite un código nuevo.', motivo: 'intentos agotados' }
        : { id: v.id, status: 400, message: `Código incorrecto. Le quedan ${v.max_attempts - attempts} intentos.`, motivo: 'código incorrecto' };
    }

    const token = crypto.randomBytes(32).toString('base64url');
    const { rows: [done] } = await db.query(
      `UPDATE phone_verifications
          SET status = 'VERIFICADA', verified_at = now(), attempts = attempts + 1,
              token_hash = $2, token_expires_at = now() + make_interval(mins => $3)
        WHERE id = $1 RETURNING token_expires_at`,
      [v.id, tokenHash(token), config.otp.tokenMinutes],
    );
    return { id: v.id, token, expiresAt: done.token_expires_at };
  });

  await audit(req, {
    action: 'OTP_VERIFICAR', module: 'portal', entity: 'phone_verification', entityId: outcome.id ?? null,
    result: outcome.token ? 'EXITO' : 'FALLO', detail: outcome.token ? null : { motivo: outcome.motivo },
  });
  if (!outcome.token) throw new HttpError(outcome.status, outcome.message);
  return { verificationToken: outcome.token, expiresAt: outcome.expiresAt };
}

/**
 * Paso 6, dentro de la transacción que crea la solicitud: valida y bloquea el comprobante.
 * Debe corresponder exactamente al documento y teléfono de la solicitud. Se marca USADA con
 * `markVerificationUsed` una vez creada la solicitud.
 */
export async function lockVerification(db, { token, documentType, documentNumber, phone }) {
  const { rows: [v] } = await db.query(
    `SELECT id, document_type, document_number, phone, channel, status, token_expires_at <= now() AS expired
       FROM phone_verifications WHERE token_hash = $1 FOR UPDATE`,
    [tokenHash(token)],
  );
  if (!v) throw badRequest('La verificación del teléfono no es válida. Verifique su teléfono de nuevo.');
  if (v.status === 'USADA') throw new HttpError(409, 'Esta verificación ya se usó para otra solicitud. Verifique su teléfono de nuevo.');
  if (v.status !== 'VERIFICADA') throw badRequest('La verificación del teléfono no es válida. Verifique su teléfono de nuevo.');
  if (v.expired) throw new HttpError(410, 'La verificación venció. Verifique su teléfono de nuevo.');
  const matches = v.document_type === documentType
    && v.document_number.toUpperCase() === documentNumber.toUpperCase()
    && toE164(v.phone) === toE164(phone);
  if (!matches) throw badRequest('La verificación no corresponde a este documento y teléfono. Verifique de nuevo.');
  return v;
}

export async function markVerificationUsed(db, verificationId, appointmentId) {
  await db.query(
    "UPDATE phone_verifications SET status = 'USADA', used_at = now(), appointment_id = $2 WHERE id = $1",
    [verificationId, appointmentId],
  );
}
