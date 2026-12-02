import { pool } from '../lib/db.js';
import { log } from '../lib/log.js';
import { signToken } from '../lib/auth.js';

// Simulador de flota: hace de "terminal" de todas las tiendas sembradas y
// manda su señal de presencia por la API, como lo haría una tablet real.
// Las tiendas listadas en sim_silenced callan (así provocamos silencios en
// la demo y en make chaos). La tienda que tenga una terminal real abierta
// recibe las dos señales; no molesta.

const API = process.env.API_URL ?? 'http://localhost:3000';
const EVERY_MS = Number(process.env.FLEET_HEARTBEAT_MS ?? 5000);

async function tick() {
  const stores = (await pool.query('SELECT id FROM stores')).rows.map((r) => r.id as string);
  const silenced = new Set((await pool.query('SELECT store_id FROM sim_silenced')).rows.map((r) => r.store_id as string));
  let ok = 0, failed = 0;
  await Promise.all(stores.filter((id) => !silenced.has(id)).map(async (id) => {
    try {
      const res = await fetch(`${API}/api/stores/${id}/heartbeat`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', authorization: `Bearer ${signToken({ role: 'kitchen', storeId: id, sub: `fleet@${id}` })}` },
        body: JSON.stringify({ deviceId: `fleet-${id}`, wantsAlarm: false }),
      });
      if (res.ok) ok++; else failed++;
    } catch { failed++; }
  }));
  if (failed) log('warn', 'fleet_heartbeats_failed', { ok, failed, silenced: silenced.size });
}

async function main() {
  log('info', 'fleet_started', { api: API, everyMs: EVERY_MS });
  for (;;) {
    try { await tick(); } catch (e) { log('error', 'fleet_tick_failed', { error: String(e) }); }
    await new Promise((r) => setTimeout(r, EVERY_MS));
  }
}
main();
