import { test, expect } from '@playwright/test';
import { BASE, STORES, openTerminal, opsCommand, resetStore } from './helpers';

test.describe('Estado de la tienda y bitácora', () => {
  test('la cocina pausa y reabre; la consola muestra quién y por qué', async ({ page, context }) => {
    await resetStore(STORES.pause);
    await openTerminal(page, STORES.pause);
    await page.getByRole('button', { name: 'Pausar tienda' }).click();
    await page.getByRole('button', { name: 'Faltan insumos' }).click();
    await expect(page.locator('.banner.paused')).toContainText('La tienda está pausada');
    await page.getByRole('button', { name: 'Reabrir tienda' }).click();
    await expect(page.locator('.banner.paused')).toHaveCount(0);

    const ops = await context.newPage();
    await ops.goto('/#/ops');
    await ops.getByRole('row', { name: new RegExp(STORES.pause) }).click();
    const timeline = ops.locator('.timeline');
    await expect(timeline).toContainText('Faltan insumos');
    await expect(timeline).toContainText(`Persona: cocina@${STORES.pause}`);
    await expect(timeline).toContainText('Activa a Pausa manual');
  });

  test('operaciones suspende; la cocina no puede levantarla; operaciones la levanta', async ({ page, context }) => {
    await resetStore(STORES.suspend);
    await openTerminal(page, STORES.suspend);

    const ops = await context.newPage();
    await ops.goto('/#/ops');
    await ops.getByRole('row', { name: new RegExp(STORES.suspend) }).click();
    await ops.getByLabel('Motivo').fill('Reclamos de clientes en revisión');
    await ops.getByRole('button', { name: 'Suspender' }).click();
    await expect(ops.locator('.detail-msg')).toContainText('Tienda suspendida');

    await expect(page.locator('.banner.paused')).toContainText('Operaciones suspendió la tienda', { timeout: 15_000 });
    await expect(page.getByRole('button', { name: 'Reabrir tienda' })).toHaveCount(0);

    // Aunque la cocina llame a la API directo, no puede levantar una suspensión.
    const tok = await page.evaluate((s) => sessionStorage.getItem(`fogon-token:kitchen:${s}`), STORES.suspend);
    const res = await fetch(`${BASE}/api/stores/${STORES.suspend}/resume`, {
      method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: '{}',
    });
    expect(res.status).toBe(403);

    await ops.getByLabel('Motivo').fill('Revisión terminada');
    await ops.getByRole('button', { name: 'Levantar suspensión' }).click();
    await expect(page.locator('.banner.paused')).toHaveCount(0, { timeout: 15_000 });
    await expect(ops.locator('.timeline')).toContainText('Intento rechazado');
  });

  test('una terminal no puede tocar otra tienda: 403 y queda en la bitácora de la tienda atacada', async ({ page }) => {
    const target = STORES.pause;
    const tok = (await (await fetch(`${BASE}/api/dev/token?role=kitchen&storeId=${STORES.reject}`)).json()).token;
    const res = await fetch(`${BASE}/api/stores/${target}/pause`, {
      method: 'POST', headers: { authorization: `Bearer ${tok}`, 'content-type': 'application/json' }, body: JSON.stringify({ reason: 'x' }),
    });
    expect(res.status).toBe(403);
    expect(await opsCommand(target, 'lift', 'verificación')).toBe(200);

    await page.goto('/#/ops');
    await page.getByRole('row', { name: new RegExp(target) }).click();
    await expect(page.locator('.timeline')).toContainText(`Intento desde la tienda ${STORES.reject}`);
  });
});
