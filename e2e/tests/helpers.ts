import { randomUUID } from 'node:crypto';
import { expect, type BrowserContext, type Page } from '@playwright/test';

export const BASE = process.env.BASE_URL ?? 'http://localhost:3000';
const INGEST_KEY = process.env.INGEST_KEY ?? 'dev-ingest-key';

// Cada prueba usa su propia tienda para no compartir arriendos de alarma ni órdenes
// (el arriendo de un dispositivo dura 15 s después de su última señal).
export const STORES = {
  lifecycle: 'AR-008', reject: 'AR-009', tabs: 'AR-010', tabsFailover: 'AR-017', tabsAccept: 'AR-018', offline: 'AR-011',
  cancelFirst: 'AR-012', pause: 'AR-013', suspend: 'AR-015', audio: 'AR-016', autoAccept: 'AR-002',
} as const;

export interface OrderEv { orderId: string; storeId: string; customer: string }

export async function ingest(ev: unknown) {
  const res = await fetch(`${BASE}/api/ingest/events`, {
    method: 'POST', headers: { 'content-type': 'application/json', 'x-ingest-key': INGEST_KEY }, body: JSON.stringify(ev),
  });
  expect(res.status, 'la ingesta acepta el evento').toBe(200);
  return (await res.json()) as { outcome: string };
}

export async function createOrder(storeId: string, customer = 'Prueba E2E', items = [{ name: 'Empanada de carne', qty: 2 }]): Promise<OrderEv> {
  const orderId = `e2e-${randomUUID().slice(0, 8)}`;
  await ingest({
    eventId: randomUUID(), type: 'order.created', orderId, storeId, occurredAt: new Date().toISOString(),
    payload: { customerName: customer, items, totalCents: 150000 },
  });
  return { orderId, storeId, customer };
}

export async function cancelOrder(o: { orderId: string; storeId: string }) {
  return ingest({
    eventId: randomUUID(), type: 'order.cancelled', orderId: o.orderId, storeId: o.storeId,
    occurredAt: new Date().toISOString(), payload: { reason: 'El cliente canceló' },
  });
}

export async function opsToken(): Promise<string> {
  return (await (await fetch(`${BASE}/api/dev/token?role=ops&name=e2e`)).json()).token;
}

export async function opsCommand(storeId: string, cmd: 'pause' | 'suspend' | 'lift', reason: string) {
  const res = await fetch(`${BASE}/api/ops/stores/${storeId}/${cmd}`, {
    method: 'POST', headers: { authorization: `Bearer ${await opsToken()}`, 'content-type': 'application/json' },
    body: JSON.stringify({ reason }),
  });
  return res.status;
}

// Deja la tienda activa y sin órdenes nuevas pendientes, para empezar limpio.
export async function resetStore(storeId: string) {
  await opsCommand(storeId, 'lift', 'Preparación de prueba E2E');
}

export const shortCode = (orderId: string) => orderId.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase();

export const ticket = (page: Page, o: OrderEv) =>
  page.locator('article.ticket', { has: page.locator('.ticket-code', { hasText: shortCode(o.orderId) }) });

export const column = (page: Page, name: 'new' | 'cooking' | 'ready') => page.locator(`.col-${name}`);

// Cuenta los tonos de alarma que genera cada pestaña (cada tono crea un oscilador).
export async function countAlarms(context: BrowserContext) {
  await context.addInitScript(() => {
    (window as any).__rings = 0;
    const orig = AudioContext.prototype.createOscillator;
    AudioContext.prototype.createOscillator = function (this: AudioContext) {
      (window as any).__rings++;
      return orig.call(this);
    };
  });
}
export const rings = (page: Page) => page.evaluate(() => (window as any).__rings as number);

export async function openTerminal(page: Page, storeId: string) {
  await page.goto(`/#/terminal/${storeId}`);
  await expect(page.locator('.pill.ok, .pill.warn')).toBeVisible({ timeout: 15_000 });
}
