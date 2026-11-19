// Acceso a «Gestionar mi solicitud»: desde el menú, el pie, el comprobante y la consulta. El código SOL-… NO abre la gestión:
// se necesita el enlace privado (y luego el documento).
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
        const person = { documentType: 'CC', documentNumber: `97${rnd(8)}`, firstNames: 'Paciente', lastNames: 'Gestion', phone: `3${rnd(9)}` };
        const res = await api.post('/api/public/requests', {
          data: { ...person, specialtyId: svc.id, siteId: site.id, professionalId: slots[0].professionalId ?? null, date, time: slots[0].time, dataConsent: true, contactConsent: true },
        });
        expect(res.status()).toBe(201);
        const sent = await res.json();
        return { person, code: sent.code, managePath: sent.managePath, token: sent.managePath.split('/').pop() };
      }
    }
  }
  throw new Error('sin horarios para la prueba');
}

test('el menú y el pie llevan a «Gestionar mi solicitud» y solo el enlace privado la abre', async ({ page, request }) => {
  await page.goto('/');
  await page.getByRole('navigation', { name: 'Principal' }).getByRole('link', { name: 'Gestionar mi solicitud' }).click();
  await expect(page).toHaveURL(/\/gestionar$/);
  await expect(page.getByRole('heading', { name: 'Gestionar mi solicitud' })).toBeVisible();
  await expect(page.getByRole('contentinfo').getByRole('link', { name: 'Gestionar mi solicitud' })).toBeVisible();

  const field = page.getByLabel('Enlace privado de su solicitud');
  const cont = page.getByRole('button', { name: 'Continuar' });
  await expect(cont).toBeDisabled();

  // El código de la solicitud, un enlace ajeno o texto cualquiera no abren nada.
  for (const bad of ['SOL-000006', 'https://ejemplo.test/otra/ruta', 'cualquier cosa', 'x'.repeat(43) + 'y']) {
    await field.fill(bad);
    await cont.click();
    await expect(page.getByRole('alert')).toContainText('No reconocemos ese enlace');
    await expect(page).toHaveURL(/\/gestionar$/);
  }

  // Con el enlace completo o solo con la clave, abre la gestión, que pide el documento.
  const a = await newRequest(request);
  for (const valid of [new URL(a.managePath, page.url()).href, a.token]) {
    await page.goto('/gestionar');
    await page.getByLabel('Enlace privado de su solicitud').fill(`  ${valid}  `);
    await page.getByRole('button', { name: 'Continuar' }).click();
    await expect(page).toHaveURL(new RegExp(`/cita/${a.token}$`));
    await expect(page.getByLabel(/documento/i)).toBeVisible();
  }
  // Un documento distinto no abre la solicitud (la validación sigue siendo la del servidor).
  await page.getByLabel(/documento/i).fill('00000000');
  await page.getByRole('button', { name: /Continuar/ }).click();
  await expect(page.getByText(/no es válido|no coincide/i)).toBeVisible();
  await page.getByLabel(/documento/i).fill(a.person.documentNumber);
  await page.getByRole('button', { name: /Continuar/ }).click();
  await expect(page.getByText(a.code)).toBeVisible();
});

test('la consulta de solicitudes ofrece el acceso, y el comprobante abre la gestión directamente', async ({ page, request }) => {
  const a = await newRequest(request);
  await page.goto('/consultar');
  await page.getByLabel(/Código/).fill(a.code);
  await page.getByLabel(/documento/i).fill(a.person.documentNumber);
  await page.getByRole('button', { name: /Consultar/ }).click();
  await page.locator('.lookup-result').getByRole('link', { name: 'Gestionar mi solicitud' }).click();
  await expect(page).toHaveURL(/\/gestionar$/);

  // Comprobante del formulario: botón directo al enlace privado.
  await page.goto('/agendar');
  await page.getByLabel('Número de documento').fill(`97${rnd(8)}`);
  await page.getByLabel('Nombres').fill('Paciente');
  await page.getByLabel('Apellidos').fill('Comprobante');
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
  await page.getByLabel(/Autorizo a la Clínica Salud Divina/).check();
  await page.getByLabel(/Autorizo que la Clínica me contacte/).check();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByRole('heading', { name: 'Recibimos su solicitud' })).toBeVisible();
  const link = await page.locator('.private-link .mono').innerText();
  await page.locator('.private-link').getByRole('link', { name: 'Gestionar mi solicitud' }).click();
  await expect(page).toHaveURL(new RegExp(`${new URL(link).pathname}$`));
  await expect(page.getByLabel(/documento/i)).toBeVisible();
});
