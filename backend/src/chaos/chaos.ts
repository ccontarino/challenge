import { execSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import { parseArgs } from 'node:util';
import { pool } from '../lib/db.js';
import { signToken } from '../lib/auth.js';
import { makeOrderEvents, send } from '../sim/simulator.js';
import type { OrderEvent } from '../domain/events.js';
import { HeadlessTerminal } from './terminal-client.js';

// make chaos: provoca cada una de las 8 fallas del enunciado contra el
// sistema levantado y verifica el resultado esperado.
//
//   npm run chaos                 # las 8
//   npm run chaos -- --only 1,5   # algunas
//
// Variables:
//   API_URL              http://localhost:3000
//   CHAOS_CTL            docker (por defecto) | local   cómo se detienen/arrancan redis y el monitor
//   CHAOS_OFFLINE_S      segundos sin red de la terminal (falla 4), por defecto 60
//   CHAOS_MONITOR_DOWN_S segundos con el monitor detenido (falla 7), por defecto 60; el enunciado pide 600

const { values: args } = parseArgs({ options: { only: { type: 'string' } } });
const API = process.env.API_URL ?? 'http://localhost:3000';
const CTL = process.env.CHAOS_CTL ?? 'docker';
const OFFLINE_S = Number(process.env.CHAOS_OFFLINE_S ?? 60);
const MONITOR_DOWN_S = Number(process.env.CHAOS_MONITOR_DOWN_S ?? 60);
const ROOT = process.env.CHAOS_ROOT ?? '..';

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
const sql = async <T = any>(q: string, p: unknown[] = []) => (await pool.query(q, p)).rows as T[];
const kitchen = (storeId: string, who = 'chaos') => signToken({ role: 'kitchen', storeId, sub: `${who}@${storeId}` });
const OPS = signToken({ role: 'ops', sub: 'chaos-ops' });
const t0 = Date.now();
const clock = () => `${String(Math.round((Date.now() - t0) / 1000)).padStart(4)} s`;
const say = (m: string) => console.log(`  ${clock()}  ${m}`);

// ─── Control de servicios ──────────────────────────────────────────────────
function ctl(action: 'stop' | 'start', svc: 'redis' | 'monitor') {
  const cmd = CTL === 'local'
    ? `${ROOT}/scripts/local-ctl.sh ${action} ${svc}`
    : `docker compose --project-directory ${ROOT} ${action} ${svc}`;
  say(`$ ${cmd}`);
  execSync(cmd, { stdio: 'ignore' });
}

async function http(method: string, path: string, token?: string, body?: unknown) {
  const res = await fetch(`${API}${path}`, {
    method,
    headers: { ...(token ? { authorization: `Bearer ${token}` } : {}), ...(body ? { 'content-type': 'application/json' } : {}) },
    body: body ? JSON.stringify(body) : undefined,
  });
  return { status: res.status, body: await res.json().catch(() => null) as any };
}

async function waitFor(what: string, cond: () => Promise<boolean>, timeoutMs: number, everyMs = 1000): Promise<boolean> {
  const end = Date.now() + timeoutMs;
  while (Date.now() < end) {
    if (await cond()) return true;
    await sleep(everyMs);
  }
  say(`(se agotó la espera: ${what})`);
  return false;
}

const openAlert = async (key: string) => (await sql('SELECT 1 FROM alerts WHERE key = $1 AND resolved_at IS NULL', [key])).length > 0;
const thresholds = async () => {
  const r = await sql(`SELECT value FROM monitor_config WHERE scope = 'default'`);
  return { warnAfterS: 20, pauseAfterS: 40, ...(r[0]?.value ?? {}) } as { warnAfterS: number; pauseAfterS: number };
};
const silence = (ids: string[]) => sql('INSERT INTO sim_silenced(store_id) SELECT unnest($1::text[]) ON CONFLICT DO NOTHING', [ids]);
const unsilence = (ids: string[]) => sql('DELETE FROM sim_silenced WHERE store_id = ANY($1)', [ids]);
const monitorChanges = (ids: string[], sinceIso: string) => sql(
  `SELECT store_id, to_status, cause FROM store_timeline
   WHERE store_id = ANY($1) AND at >= $2 AND actor_type = 'monitor' AND kind = 'status_change'`, [ids, sinceIso]);

// ─── Resultado ─────────────────────────────────────────────────────────────
interface Check { ok: boolean; text: string }
const results: { n: number; title: string; checks: Check[]; seconds: number }[] = [];
const check = (checks: Check[], ok: boolean, text: string) => { checks.push({ ok, text }); say(`${ok ? 'ok   ' : 'FALLA'} ${text}`); };

async function scenario(n: number, title: string, fn: (c: Check[]) => Promise<void>) {
  if (args.only && !args.only.split(',').map(Number).includes(n)) return;
  console.log(`\n▶ Falla ${n}: ${title}`);
  const checks: Check[] = [];
  const start = Date.now();
  try { await fn(checks); } catch (e) { check(checks, false, `error inesperado: ${(e as Error).stack ?? e}`); }
  results.push({ n, title, checks, seconds: Math.round((Date.now() - start) / 1000) });
}

// ─── Escenarios ────────────────────────────────────────────────────────────
async function main() {
  console.log(`make chaos contra ${API} (control: ${CTL})`);
  const health = await http('GET', '/api/health').catch(() => null);
  if (!health || health.status !== 200) { console.error('La API no responde. ¿Corriste make up y make seed?'); process.exit(2); }

  // Estado limpio: nadie silenciado, tiendas de la prueba activas.
  await unsilence((await sql('SELECT store_id FROM sim_silenced')).map((r) => r.store_id));
  for (const s of await sql(`SELECT id FROM stores WHERE status <> 'active'`)) {
    await http('POST', `/api/ops/stores/${s.id}/lift`, OPS, { reason: 'Preparación de make chaos' });
  }
  // La falla 8 corre de fondo durante todas las demás: la tienda cerrada calla desde ya.
  const CLOSED = 'AR-020';
  const closedSince = new Date().toISOString();
  await silence([CLOSED]);

  await scenario(1, 'ráfaga con cada evento repetido 10 veces', async (c) => {
    const store = 'AR-003';
    const term = new HeadlessTerminal(API, store, kitchen(store));
    await term.connect();
    const evs: OrderEvent[] = Array.from({ length: 20 }, () => makeOrderEvents(store, { cancel: false, cancelFirst: false, prefix: 'chaos1' })).flat();
    const burst = evs.flatMap((e) => Array.from({ length: 10 }, () => e)).sort(() => Math.random() - 0.5);
    say(`envío ${burst.length} eventos concurrentes (20 órdenes × 10)`);
    const outcomes = await Promise.all(burst.map((e) => send(API, e)));
    const created = outcomes.filter((o) => o.outcome.startsWith('created')).length;
    await sleep(1500);
    const ids = evs.map((e) => e.orderId);
    const rows = await sql('SELECT count(*)::int AS n FROM orders WHERE id = ANY($1)', [ids]);
    const feed = await sql(`SELECT order_id, count(*)::int AS n FROM store_feed WHERE order_id = ANY($1) GROUP BY order_id`, [ids]);
    term.disconnect();
    check(c, created === 20, `la ingesta creó ${created} órdenes de 200 entregas (esperado 20; el resto, duplicados)`);
    check(c, rows[0].n === 20, `hay ${rows[0].n} órdenes en la base`);
    check(c, feed.every((f) => f.n === 1), 'cada orden produjo un solo cambio en el feed de la tienda');
    const onBoard = term.visibleIds().filter((id) => ids.includes(id));
    check(c, onBoard.length === 20 && new Set(onBoard).size === 20, `la terminal muestra ${onBoard.length} órdenes, una por evento`);
  });

  await scenario(2, 'la cancelación llega antes que la creación', async (c) => {
    const store = 'AR-004';
    const term = new HeadlessTerminal(API, store, kitchen(store));
    await term.connect();
    const [cancel, create] = makeOrderEvents(store, { cancel: true, cancelFirst: true, prefix: 'chaos2' });
    const r1 = await send(API, cancel);
    await sleep(300);
    const r2 = await send(API, create);
    await sleep(1500);
    term.disconnect();
    const o = (await sql('SELECT status, has_creation FROM orders WHERE id = $1', [create.orderId]))[0];
    const wasNew = await sql(`SELECT 1 FROM store_feed WHERE order_id = $1 AND snapshot->>'status' = 'new'`, [create.orderId]);
    check(c, r1.outcome === 'cancel_tombstone' && r2.outcome === 'created_after_cancel', `ingesta: ${r1.outcome}, luego ${r2.outcome}`);
    check(c, o.status === 'cancelled' && o.has_creation, `la orden terminó ${o.status}`);
    check(c, wasNew.length === 0 && !term.sawNew.has(create.orderId), 'nunca estuvo en "nueva": la alarma no suena (la terminal solo suena con órdenes nuevas)');
  });

  await scenario(3, 'dos pestañas aceptan la misma orden a la vez', async (c) => {
    const store = 'AR-005';
    const [ev] = makeOrderEvents(store, { cancel: false, cancelFirst: false, prefix: 'chaos3' });
    await send(API, ev);
    const [a, b] = await Promise.all(['pestaña-1', 'pestaña-2'].map((who) =>
      http('POST', `/api/orders/${ev.orderId}/actions`, kitchen(store, who), { action: 'accept', prepMinutes: 15 })));
    say(`respuestas: ${a.status} applied=${a.body.applied} / ${b.status} applied=${b.body.applied}`);
    const applied = [a, b].filter((r) => r.body.applied === true).length;
    check(c, a.status === 200 && b.status === 200, 'las dos reciben 200, ninguna un error');
    check(c, applied === 1, 'exactamente una aplicó la aceptación');
    const loser = a.body.applied ? b : a;
    check(c, loser.body.order.status === 'accepted' && /ya está aceptada/.test(loser.body.message), `la otra ve la orden aceptada: "${loser.body.message}"`);
    const feed = await sql(`SELECT count(*)::int AS n FROM store_feed WHERE order_id = $1 AND snapshot->>'status' = 'accepted'`, [ev.orderId]);
    check(c, feed[0].n === 1, 'un solo cambio a "aceptada" en el feed');
  });

  await scenario(4, `la terminal pierde la red ${OFFLINE_S} s`, async (c) => {
    const store = 'AR-006';
    const tok = kitchen(store);
    const term = new HeadlessTerminal(API, store, tok);
    await term.connect();
    const [pre] = makeOrderEvents(store, { cancel: false, cancelFirst: false, prefix: 'chaos4' });
    await send(API, pre);
    await sleep(800);
    say('corto la conexión de la terminal');
    term.disconnect();
    await term.waitClosed();
    const during = Array.from({ length: 5 }, () => makeOrderEvents(store, { cancel: false, cancelFirst: false, prefix: 'chaos4' })).flat();
    const spread = (OFFLINE_S * 1000) / (during.length + 2);
    for (const e of during) { await send(API, e); await send(API, e); await sleep(spread); } // y cada uno duplicado
    await send(API, { eventId: randomUUID(), type: 'order.cancelled', orderId: pre.orderId, storeId: store, occurredAt: new Date().toISOString(), payload: { reason: 'El cliente canceló' } });
    await sleep(Math.max(0, OFFLINE_S * 1000 - spread * during.length));
    say('vuelve la red: la terminal reconecta (foto + flujo desde el cursor)');
    await term.connect();
    await sleep(1500);
    term.disconnect();
    const ids = during.map((e) => e.orderId);
    const visible = term.visibleIds();
    const missing = ids.filter((id) => !visible.includes(id));
    check(c, missing.length === 0, `las ${ids.length} órdenes que entraron sin red están en el tablero${missing.length ? ` (faltan ${missing})` : ''}`);
    check(c, visible.length === new Set(visible).size, 'sin duplicados en el tablero');
    check(c, term.board.get(pre.orderId)?.status === 'cancelled', 'la cancelación ocurrida durante el corte se refleja');
    const truth = await sql(`SELECT id, version FROM orders WHERE store_id = $1 AND has_creation AND (status IN ('new','accepted','ready') OR closed_at > now() - interval '2 hours')`, [store]);
    const drift = truth.filter((r) => term.board.get(r.id)?.version !== r.version);
    check(c, drift.length === 0, `el tablero coincide con la base orden por orden (${truth.length} órdenes)`);
  });

  await scenario(5, 'se cae el almacén de señales de presencia', async (c) => {
    const th = await thresholds();
    const since = new Date().toISOString();
    ctl('stop', 'redis');
    const alerted = await waitFor('alerta PRESENCE_STORE_UNREADABLE', () => openAlert('PRESENCE_STORE_UNREADABLE'), 20_000);
    check(c, alerted, 'el monitor emitió la alerta "no puedo leer las señales"');
    const waitS = th.pauseAfterS + 10;
    say(`espero ${waitS} s con Redis caído (más que el umbral de pausa de ${th.pauseAfterS} s)`);
    await sleep(waitS * 1000);
    const paused = await sql(`SELECT count(*)::int AS n FROM store_timeline WHERE at >= $1 AND actor_type = 'monitor' AND kind IN ('status_change','warning')`, [since]);
    check(c, paused[0].n === 0, `el monitor no avisó ni pausó a ninguna tienda (${paused[0].n} acciones)`);
    const health = await http('GET', '/api/health');
    check(c, health.body.checks.postgres === 'ok', 'las órdenes siguen funcionando (Postgres ok)');
    ctl('start', 'redis');
    const cleared = await waitFor('alerta resuelta', async () => !(await openAlert('PRESENCE_STORE_UNREADABLE')), 40_000);
    check(c, cleared, 'al volver Redis la alerta se cierra sola');
    await waitFor('presencia fresca', async () => !(await openAlert('PRESENCE_PIPELINE_STALE')), 30_000);
    const after = await monitorChanges((await sql('SELECT id FROM stores')).map((r) => r.id), since);
    check(c, after.length === 0, 'tampoco hubo pausas al volver');
  });

  await scenario(6, 'el 40 % de las tiendas de un país queda en silencio a la vez', async (c) => {
    const th = await thresholds();
    const list = (await http('GET', '/api/ops/stores', OPS)).body.stores as any[];
    const candidates = list.filter((s) => s.country === 'CO' && s.openNow && s.status === 'active').map((s) => s.id);
    const victims = candidates.slice(0, Math.ceil(candidates.length * 0.4));
    say(`silencio ${victims.length} de ${candidates.length} tiendas abiertas de CO`);
    const since = new Date().toISOString();
    await silence(victims);
    const braked = await waitFor('freno', () => openAlert('BRAKE_ENGAGED:CO'), (th.pauseAfterS + 25) * 1000);
    check(c, braked, 'el freno se activó y emitió la alerta BRAKE_ENGAGED:CO');
    // Seguimos hasta pasar de largo el umbral de pausa: ahí es donde, sin freno, se pausarían.
    const silentSince = new Date(since).getTime();
    await sleep(Math.max(0, silentSince + (th.pauseAfterS + 15) * 1000 - Date.now()));
    const paused = await monitorChanges(victims, since);
    check(c, paused.length === 0, `ninguna pausa automática (${paused.length})`);
    const held = await sql(`SELECT count(DISTINCT store_id)::int AS n FROM store_timeline WHERE store_id = ANY($1) AND kind = 'brake_held' AND at >= $2`, [victims, since]);
    check(c, held[0].n === victims.length, `la bitácora de cada tienda dice que su pausa quedó retenida por el freno (${held[0].n}/${victims.length})`);
    await unsilence(victims);
    const released = await waitFor('freno liberado', async () => !(await openAlert('BRAKE_ENGAGED:CO')), 30_000);
    check(c, released, 'al volver las señales el freno se libera solo');
  });

  await scenario(7, `el monitor se detiene ${MONITOR_DOWN_S} s`, async (c) => {
    const th = await thresholds();
    const store = 'MX-009';
    await silence([store]);
    say(`silencio ${store} y espero a que el monitor la avise`);
    await waitFor('aviso', async () => (await sql('SELECT warned_at FROM stores WHERE id = $1', [store]))[0].warned_at !== null, (th.warnAfterS + 15) * 1000);
    ctl('stop', 'monitor');
    const stopAt = Date.now();
    const detected = await waitFor('alerta MONITOR_STALE', () => openAlert('MONITOR_STALE'), Math.max(40, MONITOR_DOWN_S) * 1000);
    check(c, detected, `el vigilante detectó al monitor detenido a los ${Math.round((Date.now() - stopAt) / 1000)} s y alertó`);
    await sleep(Math.max(0, MONITOR_DOWN_S * 1000 - (Date.now() - stopAt)));
    const silentFor = Math.round((Date.now() - stopAt) / 1000) + th.warnAfterS;
    say(`la tienda lleva ~${silentFor} s en silencio, avisada antes del corte: sin protección se pausaría en la primera pasada`);
    const restartAt = new Date().toISOString();
    ctl('start', 'monitor');
    await sleep(12_000); // dos pasadas
    const early = await monitorChanges([store], restartAt);
    check(c, early.length === 0, 'en las primeras pasadas tras volver no pausó: no hay acciones atrasadas');
    const rewarn = await sql(`SELECT cause FROM store_timeline WHERE store_id = $1 AND kind = 'warning' AND at >= $2`, [store, restartAt]);
    check(c, rewarn.length === 1, `renovó el aviso y vuelve a contar la gracia: "${rewarn[0]?.cause ?? '—'}"`);
    const recovered = await waitFor('alerta resuelta', async () => !(await openAlert('MONITOR_STALE')), 30_000);
    check(c, recovered, 'la alerta MONITOR_STALE se cerró');
    const legit = await waitFor('pausa legítima', async () => (await monitorChanges([store], restartAt)).length > 0, (th.pauseAfterS + 10) * 1000);
    check(c, legit, 'cumplida la gracia observada, la pausa ocurre (el monitor sigue haciendo su trabajo)');
    await unsilence([store]);
    const back = await waitFor('reactivación', async () => (await sql('SELECT status FROM stores WHERE id = $1', [store]))[0].status === 'active', 30_000);
    check(c, back, 'al volver la señal se reactivó sola');
  });

  await scenario(8, 'una tienda cerrada por horario queda en silencio', async (c) => {
    const th = await thresholds();
    const elapsed = (Date.now() - new Date(closedSince).getTime()) / 1000;
    if (elapsed < th.pauseAfterS + 10) {
      say(`espero ${Math.ceil(th.pauseAfterS + 10 - elapsed)} s más`);
      await sleep((th.pauseAfterS + 10 - elapsed) * 1000);
    }
    const s = (await http('GET', '/api/ops/stores', OPS)).body.stores.find((x: any) => x.id === CLOSED);
    say(`${CLOSED}: ${s.openNow ? 'abierta' : 'cerrada'} por horario, última señal ${s.lastSeenAt ?? 'nunca'}, ${Math.round(elapsed)} s callada`);
    const tl = await sql(`SELECT kind FROM store_timeline WHERE store_id = $1 AND at >= $2 AND kind IN ('warning','status_change')`, [CLOSED, closedSince]);
    check(c, !s.openNow, 'la tienda está cerrada según su horario');
    check(c, s.status === 'active' && tl.length === 0, 'no recibió aviso ni pausa');
    await unsilence([CLOSED]);
  });

  // ─── Resumen ─────────────────────────────────────────────────────────────
  console.log('\nResumen');
  let allOk = true;
  for (const r of results) {
    const ok = r.checks.length > 0 && r.checks.every((c) => c.ok);
    allOk &&= ok;
    console.log(`  ${ok ? 'PASA ' : 'FALLA'}  ${r.n}. ${r.title}  (${r.seconds} s)`);
  }
  await pool.end();
  process.exit(allOk ? 0 : 1);
}

main().catch(async (e) => { console.error(e); await pool.end(); process.exit(1); });
