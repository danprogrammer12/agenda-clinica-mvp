// Capturas para la revisión visual en móvil (no afirma nada: solo guarda imágenes en e2e/test-results/capturas).
// Uso: npx playwright test capturas --project=movil
import { test } from '@playwright/test';

const shot = (page, name) => page.screenshot({ path: `e2e/test-results/capturas/${name}.png`, fullPage: true });

test('capturas móviles del portal y del panel', async ({ page }) => {
  for (const [path, name] of [['/', 'portal-inicio'], ['/agendar', 'portal-agendar'], ['/consultar', 'portal-consultar']]) {
    await page.goto(path);
    await shot(page, name);
  }
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByRole('heading', { name: 'Inicio' }).waitFor();
  await shot(page, 'panel-inicio');
  await page.getByRole('button', { name: 'Menú' }).click();
  await shot(page, 'panel-menu');
  await page.getByRole('link', { name: 'Calendario', exact: true }).click();
  await page.waitForTimeout(800);
  await shot(page, 'panel-calendario');
  await page.goto('/admisiones/comunicaciones');
  await page.locator('tr.clickable').first().waitFor();
  await shot(page, 'panel-comunicaciones');
  await page.locator('tr.clickable').first().click();
  await page.waitForTimeout(500);
  await shot(page, 'panel-comunicacion-detalle');
  await page.goto('/admisiones/solicitudes');
  await page.locator('tr.clickable').first().click();
  await page.waitForTimeout(500);
  await shot(page, 'panel-detalle');
});
