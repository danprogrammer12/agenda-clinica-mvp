// Panel administrativo en un navegador real: ingreso, autorización verbal y verificación en dos pasos.
import { test, expect } from '@playwright/test';
import { codeAt, currentStep } from '../../server/src/lib/totp.js';

// Usuarios ficticios creados por el script de demostración (server/src/db/seed.js).
const ADMISION = ['admision01', 'Admision01*Demo'];
const COORD = ['coord01', 'Coord01*Demo'];

async function login(page, [user, pass]) {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Contraseña').fill(pass);
  await page.getByRole('button', { name: 'Ingresar' }).click();
}

test('recepción ingresa, abre un paciente y registra una autorización verbal', async ({ page }) => {
  await login(page, ADMISION);
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
  await page.getByRole('link', { name: 'Pacientes' }).click();
  await page.locator('tr.clickable').first().click();
  await page.getByRole('button', { name: 'Registrar autorización verbal' }).click();
  const dialog = page.getByRole('dialog', { name: 'Registrar autorización verbal' });
  await expect(dialog.getByRole('button', { name: 'Registrar' })).toBeDisabled();
  await dialog.getByLabel('Descripción').fill('Llamada al teléfono registrado: confirmó sus datos y autorizó (dato ficticio).');
  await dialog.getByRole('button', { name: 'Registrar' }).click();
  await expect(page.getByText('Autorización registrada.')).toBeVisible();
  await expect(page.getByText(/Verbal \(llamada\), registrada por admision01/).first()).toBeVisible();
});

test('verificación en dos pasos: activación, códigos de recuperación e ingreso con código', async ({ page }) => {
  await login(page, COORD);
  await page.getByRole('link', { name: 'Mi cuenta y seguridad' }).click();
  await page.getByRole('button', { name: 'Comenzar' }).click();
  const secret = (await page.locator('.secret-key').innerText()).replace(/\s/g, '');
  expect(secret).toMatch(/^[A-Z2-7]{32}$/);
  const step = currentStep();
  await page.getByLabel('Código de la aplicación').fill(codeAt(secret, step));
  await page.getByRole('button', { name: 'Activar' }).click();
  await expect(page.getByText('Verificación en dos pasos activada')).toBeVisible();
  await expect(page.locator('.recovery-codes li')).toHaveCount(8);
  await page.getByRole('button', { name: 'Ya los guardé' }).click();

  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await login(page, COORD);
  await expect(page.getByRole('heading', { name: 'Verificación en dos pasos' })).toBeVisible();
  await page.getByLabel(/Código de su aplicación/).fill('000000');
  await page.getByRole('button', { name: 'Verificar', exact: true }).click();
  await expect(page.getByText(/Código incorrecto/)).toBeVisible();
  await page.getByLabel(/Código de su aplicación/).fill(codeAt(secret, step + 1));
  await page.getByRole('button', { name: 'Verificar', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
});

test('calendario: cambia a «un día por odontólogo» y navega entre días', async ({ page }) => {
  await login(page, ADMISION);
  await page.getByRole('link', { name: 'Calendario', exact: true }).click();
  const vista = page.getByRole('group', { name: 'Tipo de vista' });
  await expect(vista.getByRole('button', { name: 'Calendario' })).toHaveAttribute('aria-pressed', 'true');
  await vista.getByRole('button', { name: 'Un día por odontólogo' }).click();
  await expect(vista.getByRole('button', { name: 'Un día por odontólogo' })).toHaveAttribute('aria-pressed', 'true');
  await expect(page).toHaveURL(/vista=odontologos/);
  const fecha = page.locator('.day-cols-bar').getByLabel('Fecha');
  const hoy = await fecha.inputValue();
  await page.getByRole('button', { name: 'Siguiente ›' }).click();
  await expect(fecha).not.toHaveValue(hoy);
  await page.getByRole('button', { name: 'Hoy' }).click();
  await expect(fecha).toHaveValue(hoy);
  await expect(page.getByRole('alert')).toHaveCount(0);
  const forma = page.getByRole('group', { name: 'Forma de mostrar' });
  await forma.getByRole('button', { name: 'Lista de pacientes' }).click();
  await expect(forma.getByRole('button', { name: 'Lista de pacientes' })).toHaveAttribute('aria-pressed', 'true');
  await page.getByLabel('Desde').selectOption({ label: '10:00' });
  await expect(page.getByLabel('Hasta')).toHaveValue(/\d+/);
  await page.getByRole('button', { name: 'Todo el día' }).click();
  await forma.getByRole('button', { name: 'Cuadrícula' }).click();
  await expect(page.getByRole('alert')).toHaveCount(0);
  await vista.getByRole('button', { name: 'Calendario' }).click();
  await expect(page.locator('.fc')).toBeVisible();
});
