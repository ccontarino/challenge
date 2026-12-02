import { pool } from '../lib/db.js';
import { signToken } from '../lib/auth.js';
import { makeOrderEvents, send } from '../sim/simulator.js';

// make demo: recorrido feliz con los datos sembrados. Pensado para mirarlo
// con la terminal y la consola abiertas en el navegador.

const API = process.env.API_URL ?? 'http://localhost:3000';
const PUBLIC = process.env.PUBLIC_URL ?? 'http://localhost:3000';
const STORE = 'AR-001';
const AUTO = 'AR-002';
const PAUSE_S = Number(process.env.DEMO_PAUSE_S ?? 3);

const kitchen = signToken({ role: 'kitchen', storeId: STORE, sub: `demo@${STORE}` });
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const step = async (n: number, text: string) => { console.log(`\n${n}. ${text}`); await sleep(PAUSE_S * 1000); };

async function post(path: string, body: unknown, token = kitchen) {
  const r = await fetch(`${API}${path}`, { method: 'POST', headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' }, body: JSON.stringify(body) });
  return r.json() as Promise<any>;
}
async function newOrder(store = STORE) {
  const [ev] = makeOrderEvents(store, { cancel: false, cancelFirst: false, prefix: 'demo' });
  const r = await send(API, ev);
  console.log(`   orden ${ev.orderId} de ${ev.payload.customerName}: ${ev.payload.items.map((i) => `${i.qty}× ${i.name}`).join(', ')} → ${r.outcome}`);
  return ev.orderId;
}

async function main() {
  console.log('Recorrido de Cocina en Línea. Abrí en el navegador:');
  console.log(`   Terminal de cocina:     ${PUBLIC}/#/terminal/${STORE}`);
  console.log(`   Consola de operaciones: ${PUBLIC}/#/ops`);
  console.log('   (tocá la terminal una vez para que el navegador deje sonar la alarma)');

  await step(1, 'Entran tres órdenes en la parrilla. Suena la alarma.');
  const a = await newOrder(); const b = await newOrder(); const c = await newOrder();

  await step(2, 'La cocina acepta la primera con 20 minutos de cocina.');
  console.log('   →', (await post(`/api/orders/${a}/actions`, { action: 'accept', prepMinutes: 20 })).order.status);

  await step(3, 'Rechaza la segunda: falta un producto.');
  console.log('   →', (await post(`/api/orders/${b}/actions`, { action: 'reject', reason: 'Producto agotado' })).order.status);

  await step(4, 'La primera sale de la cocina y se entrega al repartidor.');
  console.log('   →', (await post(`/api/orders/${a}/actions`, { action: 'ready' })).order.status);
  console.log('   →', (await post(`/api/orders/${a}/actions`, { action: 'deliver' })).order.status);

  await step(5, 'El cliente de la tercera cancela.');
  const ev = { eventId: crypto.randomUUID(), type: 'order.cancelled' as const, orderId: c, storeId: STORE, occurredAt: new Date().toISOString(), payload: { reason: 'El cliente canceló' } };
  console.log('   →', (await send(API, ev)).outcome);

  await step(6, `En ${AUTO} la autoaceptación está prendida: la orden entra aceptada.`);
  await newOrder(AUTO);

  await step(7, 'Una orden nueva queda en el tablero para que la aceptes desde el navegador.');
  await newOrder();

  await step(8, 'La cocina pausa la tienda un momento y la reabre. Queda todo en la bitácora.');
  console.log('   →', (await post(`/api/stores/${STORE}/pause`, { reason: 'Se cortó el gas' })).status);
  await sleep(PAUSE_S * 1000);
  console.log('   →', (await post(`/api/stores/${STORE}/resume`, { reason: 'Volvió el gas' })).status);

  const tl = await pool.query('SELECT at, actor_type, actor_id, cause FROM store_timeline WHERE store_id = $1 ORDER BY at DESC LIMIT 4', [STORE]);
  console.log(`\nÚltimas entradas de la bitácora de ${STORE}:`);
  for (const r of tl.rows) console.log(`   ${r.at.toISOString().slice(11, 19)}  ${r.actor_type}:${r.actor_id}  ${r.cause}`);
  console.log('\nListo. Para ver las fallas: make chaos');
  await pool.end();
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
