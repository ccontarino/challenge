import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import type { OrderEvent } from '../domain/events.js';

// Simulador de órdenes. Emite order.created y order.cancelled contra la
// ingesta y puede maltratar la entrega a propósito.
//
//   npm run sim -- --store AR-001 --orders 10 --rate 2
//   npm run sim -- --store AR-001 --orders 20 --dup 10 --burst          # ráfaga, cada evento 10 veces
//   npm run sim -- --store AR-001 --orders 5 --cancel-ratio 1 --cancel-first
//   npm run sim -- --stores AR-001,AR-003 --orders 30 --shuffle --delay-ms 3000
//
// Parámetros:
//   --api URL            base de la API (por defecto http://localhost:3000)
//   --store / --stores   una tienda o lista separada por comas
//   --orders N           órdenes a crear (por tienda)
//   --rate R             órdenes por segundo en modo continuo (ignorado con --burst)
//   --dup K              enviar cada evento K veces
//   --shuffle            desordenar todos los eventos antes de enviarlos
//   --delay-ms D         retraso aleatorio 0..D por evento
//   --burst              mandar todo concurrentemente, sin pausa
//   --cancel-ratio P     fracción de órdenes que el cliente cancela (0..1)
//   --cancel-first       las canceladas mandan la cancelación antes que la creación
//   --quiet              no imprimir cada respuesta


const DISHES = [
  ['Bife de chorizo', 'Papas fritas', 'Provoleta'], ['Empanadas de carne', 'Empanadas de humita'],
  ['Milanesa napolitana', 'Puré'], ['Tacos al pastor', 'Agua de horchata'], ['Arepa reina pepiada'],
  ['Ramen tonkotsu', 'Gyozas'], ['Hamburguesa doble', 'Aros de cebolla'], ['Sorrentinos de jamón y queso'],
];
const NAMES = ['Lucía', 'Mateo', 'Valentina', 'Santiago', 'Camila', 'Benjamín', 'Martina', 'Thiago', 'Sofía', 'Juan Pablo'];
const NOTES = [undefined, undefined, 'sin cebolla', 'bien cocido', 'sin sal', 'aparte la salsa'];
const pick = <T>(xs: T[]) => xs[Math.floor(Math.random() * xs.length)];

export function makeOrderEvents(storeId: string, opts: { cancel: boolean; cancelFirst: boolean; prefix: string }): OrderEvent[] {
  const orderId = `${opts.prefix}-${randomUUID().slice(0, 8)}`;
  const now = Date.now();
  const created: OrderEvent = {
    eventId: randomUUID(), type: 'order.created', orderId, storeId,
    occurredAt: new Date(now).toISOString(),
    payload: {
      customerName: pick(NAMES),
      items: pick(DISHES).map((name) => ({ name, qty: 1 + Math.floor(Math.random() * 2), notes: pick(NOTES) })),
      totalCents: 500_00 + Math.floor(Math.random() * 3000_00),
    },
  };
  if (!opts.cancel) return [created];
  const cancelled: OrderEvent = {
    eventId: randomUUID(), type: 'order.cancelled', orderId, storeId,
    occurredAt: new Date(now + 1000).toISOString(), payload: { reason: 'El cliente canceló' },
  };
  return opts.cancelFirst ? [cancelled, created] : [created, cancelled];
}

export async function send(api: string, ev: OrderEvent) {
  for (let attempt = 1; ; attempt++) {
    try {
      const res = await fetch(`${api}/api/ingest/events`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', 'x-ingest-key': process.env.INGEST_KEY ?? 'dev-ingest-key' },
        body: JSON.stringify(ev),
      });
      const body = await res.json();
      // Al menos una vez: si el servidor pide reintento, reintentamos.
      if (res.status >= 500 && attempt < 5) { await sleep(200 * attempt); continue; }
      return body as { outcome: string };
    } catch (e) {
      if (attempt >= 5) throw e;
      await sleep(200 * attempt);
    }
  }
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

function shuffle<T>(xs: T[]): T[] {
  const out = [...xs];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(Math.random() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

async function main() {
  const { values: a } = parseArgs({
    options: {
      api: { type: 'string', default: process.env.API_URL ?? 'http://localhost:3000' },
      store: { type: 'string' },
      stores: { type: 'string' },
      orders: { type: 'string', default: '5' },
      rate: { type: 'string', default: '1' },
      dup: { type: 'string', default: '1' },
      shuffle: { type: 'boolean', default: false },
      'delay-ms': { type: 'string', default: '0' },
      burst: { type: 'boolean', default: false },
      'cancel-ratio': { type: 'string', default: '0' },
      'cancel-first': { type: 'boolean', default: false },
      quiet: { type: 'boolean', default: false },
      prefix: { type: 'string', default: 'sim' },
    },
  });
  const stores = (a.stores ?? a.store ?? 'AR-001').split(',').map((s) => s.trim());
  const n = Number(a.orders), dup = Number(a.dup), rate = Number(a.rate), delay = Number(a['delay-ms']);
  const cancelRatio = Number(a['cancel-ratio']);

  let events: OrderEvent[] = [];
  for (const storeId of stores) {
    for (let i = 0; i < n; i++) {
      events.push(...makeOrderEvents(storeId, { cancel: Math.random() < cancelRatio, cancelFirst: a['cancel-first']!, prefix: a.prefix! }));
    }
  }
  events = events.flatMap((e) => Array.from({ length: dup }, () => e));
  if (a.shuffle) events = shuffle(events);

  const tally: Record<string, number> = {};
  const one = async (ev: OrderEvent) => {
    if (delay > 0) await sleep(Math.random() * delay);
    const r = await send(a.api!, ev);
    tally[r.outcome] = (tally[r.outcome] ?? 0) + 1;
    if (!a.quiet) console.log(`${ev.type.padEnd(16)} ${ev.orderId} → ${r.outcome}`);
  };

  if (a.burst) {
    await Promise.all(events.map(one));
  } else {
    // Modo continuo: los eventos de una misma orden salen juntos, a "rate" órdenes por segundo.
    const perOrder = Math.max(1, Math.round(events.length / Math.max(1, n * stores.length)));
    for (let i = 0; i < events.length; i += perOrder) {
      await Promise.all(events.slice(i, i + perOrder).map(one));
      await sleep(1000 / rate);
    }
  }
  console.log(JSON.stringify({ sent: events.length, outcomes: tally }));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
