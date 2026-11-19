// Vista móvil (Pixel 7, 412 × 915): sin desplazamiento horizontal y con la navegación accesible.
import { test, expect } from '@playwright/test';

/** Falla si la página es más ancha que la pantalla (el error más común en móvil). */
async function expectNoHorizontalScroll(page) {
  const { scroll, client } = await page.evaluate(() => ({
    scroll: document.documentElement.scrollWidth, client: document.documentElement.clientWidth,
  }));
  expect(scroll, `ancho de la página ${scroll}px > pantalla ${client}px`).toBeLessThanOrEqual(client + 1);
}

test('portal del paciente en móvil', async ({ page }) => {
  for (const path of ['/', '/agendar', '/consultar', '/gestionar', '/privacidad', '/terminos']) {
    await page.goto(path);
    await expect(page.locator('h1').first()).toBeVisible();
    await expectNoHorizontalScroll(page);
  }
  // El formulario se puede completar con el teclado virtual (campos con el tipo correcto).
  await page.goto('/agendar');
  await expect(page.getByLabel('Teléfono de contacto')).toHaveAttribute('type', 'tel');
  await expect(page.getByLabel('Número de documento')).toHaveAttribute('inputmode', 'numeric');
});

test('panel administrativo en móvil: menú desplegable y páginas sin desbordes', async ({ page }) => {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
  await expectNoHorizontalScroll(page);

  const menu = page.getByRole('button', { name: 'Menú' });
  await expect(menu).toBeVisible();
  for (const [link, heading] of [['Solicitudes y citas', /Solicitudes/], ['Pacientes', /Pacientes/], ['Calendario', /Calendario/], ['Usuarios y permisos', /Usuarios/], ['Comunicaciones', /Centro de comunicaciones/], ['Conversaciones', /Conversaciones de WhatsApp/]]) {
    await menu.click();
    await page.getByRole('link', { name: link }).click();
    await expect(page.locator('h1').first()).toHaveText(heading);
    await expectNoHorizontalScroll(page);
  }
});

test('bandeja de conversaciones en móvil: el hilo abre sin desbordes', async ({ page }) => {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill('admin01');
  await page.getByLabel('Contraseña').fill('Admin01*Demo');
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
  await page.getByRole('button', { name: 'Menú' }).click();
  await page.getByRole('link', { name: 'Conversaciones' }).click();
  await page.locator('tr.clickable').first().click();
  await expect(page.getByRole('dialog').getByRole('list', { name: 'Historial de mensajes' })).toBeVisible();
  await expectNoHorizontalScroll(page);
  await page.screenshot({ path: 'e2e/test-results/capturas/panel-conversacion-hilo.png' });
});
