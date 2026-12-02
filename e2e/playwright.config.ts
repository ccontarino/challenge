import { defineConfig } from '@playwright/test';

// Pruebas de punta a punta contra el sistema levantado (make up).
// BASE_URL apunta a la API, que también sirve el frontend.
//   E2E_OFFLINE_S   segundos sin red de la terminal (por defecto 60, como pide el enunciado)
//   CHROME_PATH     usar un Chrome ya instalado en vez del de Playwright
export default defineConfig({
  testDir: './tests',
  timeout: 180_000,
  expect: { timeout: 10_000 },
  fullyParallel: false,
  workers: 1, // comparten la base y el monitor: en serie, para que no se pisen
  retries: 0,
  reporter: [['list'], ['html', { open: 'never', outputFolder: 'report' }]],
  use: {
    baseURL: process.env.BASE_URL ?? 'http://localhost:3000',
    viewport: { width: 1280, height: 860 },
    locale: 'es-AR',
    trace: 'retain-on-failure',
    screenshot: 'only-on-failure',
    launchOptions: {
      executablePath: process.env.CHROME_PATH || undefined,
      args: ['--autoplay-policy=no-user-gesture-required'],
    },
  },
});
