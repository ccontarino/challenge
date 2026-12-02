import { test, expect } from '@playwright/test';
import { STORES, cancelOrder, column, createOrder, openTerminal, resetStore, ticket } from './helpers';

test.describe('Terminal de cocina: ciclo de la orden', () => {
  test('una orden nueva aparece sola y recorre aceptada, lista y entregada', async ({ page }) => {
    await resetStore(STORES.lifecycle);
    await openTerminal(page, STORES.lifecycle);
    const o = await createOrder(STORES.lifecycle, 'Lucía', [{ name: 'Bife de chorizo', qty: 1 }]);

    const t = ticket(page, o);
    await expect(column(page, 'new').locator(t)).toBeVisible();
    await expect(t).toContainText('Lucía');
    await expect(t).toContainText('Bife de chorizo');
    await expect(t.locator('.fuse')).toContainText('Vence en');
    await expect(page).toHaveTitle(/Nueva orden/);

    await t.getByRole('radio', { name: '20' }).click();
    await t.getByRole('button', { name: 'Aceptar, 20 min' }).click();
    await expect(column(page, 'cooking').locator(t)).toBeVisible();
    await expect(t.locator('.cook-clock')).toContainText('Faltan 19:');

    await t.getByRole('button', { name: 'Marcar lista' }).click();
    await expect(column(page, 'ready').locator(t)).toBeVisible();

    await t.getByRole('button', { name: 'Entregada al repartidor' }).click();
    await expect(t).toHaveCount(0);
    await page.getByRole('button', { name: /Cerradas en las últimas 2 horas/ }).click();
    await expect(page.locator('.closed-list')).toContainText('Entregada');
  });

  test('rechazar pide un motivo y la orden queda cerrada con ese motivo', async ({ page }) => {
    await resetStore(STORES.reject);
    await openTerminal(page, STORES.reject);
    const o = await createOrder(STORES.reject, 'Mateo');
    const t = ticket(page, o);
    await t.getByRole('button', { name: 'Rechazar' }).click();
    await expect(t).toContainText('¿Por qué la rechazás?');
    await t.getByRole('button', { name: 'Producto agotado' }).click();
    await expect(t).toHaveCount(0);
    await page.getByRole('button', { name: /Cerradas en las últimas 2 horas/ }).click();
    await expect(page.locator('.closed-list li', { hasText: 'Mateo' }).first()).toContainText('Rechazada: Producto agotado');
  });

  test('con autoaceptación la orden entra directo a "En cocina"', async ({ page }) => {
    await openTerminal(page, STORES.autoAccept);
    await expect(page.getByLabel('Aceptar órdenes automáticamente')).toBeChecked();
    const o = await createOrder(STORES.autoAccept, 'Valentina');
    await expect(column(page, 'cooking').locator(ticket(page, o))).toBeVisible();
    await expect(ticket(page, o)).toContainText('Aceptada automáticamente');
  });

  test('la cancelación que llega antes que la creación nunca aparece como nueva', async ({ page }) => {
    await resetStore(STORES.cancelFirst);
    await openTerminal(page, STORES.cancelFirst);
    const o = { orderId: `e2e-cf-${Date.now()}`, storeId: STORES.cancelFirst, customer: 'Thiago' };
    await cancelOrder(o);
    const { randomUUID } = await import('node:crypto');
    const { ingest } = await import('./helpers');
    await ingest({
      eventId: randomUUID(), type: 'order.created', orderId: o.orderId, storeId: o.storeId,
      occurredAt: new Date().toISOString(), payload: { customerName: 'Thiago', items: [{ name: 'Tacos', qty: 3 }], totalCents: 1000 },
    });
    await page.waitForTimeout(2000);
    await expect(ticket(page, o)).toHaveCount(0);
    await page.getByRole('button', { name: /Cerradas en las últimas 2 horas/ }).click();
    await expect(page.locator('.closed-list li', { hasText: 'Thiago' }).first()).toContainText('Cancelada');
  });

  test('si el cliente cancela una orden nueva, sale del tablero', async ({ page }) => {
    await resetStore(STORES.cancelFirst);
    await openTerminal(page, STORES.cancelFirst);
    const o = await createOrder(STORES.cancelFirst, 'Camila');
    await expect(ticket(page, o)).toBeVisible();
    await cancelOrder(o);
    await expect(ticket(page, o)).toHaveCount(0);
  });
});
