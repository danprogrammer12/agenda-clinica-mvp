// Centro de comunicaciones en un navegador real. El servidor de pruebas no tiene ningún proveedor configurado:
// los mensajes de demostración están «sin canal» y un envío manual debe rechazarse con el motivo (no se simula nada).
import { test, expect } from '@playwright/test';

const ADMIN = ['admin01', 'Admin01*Demo'];
const RECEPCION = ['admision01', 'Admision01*Demo'];
const CONSULTA = ['consulta01', 'Consulta01*Demo'];

async function login(page, [user, pass]) {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Contraseña').fill(pass);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
}
const open = async (page) => {
  await page.getByRole('link', { name: 'Comunicaciones', exact: true }).click();
  await expect(page.getByRole('heading', { name: 'Centro de comunicaciones' })).toBeVisible();
};

test('historial: filtros, detalle con el estado real y texto del mensaje', async ({ page }) => {
  await login(page, ADMIN);
  await open(page);
  await expect(page.locator('tr.clickable').first()).toBeVisible();

  await page.getByLabel('Canal', { exact: true }).selectOption('SMS');
  await expect(page.getByText('No hay mensajes con esos filtros.')).toBeVisible();
  await page.getByLabel('Canal', { exact: true }).selectOption('WHATSAPP');
  await page.getByLabel('Estado', { exact: true }).selectOption({ label: 'No enviadas (omitidas o sin canal)' });
  const first = page.locator('tr.clickable').first();
  await expect(first).toContainText('No enviada: sin canal configurado');
  await expect(first.locator('.mono').first()).toContainText('•••', { timeout: 5000 }); // destinatario enmascarado

  await first.click();
  await expect(page.getByText('Detalle del mensaje')).toBeVisible();
  await expect(page.getByText('El canal no está configurado: no se envió ningún mensaje').first()).toBeVisible();
  await expect(page.getByRole('heading', { name: 'Texto' })).toBeVisible();
  await expect(page.getByText('Todavía no hay eventos de entrega.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Reintentar' })).toBeVisible();
});

test('envío manual: sin credenciales del canal se rechaza con el motivo y no se simula nada', async ({ page }) => {
  await login(page, RECEPCION);
  await open(page);
  await page.getByRole('button', { name: 'Nuevo mensaje' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nuevo mensaje' });
  await expect(dialog.getByRole('button', { name: 'Enviar' })).toBeDisabled();
  await dialog.getByLabel('Buscar solicitud').fill('SOL-0000');
  await dialog.getByRole('button', { name: 'Buscar' }).click();
  await dialog.locator('.pick-list button').first().click();
  await dialog.getByLabel('Canal').selectOption('SMS');
  await expect(dialog.getByRole('note', { name: 'Texto de la plantilla' })).toBeVisible();
  await dialog.getByRole('button', { name: 'Enviar' }).click();
  await expect(dialog.getByRole('alert')).toContainText('El canal no está configurado');
  await dialog.getByRole('button', { name: 'Cancelar' }).click();
  await expect(page.getByText('Mensaje en cola')).toHaveCount(0);
});

test('plantillas y ajustes: el administrador edita y queda confirmado; WhatsApp sin aprobar se ve como tal', async ({ page }) => {
  await login(page, ADMIN);
  await open(page);

  await page.getByRole('tab', { name: 'Plantillas' }).click();
  await expect(page.locator('tbody tr')).toHaveCount(21);
  await expect(page.getByText('Sin aprobar').first()).toBeVisible();
  const row = page.locator('tbody tr', { hasText: 'SMS' }).filter({ hasText: 'Cita confirmada' }).first();
  await row.getByRole('button', { name: 'Editar' }).click();
  const dialog = page.getByRole('dialog');
  await dialog.getByLabel('Texto').fill('Clinica Salud Divina: su cita {{code}} esta confirmada para el {{date}}.');
  await dialog.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText('Plantilla guardada.')).toBeVisible();
  await expect(page.locator('tbody tr', { hasText: 'esta confirmada para el' })).toContainText('v2');

  // Una variable no permitida se rechaza.
  await row.getByRole('button', { name: 'Editar' }).click();
  await page.getByRole('dialog').getByLabel('Texto').fill('Hola {{nombre_paciente}}, su cita {{code}}');
  await page.getByRole('dialog').getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('dialog').getByRole('alert')).toContainText('Variables no permitidas');
  await page.getByRole('dialog').getByRole('button', { name: 'Cancelar' }).click();

  await page.getByRole('tab', { name: 'Ajustes' }).click();
  await expect(page.getByText('Sin credenciales', { exact: true })).toHaveCount(3);
  await page.getByLabel('Recordatorios: horas antes de la cita').fill('12, 3');
  await page.getByRole('button', { name: 'Guardar ajustes' }).click();
  await expect(page.getByText('Ajustes guardados.')).toBeVisible();
  await page.getByLabel('Recordatorios: horas antes de la cita').fill('0');
  await page.getByRole('button', { name: 'Guardar ajustes' }).click();
  await expect(page.getByRole('alert')).toBeVisible();
});

test('permisos: recepción ve y envía pero no edita; consulta no ve el módulo', async ({ page }) => {
  await login(page, RECEPCION);
  await open(page);
  await page.getByRole('tab', { name: 'Plantillas' }).click();
  await expect(page.locator('tbody tr').first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Editar' })).toHaveCount(0);
  await page.getByRole('tab', { name: 'Ajustes' }).click();
  await expect(page.getByLabel('Recordatorios: horas antes de la cita')).toBeDisabled();
  await expect(page.getByRole('button', { name: 'Guardar ajustes' })).toHaveCount(0);
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();

  await login(page, CONSULTA);
  await expect(page.getByRole('link', { name: 'Comunicaciones', exact: true })).toHaveCount(0);
  await page.goto('/admisiones/comunicaciones');
  await expect(page.getByRole('heading', { name: 'Inicio' })).toBeVisible();
});
