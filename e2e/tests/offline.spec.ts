import { test, expect } from '@playwright/test';
import { STORES, cancelOrder, column, createOrder, openTerminal, resetStore, ticket } from './helpers';

const OFFLINE_S = Number(process.env.E2E_OFFLINE_S ?? 60);

test(`la terminal pierde la red ${OFFLINE_S} s y se pone al día sola, sin perder ni duplicar`, async ({ page, context }) => {
  test.setTimeout((OFFLINE_S + 90) * 1000);
  await resetStore(STORES.offline);
  await openTerminal(page, STORES.offline);
  const before = await createOrder(STORES.offline, 'Antes del corte');
  await expect(ticket(page, before)).toBeVisible();

  await context.setOffline(true);
  await expect(page.locator('.banner.offline')).toBeVisible();
  await expect(page.locator('.pill.bad')).toContainText('Sin conexión hace');
  await expect(ticket(page, before).getByRole('button', { name: /Aceptar/ })).toBeDisabled();

  // Mientras no hay red: tres órdenes nuevas (una repetida) y el cliente cancela la primera.
  const during = [await createOrder(STORES.offline, 'Corte 1'), await createOrder(STORES.offline, 'Corte 2'), await createOrder(STORES.offline, 'Corte 3')];
  await cancelOrder(before);
  await page.waitForTimeout(OFFLINE_S * 1000);
  await expect(page.locator('.banner.offline')).toContainText('Sin conexión hace');

  await context.setOffline(false);
  await expect(page.locator('.banner.offline')).toHaveCount(0, { timeout: 15_000 });
  for (const o of during) await expect(column(page, 'new').locator(ticket(page, o))).toHaveCount(1);
  await expect(ticket(page, before)).toHaveCount(0);

  const codes = await page.locator('.col-new .ticket-code').allInnerTexts();
  expect(new Set(codes).size, 'sin tickets duplicados').toBe(codes.length);
});
