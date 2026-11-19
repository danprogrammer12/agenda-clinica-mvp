// Aviso de reprogramación: la autorización de contacto es obligatoria en el formulario y, mientras no hay canal automático,
// el personal puede avisar al paciente desde el WhatsApp de la Clínica y dejar constancia. Abrir WhatsApp no cambia la cita.
import { test, expect } from '@playwright/test';

const rnd = (n) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');
const isoDay = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function newRequest(api) {
  const services = await (await api.get('/api/catalog/services?bookable=true')).json();
  for (const svc of services) {
    const sites = await (await api.get(`/api/catalog/sites?specialtyId=${svc.id}`)).json();
    for (const site of sites) {
      for (let d = 3; d < 25; d++) {
        const date = isoDay(d);
        const slots = await (await api.get(`/api/catalog/availability?specialtyId=${svc.id}&siteId=${site.id}&date=${date}`)).json();
        if (!slots.length) continue;
        const person = { documentType: 'CC', documentNumber: `97${rnd(8)}`, firstNames: 'Paciente', lastNames: 'Aviso', phone: `3${rnd(9)}` };
        const res = await api.post('/api/public/requests', {
          data: { ...person, specialtyId: svc.id, siteId: site.id, professionalId: slots[0].professionalId ?? null, date, time: slots[0].time, dataConsent: true, contactConsent: true },
        });
        expect(res.status()).toBe(201);
        return { person, code: (await res.json()).code };
      }
    }
  }
  throw new Error('sin horarios para la prueba');
}

test('el formulario exige la autorización de contacto para poder avisar de cambios', async ({ page }) => {
  await page.goto('/agendar');
  await page.getByLabel('Número de documento').fill(`97${rnd(8)}`);
  await page.getByLabel('Nombres').fill('Paciente');
  await page.getByLabel('Apellidos').fill('Contacto');
  await page.getByLabel('Teléfono de contacto').fill(`3${rnd(9)}`);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  await page.getByRole('button', { name: 'Continuar sin verificar' }).click();
  await page.getByRole('radiogroup', { name: 'Servicio' }).getByRole('radio').first().click();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  const sites = page.getByRole('radio').filter({ hasText: /Sede/ });
  if (await sites.count()) await sites.first().click();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  const days = page.getByRole('listbox', { name: 'Día' }).getByRole('option');
  for (let i = 1; i < await days.count(); i++) {
    await days.nth(i).click();
    const slots = page.getByRole('radiogroup', { name: 'Horario' }).getByRole('radio');
    await expect(slots.first().or(page.getByText(/No hay horarios disponibles/))).toBeVisible();
    if (await slots.count()) { await slots.first().click(); break; }
  }
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();

  // Solo con la autorización de datos: no se envía y explica por qué.
  await page.getByLabel(/Autorizo a la Clínica Salud Divina/).check();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByText(/Debe autorizar el contacto para que la Clínica pueda avisarle/)).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Recibimos su solicitud' })).toHaveCount(0);

  // Con las dos autorizaciones se envía.
  await page.getByLabel(/Autorizo que la Clínica me contacte/).check();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByRole('heading', { name: 'Recibimos su solicitud' })).toBeVisible();
});

test('al reprogramar, el personal puede avisar por WhatsApp y dejar constancia sin cambiar el estado', async ({ page, request }) => {
  const a = await newRequest(request); // solicitud propia: no altera las solicitudes del semillero que usan otras pruebas
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();

  await page.goto(`/admisiones/solicitudes?q=${a.code}`);
  await page.locator('tr.clickable', { hasText: a.code }).click();
  await expect(page.getByRole('heading', { name: a.code })).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Avisar al paciente del cambio de horario' })).toHaveCount(0); // aún no se reprogramó

  await page.getByRole('button', { name: 'Reprogramar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  let chosen = false;
  for (let d = 12; d < 40 && !chosen; d++) { // un día distinto del de la solicitud
    await dialog.getByLabel('Fecha').fill(isoDay(d));
    await page.waitForTimeout(400);
    const slot = dialog.getByRole('radiogroup', { name: 'Horario' }).getByRole('radio').first();
    if (await slot.count()) { await slot.click(); chosen = true; }
  }
  expect(chosen).toBe(true);
  await dialog.getByRole('button', { name: 'Reprogramar', exact: true }).click();
  await expect(page.getByText(/Reprogramada\. Debe confirmarse nuevamente/)).toBeVisible();

  const notice = page.getByRole('region', { name: 'Avisar al paciente del cambio de horario' });
  await expect(notice).toBeVisible();
  // El teléfono de una solicitud del portal sin verificar se muestra como declarado, no como verificado.
  await expect(notice.getByText('Teléfono declarado en la solicitud, sin verificar')).toBeVisible();
  await expect(notice.getByText('Teléfono verificado del paciente')).toHaveCount(0);
  const link = notice.getByRole('link', { name: 'Avisar por WhatsApp' });
  const href = await link.getAttribute('href');
  expect(href.startsWith(`https://wa.me/57${a.person.phone}?text=`)).toBe(true);
  const text = new URL(href).searchParams.get('text');
  expect(text).toContain(a.code);
  expect(text).toMatch(/cambió: ahora es el .* a las .* en /);
  expect(text).not.toContain(a.person.documentNumber); // sin documento
  // Abrir el enlace no cambia nada: la solicitud sigue «Reprogramada» (no se pulsa: no sale ninguna petición a WhatsApp).
  await expect(page.locator('.page-head').getByText('Reprogramada').first()).toBeVisible();

  await notice.getByRole('button', { name: 'Registrar constancia de aviso manual' }).click();
  await expect(page.getByText('Constancia de aviso manual registrada en el historial.')).toBeVisible();
  await expect(page.locator('.timeline')).toContainText('Constancia de aviso manual por WhatsApp');
  await expect(notice).toContainText('Constancia manual registrada por');
  await expect(notice).toContainText('no confirma que el mensaje se haya entregado');
  await expect(notice.getByRole('link', { name: 'Avisar por WhatsApp' })).toHaveCount(0);
});

test('el teléfono verificado con código se distingue del declarado (el aviso manual no lo verifica)', async ({ page, request }) => {
  // Solicitud con el teléfono verificado por código (el arnés expone el código «recibido»).
  const svc = (await (await request.get('/api/catalog/services?bookable=true')).json())[0];
  const site = (await (await request.get(`/api/catalog/sites?specialtyId=${svc.id}`)).json())[0];
  let slot;
  let date;
  for (let d = 3; d < 25 && !slot; d++) {
    date = isoDay(d);
    slot = (await (await request.get(`/api/catalog/availability?specialtyId=${svc.id}&siteId=${site.id}&date=${date}`)).json())[0];
  }
  const person = { documentType: 'CC', documentNumber: `97${rnd(8)}`, firstNames: 'Paciente', lastNames: 'Verificado', phone: `3${rnd(9)}` };
  const sent = await request.post('/api/public/verifications', { data: { documentType: person.documentType, documentNumber: person.documentNumber, phone: person.phone, channel: 'WHATSAPP' } });
  expect(sent.status()).toBe(201);
  const { verificationId } = await sent.json();
  const { code } = await (await request.get(`/__e2e/otp?to=%2B57${person.phone}`)).json();
  const checked = await request.post('/api/public/verifications/check', { data: { verificationId, code } });
  expect(checked.status()).toBe(200);
  const { verificationToken } = await checked.json();
  const created = await request.post('/api/public/requests', {
    data: { ...person, specialtyId: svc.id, siteId: site.id, professionalId: slot.professionalId ?? null, date, time: slot.time, dataConsent: true, contactConsent: true, verificationToken },
  });
  expect(created.status()).toBe(201);
  const { code: solicitud } = await created.json();

  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
  await page.goto(`/admisiones/solicitudes?q=${solicitud}`);
  await page.locator('tr.clickable', { hasText: solicitud }).click();
  await page.getByRole('button', { name: 'Reprogramar', exact: true }).click();
  const dialog = page.getByRole('dialog');
  let chosen = false;
  for (let d = 12; d < 40 && !chosen; d++) {
    await dialog.getByLabel('Fecha').fill(isoDay(d));
    await page.waitForTimeout(400);
    const s = dialog.getByRole('radiogroup', { name: 'Horario' }).getByRole('radio').first();
    if (await s.count()) { await s.click(); chosen = true; }
  }
  await dialog.getByRole('button', { name: 'Reprogramar', exact: true }).click();
  const notice = page.getByRole('region', { name: 'Avisar al paciente del cambio de horario' });
  await expect(notice.getByText('Teléfono verificado del paciente')).toBeVisible();
  await expect(notice.getByText('Teléfono declarado en la solicitud, sin verificar')).toHaveCount(0);
  // Constancia manual: no cambia la verificación del teléfono.
  await notice.getByRole('button', { name: 'Registrar constancia de aviso manual' }).click();
  await expect(notice.getByText('Constancia manual registrada por')).toBeVisible();
  await expect(notice.getByText('Teléfono verificado del paciente')).toBeVisible();
});
