// Fase 3: piezas de comunicaciones sin base de datos (plantillas, reintentos, horas de silencio, firmas, eventos).
// Las firmas se calculan aquí de forma INDEPENDIENTE (con crypto) siguiendo la documentación de cada proveedor.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import crypto from 'node:crypto';

process.env.JWT_SECRET ||= 'secreto-exclusivo-de-pruebas-0123456789abcdef';
process.env.DATABASE_URL ||= 'postgresql://sin-uso@127.0.0.1:1/sin-uso';

const { escapeHtml, formatDateEs, formatTimeEs, renderEmailHtml, renderText, usedVariables } = await import('../../src/modules/communications/templates.js');
const { backoffSeconds } = await import('../../src/modules/communications/queue.service.js');
const { inQuietHours } = await import('../../src/modules/communications/settings.service.js');
const { verifyMetaSignature, verifySvixSignature, verifyTwilioSignature, svixSign } = await import('../../src/modules/communications/signatures.js');
const { metaEvents, resendEvents, twilioEvents } = await import('../../src/modules/communications/webhooks.js');

test('plantillas: sustituyen variables, no dejan huecos y no permiten saltos de línea en los valores', () => {
  assert.deepEqual(usedVariables('Hola {{code}}, {{ date }} y {{code}}'), ['code', 'date']);
  assert.equal(renderText('Cita {{code}} el {{date}}', { code: 'SOL-000001', date: 'lun 23 nov 2026' }), 'Cita SOL-000001 el lun 23 nov 2026');
  assert.throws(() => renderText('Cita {{code}} en {{site}}', { code: 'SOL-000001' }), /Faltan variables.*site/);
  assert.throws(() => renderText('{{code}}', { code: '' }), /Faltan variables/);
  assert.equal(renderText('{{site}}', { site: 'Sede\nCentro\r\nNorte' }), 'Sede Centro Norte');
});

test('correo HTML: escapa los valores y conserva párrafos', () => {
  const html = renderEmailHtml('Hola <script>alert(1)</script> & "x"\n\nSegundo párrafo\nLínea');
  assert.ok(!html.includes('<script>'));
  assert.match(html, /&lt;script&gt;/);
  assert.match(html, /<br>/);
  assert.equal((html.match(/<p style="margin:0 0 14px">/g) ?? []).length, 2);
  assert.equal(escapeHtml(`<>&"'`), '&lt;&gt;&amp;&quot;&#39;');
});

test('fechas y horas en español', () => {
  assert.equal(formatDateEs('2026-11-23'), 'lun 23 nov 2026');
  assert.equal(formatDateEs('2026-12-01'), 'mar 1 dic 2026');
  assert.equal(formatTimeEs('14:30'), '2:30 p. m.');
  assert.equal(formatTimeEs('00:05'), '12:05 a. m.');
  assert.equal(formatTimeEs('12:00'), '12:00 p. m.');
  assert.equal(formatTimeEs('09:40'), '9:40 a. m.');
});

test('reintentos: retroceso exponencial con tope de 6 horas', () => {
  assert.deepEqual([1, 2, 3, 4, 5].map((n) => backoffSeconds(n, 60)), [60, 120, 240, 480, 960]);
  assert.equal(backoffSeconds(30, 60), 6 * 3600);
});

test('horas de silencio: rangos que cruzan la medianoche y rangos normales', () => {
  const night = { start: '21:00', end: '07:00' };
  assert.equal(inQuietHours('22:00', night), true);
  assert.equal(inQuietHours('00:30', night), true);
  assert.equal(inQuietHours('06:59', night), true);
  assert.equal(inQuietHours('07:00', night), false);
  assert.equal(inQuietHours('12:00', night), false);
  assert.equal(inQuietHours('20:59', night), false);
  assert.equal(inQuietHours('13:00', { start: '12:00', end: '14:00' }), true);
  assert.equal(inQuietHours('15:00', { start: '12:00', end: '14:00' }), false);
  assert.equal(inQuietHours('10:00', { start: '08:00', end: '08:00' }), false);
});

test('firma de Meta (HMAC-SHA256 del cuerpo crudo): válida, alterada, mal formada y sin secreto', () => {
  const secret = 'secreto-de-la-app';
  const body = Buffer.from('{"object":"whatsapp_business_account","entry":[]}');
  const sig = `sha256=${crypto.createHmac('sha256', secret).update(body).digest('hex')}`;
  assert.equal(verifyMetaSignature(body, sig, secret), true);
  assert.equal(verifyMetaSignature(Buffer.from('{"object":"otro"}'), sig, secret), false, 'cuerpo alterado');
  assert.equal(verifyMetaSignature(body, sig, 'otro-secreto'), false);
  assert.equal(verifyMetaSignature(body, sig.toUpperCase(), secret), false);
  assert.equal(verifyMetaSignature(body, 'sha256=corta', secret), false);
  assert.equal(verifyMetaSignature(body, undefined, secret), false);
  assert.equal(verifyMetaSignature(body, sig, ''), false, 'sin secreto configurado nunca se acepta');
});

test('firma de Twilio (HMAC-SHA1 de la URL + parámetros ordenados): válida, alterada y sin token', () => {
  const token = 'token-de-twilio';
  const url = 'https://api.ejemplo.co/api/webhooks/twilio';
  const params = { MessageSid: 'SM123', MessageStatus: 'delivered', To: '+573001234567', AccountSid: 'AC123' };
  // Cálculo independiente, paso a paso, según la documentación: URL + (nombre + valor) en orden alfabético.
  const data = `${url}AccountSidAC123MessageSidSM123MessageStatusdeliveredTo+573001234567`;
  const sig = crypto.createHmac('sha1', token).update(data).digest('base64');
  assert.equal(verifyTwilioSignature(url, params, sig, token), true);
  assert.equal(verifyTwilioSignature(url, { ...params, MessageStatus: 'failed' }, sig, token), false);
  assert.equal(verifyTwilioSignature('https://otra.url/api/webhooks/twilio', params, sig, token), false);
  assert.equal(verifyTwilioSignature(url, params, sig, ''), false);
  assert.equal(verifyTwilioSignature(url, params, '', token), false);
});

test('firma de Resend (Svix): válida, varias firmas, alterada, vencida y sin secreto', () => {
  const secret = `whsec_${Buffer.from('clave-secreta-de-prueba-svix').toString('base64')}`;
  const body = Buffer.from('{"type":"email.delivered","data":{"email_id":"re_1"}}');
  const id = 'msg_2abc';
  const now = 1_800_000_000_000;
  const timestamp = String(Math.floor(now / 1000));
  // Cálculo independiente: base64(HMAC-SHA256(clave decodificada, id.timestamp.cuerpo)).
  const key = Buffer.from('clave-secreta-de-prueba-svix');
  const expected = crypto.createHmac('sha256', key).update(`${id}.${timestamp}.${body.toString()}`).digest('base64');
  assert.equal(svixSign({ id, timestamp, rawBody: body, secret }), `v1,${expected}`);

  const ok = (over = {}) => verifySvixSignature({ id, timestamp, signature: `v1,${expected}`, rawBody: body, secret, now, ...over });
  assert.equal(ok(), true);
  assert.equal(ok({ signature: `v1,AAAA v1,${expected}` }), true, 'basta con que una de las firmas coincida');
  assert.equal(ok({ signature: `v2,${expected}` }), false, 'versión desconocida');
  assert.equal(ok({ rawBody: Buffer.from('{"type":"email.bounced"}') }), false);
  assert.equal(ok({ now: now + 6 * 60 * 1000 }), false, 'evento de hace más de 5 minutos');
  assert.equal(ok({ now: now - 6 * 60 * 1000 }), false, 'evento del futuro');
  assert.equal(ok({ secret: '' }), false);
  assert.equal(ok({ timestamp: 'abc' }), false);
});

test('eventos de Meta: estados de entrega y mensajes entrantes; ignora lo desconocido', () => {
  const events = metaEvents({
    entry: [{ changes: [{ field: 'messages', value: {
      statuses: [
        { id: 'wamid.A', status: 'delivered', timestamp: '1700000000', recipient_id: '573001234567' },
        { id: 'wamid.B', status: 'failed', timestamp: '1700000001', errors: [{ code: 131026, title: 'Message undeliverable' }] },
        { id: 'wamid.C', status: 'desconocido', timestamp: '1' },
      ],
      messages: [{ id: 'wamid.IN', from: '573001234567', timestamp: '1700000002', type: 'text', text: { body: 'Hola' } }],
    } }] }],
  });
  assert.deepEqual(events.map((e) => [e.type, e.eventId]), [
    ['ENTREGADO', 'wamid.A:delivered:1700000000'], ['FALLIDO', 'wamid.B:failed:1700000001'], ['ENTRANTE', 'wamid.IN'],
  ]);
  assert.equal(events[1].error, '131026: Message undeliverable');
  assert.equal(events[0].providerMessageId, 'wamid.A');
  assert.deepEqual(metaEvents({}), []);
  assert.deepEqual(metaEvents(null), []);
});

test('eventos de Twilio: estados y respuestas; los estados intermedios no generan eventos', () => {
  assert.deepEqual(twilioEvents({ MessageSid: 'SM1', MessageStatus: 'queued' }), []);
  assert.deepEqual(twilioEvents({ MessageSid: 'SM1', MessageStatus: 'delivered' }).map((e) => [e.type, e.eventId]), [['ENTREGADO', 'SM1:delivered']]);
  const failed = twilioEvents({ MessageSid: 'SM2', MessageStatus: 'undelivered', ErrorCode: '30003' })[0];
  assert.equal(failed.type, 'FALLIDO');
  assert.equal(failed.error, 'Código 30003');
  assert.equal(twilioEvents({ MessageSid: 'SM3', Body: 'STOP', From: '+573001234567' })[0].type, 'ENTRANTE');
  assert.deepEqual(twilioEvents({}), []);
});

test('eventos de Resend: entrega, rebote, queja; usa el id de Svix para no duplicar', () => {
  const delivered = resendEvents({ type: 'email.delivered', created_at: '2026-11-17T10:00:00Z', data: { email_id: 're_1' } }, 'msg_1');
  assert.deepEqual(delivered.map((e) => [e.type, e.eventId, e.providerMessageId]), [['ENTREGADO', 'msg_1', 're_1']]);
  assert.equal(resendEvents({ type: 'email.bounced', data: { email_id: 're_2', bounce: { message: 'Buzón inexistente' } } }, 'msg_2')[0].error, 'Buzón inexistente');
  assert.equal(resendEvents({ type: 'email.complained', data: { email_id: 're_3' } }, 'msg_3')[0].type, 'QUEJA');
  assert.deepEqual(resendEvents({ type: 'email.delivery_delayed', data: { email_id: 're_4' } }, 'msg_4'), []);
  assert.deepEqual(resendEvents({ type: 'email.delivered', data: { email_id: 're_5' } }, undefined), []);
});
