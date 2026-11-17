import { defineConfig, devices } from '@playwright/test';

// Pruebas de extremo a extremo (interfaz real en un navegador real).
// No descarga navegadores: usa el Chrome o Edge instalados (E2E_BROWSER_CHANNEL para elegir).
// El servidor de pruebas (server/test/e2e-server.js) levanta una base TEMPORAL con datos ficticios.
const PORT = Number(process.env.E2E_PORT || 4310);
const channel = process.env.E2E_BROWSER_CHANNEL || (process.platform === 'win32' ? 'msedge' : 'chrome');

export default defineConfig({
  testDir: './e2e',
  timeout: 60_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1,
  retries: process.env.CI ? 1 : 0,
  reporter: [['list']],
  outputDir: './e2e/test-results',
  use: {
    baseURL: `http://127.0.0.1:${PORT}`,
    channel,
    locale: 'es-CO',
    timezoneId: 'America/Bogota',
    trace: 'retain-on-failure',
  },
  projects: [
    { name: 'escritorio', use: { ...devices['Desktop Chrome'], channel }, testIgnore: /(movil|capturas).spec.js/ },
    { name: 'movil', use: { ...devices['Pixel 7'], channel }, testMatch: /(movil|capturas)\.spec\.js/ },
  ],
  webServer: {
    command: 'node ../server/test/e2e-server.js',
    url: `http://127.0.0.1:${PORT}/api/health/ready`,
    timeout: 180_000,
    reuseExistingServer: false,
    env: { E2E_PORT: String(PORT) },
  },
});
