// Canal de atención por WhatsApp: configuración (Comunicaciones → Ajustes) y botón «Contactar por WhatsApp» en la consulta pública.
// Usa solicitudes ficticias del semillero de pruebas: SOL-000006 (confirmada) y SOL-000012 (cancelada).
import { test, expect } from '@playwright/test';

async function openSettings(page) {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
  await page.goto('/admisiones/comunicaciones');
  await page.getByRole('tab', { name: 'Ajustes' }).or(page.getByRole('button', { name: 'Ajustes' })).first().click();
  await expect(page.getByRole('heading', { name: 'Canal de atención por WhatsApp' })).toBeVisible();
}

async function consult(page, code, document) {
  await page.goto('/consultar');
  await page.getByLabel(/Código/).fill(code);
  await page.getByLabel(/documento/i).fill(document);
  await page.getByRole('button', { name: /Consultar/ }).click();
  await expect(page.locator('.lookup-result')).toBeVisible();
}

test('el personal configura el canal y el botón aparece solo cuando está activado y es válido', async ({ page, context }) => {
  await openSettings(page);
  const section = page.locator('form.whatsapp-contact');

  // Un número inválido se rechaza con el motivo y no se guarda.
  await section.getByLabel('Mostrar el botón «Contactar por WhatsApp»').check();
  await section.getByLabel('Número de WhatsApp de atención').fill('12345');
  await section.getByRole('button', { name: 'Guardar canal de WhatsApp' }).click();
  await expect(section.getByRole('alert')).toContainText(/colombiano|indicativo/);

  // Un mensaje con datos personales también se rechaza.
  await section.getByLabel('Número de WhatsApp de atención').fill('300 123 4567');
  await section.getByLabel('Mensaje de consulta').fill('Mi código {codigo} y mi documento 1234567890');
  await section.getByRole('button', { name: 'Guardar canal de WhatsApp' }).click();
  await expect(section.getByRole('alert')).toContainText(/documentos|teléfonos/);

  // Guarda un número colombiano de 10 dígitos: se normaliza a +57.
  await section.getByLabel('Mensaje de consulta').fill('Hola, quiero consultar el estado de mi solicitud de cita en Salutis. Mi código es {codigo}.');
  await section.getByRole('button', { name: 'Guardar canal de WhatsApp' }).click();
  await expect(section.getByText(/El botón aparecerá con el número \+57 300 123 4567/)).toBeVisible();

  // El paciente ve el botón con el código y sin datos personales.
  const patientPage = await context.newPage();
  await consult(patientPage, 'SOL-000006', '99000006');
  const button = patientPage.getByRole('link', { name: 'Contactar por WhatsApp' });
  await expect(button).toBeVisible();
  await expect(patientPage.getByText('+57 300 123 4567')).toBeVisible();
  const href = await button.getAttribute('href');
  expect(href).toMatch(/^https:\/\/wa\.me\/573001234567\?text=/);
  const text = new URL(href).searchParams.get('text');
  expect(text).toContain('SOL-000006');
  expect(href).not.toContain('99000006');
  await expect(patientPage.getByText(/no cambia el estado de su solicitud/i)).toBeVisible();

  // Solicitud cancelada: el mensaje orienta a una cita nueva.
  await consult(patientPage, 'SOL-000012', '99000012');
  const hrefCancelled = await patientPage.getByRole('link', { name: 'Contactar por WhatsApp' }).getAttribute('href');
  expect(new URL(hrefCancelled).searchParams.get('text')).toMatch(/nueva cita/);

  // Desactivado: no hay botón.
  await section.getByLabel('Mostrar el botón «Contactar por WhatsApp»').uncheck();
  await section.getByRole('button', { name: 'Guardar canal de WhatsApp' }).click();
  await expect(section.getByText(/no se mostrará/)).toBeVisible();
  await consult(patientPage, 'SOL-000006', '99000006');
  await expect(patientPage.getByRole('link', { name: 'Contactar por WhatsApp' })).toHaveCount(0);
});
