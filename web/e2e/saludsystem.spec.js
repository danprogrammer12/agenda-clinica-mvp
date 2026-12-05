// SaludSystem12 en el panel: registrar una EPS, asignarla a una cita y ver las colas.
import { test, expect } from '@playwright/test';

test('el administrador registra una EPS y la asigna a una cita', async ({ page }, info) => {
  const code = `E${Date.now() % 1e8}`;
  const name = `EPS ficticia ${code}`;
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await page.getByRole('link', { name: 'SaludSystem12' }).click();
  await expect(page.getByRole('heading', { name: 'Cambios para hacer a mano en SaludSystem12' })).toBeVisible();
  await page.getByLabel('Nombre de la EPS').fill(name);
  await page.getByLabel('Código en SaludSystem12').fill(code);
  await page.getByRole('button', { name: 'Agregar EPS' }).click();
  await expect(page.getByText('EPS registrada.')).toBeVisible();
  await page.screenshot({ path: info.outputPath('saludsystem.png'), fullPage: true });

  await page.getByRole('link', { name: 'Solicitudes y citas' }).click();
  await page.locator('tr.clickable').first().click();
  await page.getByLabel('EPS o convenio').selectOption({ label: name });
  await page.getByRole('button', { name: 'Guardar EPS' }).click();
  await expect(page.getByText('EPS guardada.')).toBeVisible();
});
