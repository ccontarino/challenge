import { pool, withTx, type Tx } from '../lib/db.js';
import { log } from '../lib/log.js';
import { decideStoreCommand, type ActorType, type StoreCommand, type StoreStatus } from '../domain/store.js';
import { isOpenAt } from '../domain/schedule.js';

export interface TimelineEntry {
  kind: 'status_change' | 'warning' | 'warning_cleared' | 'brake_held' | 'denied';
  fromStatus?: string | null;
  toStatus?: string | null;
  actorType: ActorType;
  actorId: string;
  cause: string;
  evidence?: Record<string, unknown>;
}

export async function addTimeline(q: Tx | typeof pool, storeId: string, e: TimelineEntry): Promise<void> {
  await q.query(
    `INSERT INTO store_timeline(store_id, kind, from_status, to_status, actor_type, actor_id, cause, evidence)
     VALUES ($1,$2,$3,$4,$5,$6,$7,$8)`,
    [storeId, e.kind, e.fromStatus ?? null, e.toStatus ?? null, e.actorType, e.actorId, e.cause, JSON.stringify(e.evidence ?? {})],
  );
}

export type CommandResult =
  | { ok: true; applied: boolean; status: StoreStatus }
  | { ok: false; httpStatus: 403 | 404 | 409 | 422; code: string; message: string };

// Cambia el estado de una tienda y lo deja en la bitácora en la misma
// transacción: no hay cambio de estado sin su porqué.
export async function runStoreCommand(
  storeId: string,
  cmd: StoreCommand,
  actor: { type: ActorType; id: string },
  cause: string,
  evidence: Record<string, unknown> = {},
  expectedFrom?: StoreStatus,
): Promise<CommandResult> {
  if (!cause.trim()) return { ok: false, httpStatus: 422, code: 'CAUSE_REQUIRED', message: 'Indica el motivo del cambio.' };
  return withTx(async (tx) => {
    const r = await tx.query('SELECT status FROM stores WHERE id = $1 FOR UPDATE', [storeId]);
    if (r.rowCount === 0) return { ok: false, httpStatus: 404, code: 'STORE_NOT_FOUND', message: 'La tienda no existe.' };
    const from = r.rows[0].status as StoreStatus;
    // El monitor decide sobre una foto; si el estado cambió desde entonces
    // (alguien la pausó a mano), no aplica su decisión vieja.
    if (expectedFrom && from !== expectedFrom) return { ok: true, applied: false, status: from };

    const d = decideStoreCommand(from, cmd, actor.type);
    if (d.kind === 'already') return { ok: true, applied: false, status: from };
    if (d.kind === 'forbidden' || d.kind === 'error') {
      await addTimeline(tx, storeId, { kind: 'denied', fromStatus: from, actorType: actor.type, actorId: actor.id, cause: `${cmd} rechazado: ${d.message}` });
      return { ok: false, httpStatus: d.kind === 'forbidden' ? 403 : 409, code: d.kind === 'forbidden' ? 'FORBIDDEN' : 'INVALID_STORE_TRANSITION', message: d.message };
    }
    await tx.query(
      `UPDATE stores SET status = $2, status_changed_at = now(), warned_at = NULL, version = version + 1 WHERE id = $1`,
      [storeId, d.to],
    );
    await addTimeline(tx, storeId, { kind: 'status_change', fromStatus: from, toStatus: d.to, actorType: actor.type, actorId: actor.id, cause, evidence });
    log('info', 'store_status_changed', { storeId, from, to: d.to, actor, cause });
    return { ok: true, applied: true, status: d.to };
  });
}

// Lectura de una tienda con su presencia calculada.
export function presenceLabel(status: StoreStatus, lastSeenMs: number | null, warnAfterS: number, nowMs = Date.now()) {
  if (status !== 'active') return status;
  if (lastSeenMs === null || nowMs - lastSeenMs > warnAfterS * 1000) return 'silent';
  return 'connected';
}

export async function getStore(storeId: string) {
  const { rows } = await pool.query('SELECT * FROM stores WHERE id = $1', [storeId]);
  if (!rows[0]) return null;
  const s = rows[0];
  return { ...s, open_now: isOpenAt(s.hours, s.timezone, new Date()) };
}

export async function getTimeline(storeId: string, limit = 100) {
  const { rows } = await pool.query(
    'SELECT * FROM store_timeline WHERE store_id = $1 ORDER BY at DESC, id DESC LIMIT $2',
    [storeId, limit],
  );
  return rows;
}

// ─── Alertas ────────────────────────────────────────────────────────────────

export async function raiseAlert(key: string, severity: 'warning' | 'critical', message: string, details: Record<string, unknown> = {}) {
  const r = await pool.query(
    `INSERT INTO alerts(key, severity, message, details) VALUES ($1,$2,$3,$4)
     ON CONFLICT (key) WHERE resolved_at IS NULL
     DO UPDATE SET last_seen_at = now(), occurrences = alerts.occurrences + 1, message = EXCLUDED.message, details = EXCLUDED.details
     RETURNING occurrences`,
    [key, severity, message, JSON.stringify(details)],
  );
  if (r.rows[0].occurrences === 1) log('warn', 'ALERT_OPENED', { key, severity, message, details });
}

export async function resolveAlerts(keys: string[] | ((key: string) => boolean)) {
  const open = (await pool.query('SELECT id, key FROM alerts WHERE resolved_at IS NULL')).rows;
  const toClose = open.filter((a) => (Array.isArray(keys) ? keys.includes(a.key) : keys(a.key)));
  for (const a of toClose) {
    await pool.query('UPDATE alerts SET resolved_at = now() WHERE id = $1', [a.id]);
    log('info', 'ALERT_RESOLVED', { key: a.key });
  }
}
