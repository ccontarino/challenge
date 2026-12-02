import { test, expect } from '@playwright/test';
import { STORES, createOrder, openTerminal, resetStore } from './helpers';

// Como un navegador recién abierto: el audio queda bloqueado hasta que alguien toca la página.
test.use({ launchOptions: { executablePath: process.env.CHROME_PATH || undefined, args: ['--autoplay-policy=document-user-activation-required'] } });

test('si el navegador bloquea el audio se avisa, y un toque lo activa', async ({ page }) => {
  await resetStore(STORES.audio);
  await openTerminal(page, STORES.audio);
  const banner = page.locator('.banner.audio');
  await expect(banner).toContainText('El navegador bloqueó el sonido');

  await createOrder(STORES.audio, 'Juan Pablo');
  await expect(banner).toHaveClass(/urgent/); // con órdenes nuevas el aviso parpadea
  await expect(page).toHaveTitle(/\(\d+\) Nueva orden/); // y el título de la pestaña avisa

  await banner.click();
  await expect(page.locator('.banner.audio')).toHaveCount(0);
});
