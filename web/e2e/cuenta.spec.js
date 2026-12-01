// Mi cuenta: cambio de la propia contraseña (usuario ficticio del semillero; la base es temporal).
import { test, expect } from '@playwright/test';

test('el personal cambia su contraseña y sigue dentro', async ({ page }) => {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admision02');
  await page.getByLabel('Contraseña').fill('Admision02*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
  await page.getByRole('link', { name: 'Mi cuenta y seguridad' }).click();

  await page.getByLabel('Contraseña actual').fill('Admision02*Demo');
  await page.getByLabel(/Contraseña nueva \(/).fill('Otra-Clave-2026');
  await page.getByLabel('Repita la contraseña nueva').fill('Otra-Clave-2027');
  await page.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(page.getByRole('alert')).toContainText('no coincide');

  await page.getByLabel('Repita la contraseña nueva').fill('Otra-Clave-2026');
  await page.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(page.getByText('Contraseña cambiada.')).toBeVisible();
  await page.reload();
  await expect(page.getByRole('heading', { name: 'Seguridad de mi cuenta' })).toBeVisible();

  // Se restaura la clave del semillero: la base temporal la comparten las demás pruebas.
  await page.getByLabel('Contraseña actual').fill('Otra-Clave-2026');
  await page.getByLabel(/Contraseña nueva \(/).fill('Admision02*Demo');
  await page.getByLabel('Repita la contraseña nueva').fill('Admision02*Demo');
  await page.getByRole('button', { name: 'Cambiar contraseña' }).click();
  await expect(page.getByText('Contraseña cambiada.')).toBeVisible();
});
