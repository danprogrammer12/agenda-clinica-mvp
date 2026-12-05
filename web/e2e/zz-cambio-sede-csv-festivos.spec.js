// Cambio de sede desde el enlace privado, exportación CSV y registro de varios festivos.
// Se ejecuta al final (prefijo zz): crea una sede ficticia que las demás pruebas no deben ver.
import { test, expect } from '@playwright/test';

const isoDay = (n) => new Date(Date.now() + n * 86_400_000).toISOString().slice(0, 10);

async function login(page) {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('link', { name: 'Solicitudes y citas' })).toBeVisible();
}

test('el personal exporta CSV y registra festivos; el paciente cambia de sede', async ({ page }) => {
  await login(page);

  await page.getByRole('link', { name: 'Solicitudes y citas' }).click();
  const download = page.waitForEvent('download');
  await page.getByRole('button', { name: 'Exportar CSV' }).click();
  expect((await download).suggestedFilename()).toMatch(/^citas-\d{4}-\d{2}-\d{2}\.csv$/);

  // Sede ficticia con el mismo servicio, creada por la API del panel.
  const post = async (path, data) => {
    const res = await page.request.post(`/api${path}`, { data });
    expect(res.ok(), `${path}: ${await res.text()}`).toBeTruthy();
    return res.json();
  };
  const [service] = await (await page.request.get('/api/catalog/services?bookable=true')).json();
  const tag = Date.now() % 1e7;
  const siteName = `Sede ficticia ${tag}`;
  const site = await post('/staff/catalog/sites', { name: siteName });
  const professional = await post('/staff/catalog/professionals', { fullName: `Profesional ficticio ${tag}`, serviceIds: [service.id], siteIds: [site.id] });
  for (let weekday = 1; weekday <= 7; weekday++) {
    await post(`/staff/catalog/professionals/${professional.id}/schedules`, { siteId: site.id, weekday, start: '08:00', end: '12:00' });
  }

  await page.getByRole('link', { name: 'Disponibilidad' }).click();
  await page.getByRole('button', { name: 'Registrar varios festivos' }).click();
  await page.getByRole('combobox', { name: 'Sede' }).selectOption({ label: siteName });
  await page.getByLabel('Fechas').fill(`${isoDay(20)} Día ficticio\n${isoDay(21)}`);
  await page.getByRole('button', { name: 'Registrar días (2)' }).click();
  await expect(page.getByText('Días registrados: 2.')).toBeVisible();

  // Solicitud en otra sede y cambio desde el enlace privado.
  const sites = await (await page.request.get(`/api/catalog/sites?specialtyId=${service.id}`)).json();
  let sent;
  const documentNumber = `96${tag}`;
  for (const origin of sites.filter((s) => s.id !== site.id)) {
    for (let d = 3; d < 15 && !sent; d++) {
      const slots = await (await page.request.get(`/api/catalog/availability?specialtyId=${service.id}&siteId=${origin.id}&date=${isoDay(d)}`)).json();
      if (!slots.length) continue;
      sent = await post('/public/requests', {
        documentType: 'CC', documentNumber, firstNames: 'Paciente', lastNames: 'Sede', phone: '3000000000', specialtyId: service.id,
        siteId: origin.id, date: isoDay(d), time: slots[0].time, dataConsent: true, contactConsent: true,
      });
    }
  }
  await page.goto(sent.managePath);
  await page.getByLabel('Número de documento').fill(documentNumber);
  await page.getByRole('button', { name: 'Continuar' }).click();
  await page.getByRole('button', { name: 'Cambiar fecha u hora' }).click();
  await page.getByLabel('Sede').selectOption({ label: siteName });
  await page.getByRole('option').nth(5).click();
  await page.locator('.slot').first().click();
  await page.getByRole('button', { name: 'Confirmar cambio' }).click();
  await expect(page.getByText('El horario cambió.')).toBeVisible();
  await expect(page.locator('dl.summary')).toContainText(siteName);
});
