// Vinculación de una solicitud desde un mensaje entrante: referencia de solo lectura, según los permisos del usuario.
// El arnés carga una conversación que menciona SOL-000006 (confirmada), SOL-000012 (cancelada) y SOL-999999 (no existe).
import { test, expect } from '@playwright/test';

const ADMISION = ['admision01', 'Admision01*Demo'];
const PROFESIONAL = ['prof01', 'Prof01*Demo'];

async function login(page, [user, pass]) {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Contraseña').fill(pass);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
}

test('el código SOL-… de un mensaje entrante se vincula en solo lectura y no asocia al paciente', async ({ page }) => {
  await login(page, ADMISION);
  await page.getByRole('link', { name: 'Conversaciones', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Conversaciones de WhatsApp' })).toBeVisible();
  await page.getByLabel('Estado', { exact: true }).selectOption('BOT');
  await page.locator('tr.clickable', { hasText: '0103' }).click();

  const drawer = page.getByRole('dialog');
  await expect(drawer.getByRole('list', { name: 'Historial de mensajes' })).toContainText('sol-000006');
  const mentioned = drawer.getByRole('region', { name: 'Solicitudes mencionadas por el paciente' });
  await expect(mentioned).toBeVisible();
  await expect(mentioned.getByRole('link', { name: 'SOL-000006' })).toBeVisible();
  await expect(mentioned.getByRole('link', { name: 'SOL-000012' })).toBeVisible();
  await expect(mentioned.getByRole('link', { name: 'SOL-999999' })).toHaveCount(0); // un código inexistente no se vincula
  await expect(mentioned).toContainText('Confirmada');
  await expect(mentioned).toContainText('Cancelada');
  await expect(mentioned).toContainText('no verifica su identidad');
  // Mencionar el código no identifica al paciente: la conversación sigue sin asociar.
  await expect(drawer.getByText(/Sin asociar/)).toBeVisible();

  // El enlace abre la solicitud (con los permisos del usuario) sin cambiar su estado.
  await mentioned.getByRole('link', { name: 'SOL-000006' }).click();
  await expect(page.getByRole('heading', { name: 'SOL-000006' })).toBeVisible();
  await expect(page.getByText('Confirmada').first()).toBeVisible();
});

test('el rol Profesional no entra a Conversaciones: no hay forma de llegar a una solicitud por esa vía', async ({ page }) => {
  await login(page, PROFESIONAL);
  await expect(page.getByRole('link', { name: 'Conversaciones', exact: true })).toHaveCount(0);
  await page.goto('/admisiones/conversaciones');
  await expect(page.getByRole('heading', { name: 'Conversaciones de WhatsApp' })).toHaveCount(0);
  // Tampoco por la API: sin el permiso la bandeja responde 403.
  const res = await page.request.get('/api/staff/conversations');
  expect(res.status()).toBe(403);
});
