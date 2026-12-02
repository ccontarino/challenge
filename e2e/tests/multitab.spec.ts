import { test, expect } from '@playwright/test';
import { STORES, column, countAlarms, createOrder, openTerminal, resetStore, rings, ticket } from './helpers';

test.describe('Varias pestañas de la misma tienda', () => {
  test('suena una sola alarma y la otra pestaña dice dónde suena', async ({ context }) => {
    await resetStore(STORES.tabs);
    await countAlarms(context);
    const a = await context.newPage();
    const b = await context.newPage();
    await openTerminal(a, STORES.tabs);
    await openTerminal(b, STORES.tabs);

    await createOrder(STORES.tabs, 'Sofía');
    await a.waitForTimeout(6000);
    const [ra, rb] = [await rings(a), await rings(b)];
    expect(ra > 0 !== rb > 0, `una sola pestaña suena (A=${ra}, B=${rb})`).toBe(true);
    const follower = ra > 0 ? b : a;
    await expect(follower.getByText('Esta tienda ya está abierta en otra pestaña; la alarma suena allá.')).toBeVisible();
  });

  test('si se cierra la pestaña que suena, la otra toma la alarma', async ({ context }) => {
    await resetStore(STORES.tabsFailover);
    await countAlarms(context);
    const a = await context.newPage();
    await openTerminal(a, STORES.tabsFailover);
    const b = await context.newPage();
    await openTerminal(b, STORES.tabsFailover);
    await createOrder(STORES.tabsFailover, 'Benjamín');
    await a.waitForTimeout(4000);
    const leader = (await rings(a)) > 0 ? a : b;
    const other = leader === a ? b : a;
    const before = await rings(other);
    await leader.close();
    await other.waitForTimeout(5000);
    expect(await rings(other)).toBeGreaterThan(before);
    await expect(other.getByText('la alarma suena allá')).toHaveCount(0);
  });

  test('dos pestañas aceptan la misma orden a la vez: una acepta, la otra la ve aceptada sin error', async ({ context }) => {
    await resetStore(STORES.tabsAccept);
    const a = await context.newPage();
    const b = await context.newPage();
    await openTerminal(a, STORES.tabsAccept);
    await openTerminal(b, STORES.tabsAccept);
    const o = await createOrder(STORES.tabsAccept, 'Martina');
    await expect(ticket(a, o)).toBeVisible();
    await expect(ticket(b, o)).toBeVisible();

    // Clic en las dos a la vez (por JS: un clic "humano" esperaría a que el botón de la otra desaparezca).
    const click = (code: string) => {
      const t = [...document.querySelectorAll('article.ticket')].find((x) => x.querySelector('.ticket-code')?.textContent === code);
      (t?.querySelector('button.primary') as HTMLButtonElement).click();
    };
    const code = await ticket(a, o).locator('.ticket-code').innerText();
    await Promise.all([a.evaluate(click, code), b.evaluate(click, code)]);

    for (const p of [a, b]) {
      await expect(column(p, 'cooking').locator(ticket(p, o))).toHaveCount(1);
      await expect(p.locator('.toast.error')).toHaveCount(0);
    }
  });
});
