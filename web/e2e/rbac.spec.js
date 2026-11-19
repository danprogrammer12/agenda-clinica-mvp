// Usuarios, perfiles, permisos y asignaciones (RBAC) en un navegador real.
// Demuestra que la interfaz sigue al servidor: un perfil personalizado limitado solo muestra lo que el catálogo le concede.
import { test, expect } from '@playwright/test';

const ADMIN = ['admin01', 'Admin01*Demo'];
const RECEPCION = ['admision01', 'Admision01*Demo'];
const PASSWORD = 'Prueba*12345';
const tag = Date.now().toString(36);

async function login(page, [user, pass]) {
  await page.goto('/admisiones');
  await page.getByLabel('Usuario').fill(user);
  await page.getByLabel('Contraseña').fill(pass);
  await page.getByRole('button', { name: 'Ingresar' }).click();
}

const nav = (page) => page.getByRole('navigation', { name: 'Panel administrativo' });

test('administración RBAC: perfil personalizado, usuario con alcance y menú limitado', async ({ page }, info) => {
  await login(page, ADMIN);
  await nav(page).getByRole('link', { name: 'Usuarios y permisos' }).click();
  await expect(page.getByRole('heading', { name: 'Usuarios y permisos' })).toBeVisible();
  for (const tab of ['Usuarios', 'Perfiles', 'Permisos', 'Asignaciones']) await expect(page.getByRole('tab', { name: tab })).toBeVisible();

  // B. Perfiles: los iniciales están protegidos y no se editan
  await page.getByRole('tab', { name: 'Perfiles' }).click();
  const admin = page.locator('.profile-card', { hasText: 'Administrador institucional' });
  await expect(admin.getByText('Protegido')).toBeVisible();
  await expect(admin.getByRole('button', { name: 'Editar' })).toHaveCount(0);
  await expect(page.locator('.profile-card', { hasText: 'Auditor / Consulta' })).toBeVisible();
  await page.screenshot({ path: `e2e/test-results/rbac-perfiles-${info.project.name}.png`, fullPage: true });

  // Crear un perfil personalizado: los permisos protegidos aparecen bloqueados
  await page.getByRole('button', { name: 'Nuevo perfil personalizado' }).click();
  const dialog = page.getByRole('dialog', { name: 'Nuevo perfil personalizado' });
  await dialog.getByLabel('Nombre del perfil').fill(`Solo lectura ${tag}`);
  await expect(dialog.getByRole('checkbox', { name: /users:manage/ })).toBeDisabled();
  await expect(dialog.getByRole('checkbox', { name: /appointments:manage/ })).toBeDisabled();
  await dialog.getByRole('checkbox', { name: /appointments:read/ }).check();
  await dialog.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`Perfil «Solo lectura ${tag}» creado.`)).toBeVisible();
  await expect(page.locator('.profile-card', { hasText: `Solo lectura ${tag}` }).getByText('Personalizado')).toBeVisible();

  // C. Permisos: catálogo de solo lectura
  await page.getByRole('tab', { name: 'Permisos' }).click();
  await expect(page.getByRole('cell', { name: 'users:manage', exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: /Nuevo permiso/i })).toHaveCount(0);
  await page.screenshot({ path: `e2e/test-results/rbac-permisos-${info.project.name}.png`, fullPage: true });

  // A. Usuarios: crear una persona con el perfil personalizado y alcance de toda la institución
  await page.getByRole('tab', { name: 'Usuarios' }).click();
  await page.getByRole('button', { name: 'Nuevo usuario' }).click();
  const user = page.getByRole('dialog', { name: 'Nuevo usuario' });
  const username = `qa_ui_${tag}`;
  await user.getByLabel('Usuario').fill(username);
  await user.getByLabel('Nombre completo').fill('Persona de prueba RBAC');
  await user.getByRole('checkbox', { name: /Admisiones/ }).uncheck();
  await user.getByRole('checkbox', { name: new RegExp(`Solo lectura ${tag}`) }).check();
  await user.getByLabel('Contraseña inicial').fill(PASSWORD);
  await user.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`Usuario ${username} creado.`)).toBeVisible();
  await expect(page.getByRole('row', { name: new RegExp(username) }).getByText('Toda la institución')).toBeVisible();
  await page.screenshot({ path: `e2e/test-results/rbac-usuarios-${info.project.name}.png`, fullPage: true });

  // D. Asignaciones: cambiar el alcance a una sede concreta (la de demostración)
  await page.getByRole('tab', { name: 'Asignaciones' }).click();
  await page.getByRole('row', { name: new RegExp(username) }).getByRole('button', { name: 'Cambiar alcance' }).click();
  const scope = page.getByRole('dialog', { name: `Alcance de ${username}` });
  await scope.getByLabel('Solo sedes y agendas concretas').check();
  await scope.getByRole('checkbox').first().check();
  await scope.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByText(`Alcance de ${username} actualizado.`)).toBeVisible();
  await page.screenshot({ path: `e2e/test-results/rbac-asignaciones-${info.project.name}.png`, fullPage: true });

  // La persona nueva ve solo lo que su perfil concede: solicitudes sí; pacientes, comunicaciones y administración no
  await page.getByRole('button', { name: 'Cerrar sesión' }).click();
  await login(page, [username, PASSWORD]);
  await expect(nav(page).getByRole('link', { name: 'Solicitudes y citas' })).toBeVisible();
  for (const hidden of ['Pacientes', 'Comunicaciones', 'Conversaciones', 'Usuarios y permisos', 'Servicios', 'Sedes']) {
    await expect(nav(page).getByRole('link', { name: hidden })).toHaveCount(0);
  }
  // Y aunque escriba la dirección a mano, el servidor y la ruta lo devuelven al inicio
  await page.goto('/admisiones/usuarios');
  await expect(page.getByRole('heading', { name: 'Usuarios y permisos' })).toHaveCount(0);
});

test('Recepción no ve la administración de usuarios ni las agendas', async ({ page }) => {
  await login(page, RECEPCION);
  await expect(nav(page).getByRole('link', { name: 'Solicitudes y citas' })).toBeVisible();
  await expect(nav(page).getByRole('link', { name: 'Usuarios y permisos' })).toHaveCount(0);
  await expect(nav(page).getByRole('link', { name: 'Profesionales' })).toHaveCount(0);
  await page.goto('/admisiones/usuarios');
  await expect(page.getByRole('heading', { name: 'Usuarios y permisos' })).toHaveCount(0);
});
