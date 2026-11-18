// Bandeja de conversaciones de WhatsApp en un navegador real. El arnés carga dos conversaciones ficticias y no hay
// proveedor de WhatsApp configurado: tomar, devolver y cerrar funcionan; responder debe rechazarse con el motivo (no se simula el envío).
import { test, expect } from '@playwright/test';

const ADMIN = ['admin01', 'Admin01*Demo'];
const CONSULTA = ['consulta01', 'Consulta01*Demo'];

async function login(page, [user, pass]) {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Contraseña').fill(pass);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
}
const openInbox = async (page) => {
  await page.getByRole('link', { name: 'Conversaciones', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Conversaciones de WhatsApp' })).toBeVisible();
};

test('un asesor toma una conversación en espera, ve el hilo y la cierra', async ({ page }) => {
  await login(page, ADMIN);
  await openInbox(page);
  await expect(page.getByText('en espera de un asesor').first()).toBeVisible();

  // La que espera asesor aparece primero y el teléfono va enmascarado en la lista.
  const first = page.locator('tr.clickable').first();
  await expect(first).toContainText('En espera de asesor');
  await expect(first.locator('.mono').first()).toContainText('•••');
  await first.click();

  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('list', { name: 'Historial de mensajes' })).toContainText('Hola');
  await expect(drawer.getByText('Puede responder con texto libre hasta')).toBeVisible();

  await drawer.getByRole('button', { name: 'Tomar conversación' }).click();
  await expect(drawer.getByText('Conversación tomada')).toBeVisible();
  await expect(drawer.getByText('tomó la conversación')).toBeVisible();

  // Sin proveedor de WhatsApp el envío se rechaza con el motivo: no se simula.
  await drawer.getByLabel('Su respuesta al paciente').fill('Con gusto le ayudamos.');
  await drawer.getByRole('button', { name: 'Enviar respuesta' }).click();
  await expect(drawer.getByText('El canal de WhatsApp no está configurado')).toBeVisible();

  await drawer.getByRole('button', { name: 'Cerrar conversación' }).click();
  await expect(drawer.getByText('Conversación cerrada.')).toBeVisible();
  await expect(drawer.getByRole('button', { name: 'Tomar conversación' })).toHaveCount(0);
});

test('una conversación con el asistente se puede tomar y devolver', async ({ page }) => {
  await login(page, ADMIN);
  await openInbox(page);
  await page.getByLabel('Estado', { exact: true }).selectOption('BOT');
  const row = page.locator('tr.clickable').first();
  await expect(row).toContainText('Asistente automático');
  await row.click();
  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('button', { name: 'Devolver al asistente' })).toHaveCount(0); // ya está con el asistente
  await drawer.getByRole('button', { name: 'Tomar conversación' }).click();
  await expect(drawer.getByText('Con un asesor', { exact: true })).toBeVisible();
  await drawer.getByRole('button', { name: 'Devolver al asistente' }).click();
  await expect(drawer.getByText('devolvió la conversación al asistente automático')).toBeVisible();
  await expect(drawer.getByText('Asistente automático', { exact: true })).toBeVisible();
});

test('quien no tiene el permiso no ve la bandeja ni entra por la dirección', async ({ page }) => {
  await login(page, CONSULTA);
  await expect(page.getByRole('link', { name: 'Conversaciones', exact: true })).toHaveCount(0);
  await page.goto('/admisiones/conversaciones');
  await expect(page.getByRole('heading', { name: 'Conversaciones de WhatsApp' })).toHaveCount(0);
});
