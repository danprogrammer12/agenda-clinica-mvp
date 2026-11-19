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

test('solicitud con el teléfono verificado por código: comprobante y consulta de estado', async ({ page, request }) => {
  const person = await fillPatient(page);

  // Paso 2: verificación del teléfono (canal de pruebas; el código se lee como si fuera el teléfono).
  await expect(page.getByRole('heading', { name: 'Verifique su teléfono' })).toBeVisible();
  await page.getByRole('button', { name: /Enviar código por WhatsApp/ }).click();
  await expect(page.getByText(/Enviamos el código por WhatsApp/)).toBeVisible();
  const { code } = await (await request.get(`/__e2e/otp?to=%2B57${person.phone}`)).json();
  expect(code).toMatch(/^\d{6}$/);
  await page.getByLabel('Código de verificación').fill(code);
  await page.getByRole('button', { name: 'Verificar', exact: true }).click();
  await expect(page.getByText('Teléfono verificado. Puede continuar con su solicitud.')).toBeVisible();
  await page.getByRole('button', { name: 'Continuar', exact: true }).click();

  await chooseSlot(page);
  await expect(page.getByText(/verificado con código/)).toBeVisible();
  await page.getByLabel(/Autorizo a la Clínica Salud Divina/).check();
  await page.getByLabel(/Autorizo que la Clínica me contacte/).check();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();

  await expect(page.getByRole('heading', { name: 'Recibimos su solicitud' })).toBeVisible();
  await expect(page.getByText('Pendiente de revisión').first()).toBeVisible();
  await expect(page.getByText(/quedó sin verificar/)).toHaveCount(0);
  const solicitud = await page.locator('.big-code').innerText();
  expect(solicitud).toMatch(/^SOL-\d{6}$/);

  // Consulta pública del estado con código + documento: nombre enmascarado.
  await page.goto('/consultar');
  await page.getByLabel(/Código/).fill(solicitud);
  await page.getByLabel(/documento/i).fill(person.doc);
  await page.getByRole('button', { name: /Consultar/ }).click();
  await expect(page.getByText('Paciente P. I.').or(page.getByText(/Paciente P\./))).toBeVisible();
});

test('código incorrecto: se informa y no se marca como verificado', async ({ page }) => {
  await fillPatient(page);
  await page.getByRole('button', { name: /Enviar código por WhatsApp/ }).click();
  await page.getByLabel('Código de verificación').fill('000000');
  await page.getByRole('button', { name: 'Verificar', exact: true }).click();
  await expect(page.getByText(/Código incorrecto|ya fue utilizado/)).toBeVisible();
  await expect(page.getByText('Teléfono verificado.')).toHaveCount(0);
});

test('el portal sin verificar sigue funcionando y lo dice con claridad', async ({ page }) => {
  await fillPatient(page);
  await page.getByRole('button', { name: 'Continuar sin verificar' }).click();
  await chooseSlot(page);
  await expect(page.getByText(/sin verificar/).first()).toBeVisible();
  await page.getByLabel(/Autorizo a la Clínica Salud Divina/).check();
  await page.getByLabel(/Autorizo que la Clínica me contacte/).check();
  await page.getByRole('button', { name: 'Enviar solicitud' }).click();
  await expect(page.getByText(/quedó sin verificar/)).toBeVisible();
});
