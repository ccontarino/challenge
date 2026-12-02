import { pool } from '../lib/db.js';

// Datos sembrados: 3 países, 20 tiendas por país. Casi todas abren las 24 h
// para que la demo funcione a cualquier hora; algunas tienen horario real y
// una está siempre cerrada (para la falla 8).
//
// Borra todo lo anterior: es solo para desarrollo y demo.

const COUNTRIES = [
  { code: 'AR', name: 'Argentina', tz: 'America/Argentina/Buenos_Aires' },
  { code: 'CO', name: 'Colombia', tz: 'America/Bogota' },
  { code: 'MX', name: 'México', tz: 'America/Mexico_City' },
];

const KINDS = ['Parrilla', 'Pizzería', 'Taquería', 'Arepera', 'Sushi', 'Empanadas', 'Burger', 'Cocina', 'Pastas', 'Pollería'];
const NAMES = ['El Ceibo', 'La Esquina', 'Don Fermín', 'Las Tres Lunas', 'El Portal', 'Doña Rosa', 'Barrio Sur', 'El Molino', 'La Lumbre', 'Los Primos'];

const ALL_DAY = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [String(d), [['00:00', '23:59']]]));
const LUNCH_DINNER = Object.fromEntries([1, 2, 3, 4, 5, 6, 7].map((d) => [String(d), [['11:30', '15:30'], ['19:30', '00:30']]]));
const NEVER = {};

export const PER_COUNTRY = 20;
export const DEMO_STORE = 'AR-001';
export const CLOSED_STORE = 'AR-020';

async function main() {
  // --if-empty: lo usa docker compose al arrancar; no pisa datos existentes.
  if (process.argv.includes('--if-empty')) {
    const { rows } = await pool.query('SELECT count(*)::int AS n FROM stores');
    if (rows[0].n > 0) { console.log('ya hay datos sembrados; no se tocan'); await pool.end(); return; }
  }
  await pool.query(`TRUNCATE store_feed, inbox, orders, store_timeline, alerts, monitor_config, sim_silenced, stores, countries RESTART IDENTITY CASCADE`);
  await pool.query(`UPDATE monitor_state SET instance_id = NULL, up_since = NULL, last_pass_at = NULL, last_success_at = NULL, last_pass = NULL`);

  for (const c of COUNTRIES) {
    await pool.query('INSERT INTO countries(code, name, timezone) VALUES ($1,$2,$3)', [c.code, c.name, c.tz]);
    for (let i = 1; i <= PER_COUNTRY; i++) {
      const id = `${c.code}-${String(i).padStart(3, '0')}`;
      const name = `${KINDS[(i + c.code.charCodeAt(0)) % KINDS.length]} ${NAMES[(i * 3 + c.code.charCodeAt(1)) % NAMES.length]}`;
      const hours = id === CLOSED_STORE ? NEVER : i % 7 === 0 ? LUNCH_DINNER : ALL_DAY;
      await pool.query(
        `INSERT INTO stores(id, name, country, timezone, hours, auto_accept, default_prep_minutes)
         VALUES ($1,$2,$3,$4,$5,$6,$7)`,
        [id, id === DEMO_STORE ? 'Parrilla El Ceibo' : name, c.code, c.tz, JSON.stringify(hours), i === 2, 12 + (i % 4) * 3],
      );
    }
  }

  await pool.query(`INSERT INTO monitor_config(scope, value) VALUES ('default', $1)`, [
    JSON.stringify({ warnAfterS: 20, pauseAfterS: 40, brakePct: 30, brakeMinStores: 3 }),
  ]);

  console.log(`sembrado: ${COUNTRIES.length} países, ${COUNTRIES.length * PER_COUNTRY} tiendas. Tienda de demo: ${DEMO_STORE}`);
  await pool.end();
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((e) => { console.error(e); process.exit(1); });
}
