import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { config } from '../lib/config.js';
import { log } from '../lib/log.js';
import { pool } from '../lib/db.js';
import { makeRedis } from '../lib/redis.js';
import { isOpenAt } from '../domain/schedule.js';
import { decideMonitorPass, resolveThresholds, type MonitorAction, type StoreSnapshot } from '../domain/monitor.js';
import { readAllHeartbeats } from '../services/presence.js';
import { addTimeline, raiseAlert, resolveAlerts, runStoreCommand } from '../services/stores.js';

// Proceso del monitor de presencia.
//
// Varias réplicas pueden correr a la vez: solo actúa la que tiene el candado
// consultivo de Postgres (pg_try_advisory_lock). El candado vive en una
// conexión dedicada; si el proceso muere, Postgres lo suelta y otra réplica
// lo toma en su siguiente intento.

const LOCK_ID = 727274; // "PRESENCIA" en un teclado de teléfono, más o menos
const instanceId = `monitor-${randomUUID().slice(0, 8)}`;
const redis = makeRedis();
redis.on('error', (e) => log('warn', 'redis_error', { error: String(e) }));

let leaderSince: Date | null = null;
let lockClient: pg.Client | null = null;
const heldByBrake = new Set<string>(); // para no repetir la misma entrada de bitácora en cada pasada

async function ensureLeadership(): Promise<boolean> {
  try {
    if (!lockClient) {
      lockClient = new pg.Client({ connectionString: config.databaseUrl });
      lockClient.on('error', () => { lockClient = null; leaderSince = null; });
      await lockClient.connect();
    }
    if (leaderSince) return true;
    const r = await lockClient.query('SELECT pg_try_advisory_lock($1) AS ok', [LOCK_ID]);
    if (r.rows[0].ok) {
      leaderSince = new Date();
      await pool.query('UPDATE monitor_state SET instance_id = $1, up_since = $2 WHERE id = 1', [instanceId, leaderSince]);
      log('info', 'monitor_leader', { instanceId });
    }
    return leaderSince !== null;
  } catch (e) {
    log('error', 'monitor_lock_failed', { error: String(e) });
    lockClient?.end().catch(() => {});
    lockClient = null; leaderSince = null;
    return false;
  }
}

async function pass(): Promise<void> {
  const passId = randomUUID().slice(0, 8);
  const now = new Date();

  const cfgRows = (await pool.query('SELECT scope, value FROM monitor_config')).rows;
  const { forCountry, problems } = resolveThresholds(cfgRows);
  if (problems.length) await raiseAlert('MONITOR_CONFIG_INVALID', 'warning', 'Hay umbrales inválidos; se usan valores seguros.', { problems });
  else await resolveAlerts(['MONITOR_CONFIG_INVALID']);

  const storesRows = (await pool.query('SELECT id, country, status, hours, timezone, warned_at FROM stores')).rows;

  let presence: { ok: true } | { ok: false; error: string } = { ok: true };
  let beats = new Map<string, number>();
  try {
    beats = await readAllHeartbeats(redis);
  } catch (e) {
    presence = { ok: false, error: String((e as Error).message ?? e) };
  }

  const stores: StoreSnapshot[] = storesRows.map((s) => ({
    id: s.id, country: s.country, status: s.status,
    openNow: isOpenAt(s.hours, s.timezone, now),
    warnedAt: s.warned_at, lastSeenMs: beats.get(s.id) ?? null,
  }));

  const result = decideMonitorPass({ now, monitorUpSince: leaderSince!, presence, stores, thresholds: forCountry });

  for (const a of result.actions) await apply(a, passId);

  // Alertas propias del monitor: las que siguen vigentes se refrescan, las demás se cierran.
  const current = new Set(result.alerts.map((a) => a.key));
  for (const a of result.alerts) await raiseAlert(a.key, a.severity, a.message, a.details);
  await resolveAlerts((k) => (k.startsWith('PRESENCE_') || k.startsWith('BRAKE_ENGAGED:')) && !current.has(k));
  for (const id of [...heldByBrake]) {
    if (!result.actions.some((a) => a.type === 'brake_held' && a.storeId === id)) heldByBrake.delete(id);
  }

  await pool.query(
    'UPDATE monitor_state SET last_pass_at = $1, last_success_at = $1, last_pass = $2 WHERE id = 1',
    [now, JSON.stringify({ passId, instanceId, acted: result.acted, ...result.summary })],
  );
  if (result.actions.length || !result.acted) log('info', 'monitor_pass', { passId, acted: result.acted, ...result.summary });
}

async function apply(a: MonitorAction, passId: string) {
  const actor = { type: 'monitor' as const, id: instanceId };
  const evidence = { ...a.evidence, passId };
  switch (a.type) {
    case 'warn': {
      const r = await pool.query(`UPDATE stores SET warned_at = now() WHERE id = $1 AND status = 'active' RETURNING id`, [a.storeId]);
      if (r.rowCount) {
        await addTimeline(pool, a.storeId, {
          kind: 'warning', actorType: 'monitor', actorId: instanceId, evidence,
          cause: a.rewarn
            ? `Sigue en silencio; se renueva el aviso porque el monitor estuvo detenido y no observó el período de gracia`
            : `Sin señal de presencia hace ${a.evidence.silenceS ?? '∞'} s estando abierta (aviso a los ${a.evidence.warnAfterS} s)`,
        });
      }
      return;
    }
    case 'clear_warning': {
      const r = await pool.query('UPDATE stores SET warned_at = NULL WHERE id = $1 AND warned_at IS NOT NULL RETURNING id', [a.storeId]);
      if (r.rowCount) {
        const why = { signal_back: 'Volvió la señal de presencia', closed: 'La tienda cerró por horario', not_active: 'La tienda ya no está activa' }[a.cause];
        await addTimeline(pool, a.storeId, { kind: 'warning_cleared', actorType: 'monitor', actorId: instanceId, cause: why, evidence });
      }
      return;
    }
    case 'auto_pause':
      await runStoreCommand(a.storeId, 'auto_pause', actor,
        `Pausa automática: sin señal hace ${a.evidence.silenceS ?? '∞'} s estando abierta (límite ${a.evidence.pauseAfterS} s)`,
        evidence, 'active');
      return;
    case 'auto_resume':
      await runStoreCommand(a.storeId, 'auto_resume', actor, 'Volvió la señal de presencia; se levanta la pausa automática', evidence, 'auto_paused');
      return;
    case 'brake_held':
      if (heldByBrake.has(a.storeId)) return;
      heldByBrake.add(a.storeId);
      await addTimeline(pool, a.storeId, {
        kind: 'brake_held', actorType: 'monitor', actorId: instanceId, evidence,
        cause: `Pausa retenida por el freno de seguridad: se iban a pausar ${a.evidence.wouldPause} de ${a.evidence.openActive} tiendas abiertas en ${a.evidence.country}`,
      });
      return;
  }
}

async function loop() {
  log('info', 'monitor_started', { instanceId, intervalMs: config.monitorIntervalMs });
  for (;;) {
    const started = Date.now();
    if (await ensureLeadership()) {
      try {
        await pass();
      } catch (e) {
        // No se actualiza last_success_at: el vigilante lo va a notar.
        log('error', 'monitor_pass_failed', { error: String(e) });
      }
    }
    await new Promise((r) => setTimeout(r, Math.max(200, config.monitorIntervalMs - (Date.now() - started))));
  }
}

for (const sig of ['SIGTERM', 'SIGINT'] as const) {
  process.on(sig, () => { log('info', 'monitor_stopping', { instanceId }); process.exit(0); });
}
loop();
