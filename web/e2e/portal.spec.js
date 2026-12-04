// Portal del paciente, de punta a punta en un navegador real (datos ficticios, base temporal).
import { test, expect } from '@playwright/test';

const rnd = (n) => String(Math.floor(Math.random() * 10 ** n)).padStart(n, '0');

/** Llena el paso 1 y devuelve los datos usados. */
async function fillPatient(page) {
  const person = { doc: `97${rnd(8)}`, phone: `3${rnd(9)}` };
  await page.goto('/agendar');
  await page.getByLabel('Número de documento').fill(person.doc);
  await page.getByLabel('Nombres').fill('Paciente');
  await page.getByLabel('Apellidos').fill('Prueba Interfaz');
  await page.getByLabel('Teléfono de contacto').fill(person.phone);
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  return person;
}

/** Pasos de servicio, sede, fecha y horario: elige el primer día con turnos libres. */
async function chooseSlot(page) {
  await page.getByRole('radiogroup', { name: 'Servicio' }).getByRole('radio').first().click();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  const sites = page.getByRole('radio').filter({ hasText: /Sede/ });
  if (await sites.count()) await sites.first().click();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
  const days = page.getByRole('listbox', { name: 'Día' }).getByRole('option');
  for (let i = 1; i < await days.count(); i++) {
    await days.nth(i).click();
    const slots = page.getByRole('radiogroup', { name: 'Horario' }).getByRole('radio');
    const empty = page.getByText(/No hay horarios disponibles/);
    await expect(slots.first().or(empty)).toBeVisible();
    if (await slots.count()) {
      await slots.first().click();
      break;
    }
  }
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();
}

test('solicitud sin código de verificación: comprobante y consulta de estado', async ({ page }) => {
  const person = await fillPatient(page);
  await expect(page.getByRole('heading', { name: 'Verifique su teléfono' })).toHaveCount(0);

  await chooseSlot(page);
  await page.getByLabel(/Autorizo a la Clínica Salud Divina/).check();
  await page.getByLabel(/Autorizo que la Clínica me contacte/).check();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();

  await expect(page.getByRole('heading', { name: 'Recibimos su solicitud' })).toBeVisible();
  await expect(page.getByText('Pendiente de revisión').first()).toBeVisible();
  await expect(page.getByText(/sin verificar/)).toHaveCount(0);
  const solicitud = await page.locator('.big-code').innerText();
  expect(solicitud).toMatch(/^SOL-\d{6}$/);

  // Consulta pública del estado con código + documento: nombre enmascarado.
  await page.goto('/consultar');
  await page.getByLabel(/Código/).fill(solicitud);
  await page.getByLabel(/documento/i).fill(person.doc);
  await page.getByRole('button', { name: /Consultar/ }).click();
  await expect(page.getByText('Paciente P. I.').or(page.getByText(/Paciente P\./))).toBeVisible();
});
