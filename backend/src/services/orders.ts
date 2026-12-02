import { pool, withTx, type Tx } from '../lib/db.js';
import { config } from '../lib/config.js';
import { canCustomerCancel, decideKitchenAction, isValidPrepMinutes, type KitchenAction, type OrderStatus } from '../domain/order.js';
import type { OrderCancelled, OrderCreated, OrderEvent } from '../domain/events.js';

// ─── Foto de una orden tal como la ve la terminal ───────────────────────────

export interface OrderSnapshot {
  id: string;
  storeId: string;
  status: OrderStatus;
  version: number;
  customerName: string | null;
  items: { name: string; qty: number; notes?: string }[] | null;
  totalCents: number | null;
  placedAt: string | null;
  receivedAt: string | null;
  expiresAt: string | null;
  prepMinutes: number | null;
  acceptedAt: string | null;
  acceptedBy: string | null;
  readyAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
  hasCreation: boolean;
}

const iso = (d: Date | null) => (d ? d.toISOString() : null);

export function toSnapshot(r: any): OrderSnapshot {
  return {
    id: r.id, storeId: r.store_id, status: r.status, version: r.version,
    customerName: r.customer_name, items: r.items, totalCents: r.total_cents,
    placedAt: iso(r.placed_at), receivedAt: iso(r.received_at), expiresAt: iso(r.expires_at),
    prepMinutes: r.prep_minutes, acceptedAt: iso(r.accepted_at), acceptedBy: r.accepted_by,
    readyAt: iso(r.ready_at), closedAt: iso(r.closed_at), closeReason: r.close_reason,
    hasCreation: r.has_creation,
  };
}

// Cada cambio de una orden deja su foto en el feed de la tienda y avisa por
// NOTIFY. El NOTIFY se entrega al confirmar la transacción: si la transacción
// falla, nadie se entera de un cambio que no ocurrió.
async function publish(tx: Tx, row: any): Promise<void> {
  const snap = toSnapshot(row);
  const { rows } = await tx.query(
    'INSERT INTO store_feed(store_id, order_id, version, snapshot) VALUES ($1,$2,$3,$4) RETURNING seq',
    [row.store_id, row.id, row.version, JSON.stringify(snap)],
  );
  await tx.query('SELECT pg_notify($1, $2)', ['store_feed', `${row.store_id}|${rows[0].seq}`]);
}

// ─── Ingesta ────────────────────────────────────────────────────────────────

export type IngestOutcome =
  | 'created' | 'created_auto_accepted' | 'created_after_cancel'
  | 'cancelled' | 'cancel_tombstone' | 'cancel_ignored_closed'
  | 'duplicate_event' | 'duplicate_order';

export class UnknownStoreError extends Error {}

export async function ingest(ev: OrderEvent): Promise<IngestOutcome> {
  return withTx(async (tx) => {
    const store = await tx.query('SELECT id, auto_accept, default_prep_minutes FROM stores WHERE id = $1', [ev.storeId]);
    if (store.rowCount === 0) throw new UnknownStoreError(`Tienda desconocida: ${ev.storeId}`);

    // Deduplicación por eventId. Si ya estaba, la transacción no hace nada más.
    const fresh = await tx.query(
      `INSERT INTO inbox(event_id, type, order_id, store_id, occurred_at, outcome)
       VALUES ($1,$2,$3,$4,$5,'pending') ON CONFLICT (event_id) DO NOTHING RETURNING event_id`,
      [ev.eventId, ev.type, ev.orderId, ev.storeId, ev.occurredAt],
    );
    if (fresh.rowCount === 0) return 'duplicate_event';

    const outcome = ev.type === 'order.created'
      ? await applyCreated(tx, ev, store.rows[0])
      : await applyCancelled(tx, ev);
    await tx.query('UPDATE inbox SET outcome = $2 WHERE event_id = $1', [ev.eventId, outcome]);
    return outcome;
  });
}

async function applyCreated(tx: Tx, ev: OrderCreated, store: any): Promise<IngestOutcome> {
  const auto = store.auto_accept === true;
  const ins = await tx.query(
    `INSERT INTO orders(id, store_id, status, has_creation, customer_name, items, total_cents,
                        placed_at, received_at, expires_at, prep_minutes, accepted_at, accepted_by)
     VALUES ($1,$2,$3,true,$4,$5,$6,$7, now(), now() + make_interval(secs => $8),
             $9, CASE WHEN $10 THEN now() END, CASE WHEN $10 THEN 'autoaceptación' END)
     ON CONFLICT (id) DO NOTHING RETURNING *`,
    [ev.orderId, ev.storeId, auto ? 'accepted' : 'new', ev.payload.customerName, JSON.stringify(ev.payload.items),
      ev.payload.totalCents, ev.occurredAt, config.orderExpireS, auto ? store.default_prep_minutes : null, auto],
  );
  if (ins.rowCount === 1) {
    await publish(tx, ins.rows[0]);
    return auto ? 'created_auto_accepted' : 'created';
  }

  // Ya existía una fila para esta orden.
  const cur = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [ev.orderId])).rows[0];
  if (cur.has_creation) return 'duplicate_order'; // otra creación con distinto eventId: la ignoramos

  // La cancelación llegó primero y dejó una lápida. Completamos los datos pero
  // la orden sigue cancelada: nunca pasa por 'new', así que nunca suena.
  const upd = await tx.query(
    `UPDATE orders SET has_creation = true, customer_name = $2, items = $3, total_cents = $4,
            placed_at = $5, received_at = now(), version = version + 1, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [ev.orderId, ev.payload.customerName, JSON.stringify(ev.payload.items), ev.payload.totalCents, ev.occurredAt],
  );
  await publish(tx, upd.rows[0]);
  return 'created_after_cancel';
}

async function applyCancelled(tx: Tx, ev: OrderCancelled): Promise<IngestOutcome> {
  const reason = ev.payload?.reason ?? 'Cancelada por el cliente';
  const ins = await tx.query(
    `INSERT INTO orders(id, store_id, status, has_creation, closed_at, close_reason)
     VALUES ($1,$2,'cancelled',false, now(), $3)
     ON CONFLICT (id) DO NOTHING RETURNING *`,
    [ev.orderId, ev.storeId, reason],
  );
  if (ins.rowCount === 1) {
    await publish(tx, ins.rows[0]);
    return 'cancel_tombstone';
  }
  const cur = (await tx.query('SELECT * FROM orders WHERE id = $1 FOR UPDATE', [ev.orderId])).rows[0];
  if (!canCustomerCancel(cur.status)) return 'cancel_ignored_closed';
  const upd = await tx.query(
    `UPDATE orders SET status = 'cancelled', closed_at = now(), close_reason = $2,
            version = version + 1, updated_at = now()
     WHERE id = $1 RETURNING *`,
    [ev.orderId, reason],
  );
  await publish(tx, upd.rows[0]);
  return 'cancelled';
}

// ─── Acciones de la cocina ──────────────────────────────────────────────────

export type ActionResult =
  | { ok: true; applied: boolean; message?: string; order: OrderSnapshot }
  | { ok: false; status: 404 | 403 | 409 | 422; code: string; message: string; order?: OrderSnapshot };

export async function kitchenAction(
  orderId: string,
  actor: { storeId: string | null; sub: string },
  action: KitchenAction,
  opts: { prepMinutes?: number; reason?: string },
): Promise<ActionResult> {
  if (action === 'accept' && opts.prepMinutes !== undefined && !isValidPrepMinutes(opts.prepMinutes)) {
    return { ok: false, status: 422, code: 'INVALID_PREP_MINUTES', message: 'El tiempo de cocina debe ser un entero entre 1 y 180 minutos.' };
  }
  return withTx(async (tx) => {
    const found = await tx.query(
      'SELECT o.*, s.default_prep_minutes FROM orders o JOIN stores s ON s.id = o.store_id WHERE o.id = $1 FOR UPDATE OF o',
      [orderId],
    );
    if (found.rowCount === 0) return { ok: false, status: 404, code: 'ORDER_NOT_FOUND', message: 'La orden no existe.' };
    const cur = found.rows[0];
    if (actor.storeId !== null && cur.store_id !== actor.storeId) {
      return { ok: false, status: 403, code: 'FORBIDDEN', message: 'La orden es de otra tienda.' };
    }

    const d = decideKitchenAction(cur, action);
    if (d.kind === 'already') return { ok: true, applied: false, message: d.reason, order: toSnapshot(cur) };
    if (d.kind === 'error') return { ok: false, status: 409, code: d.code, message: d.message, order: toSnapshot(cur) };

    // Cada transición fija sus propias columnas (Postgres no admite parámetros sin usar).
    const byTarget: Partial<Record<OrderStatus, [string, unknown[]]>> = {
      accepted: ['accepted_at = now(), accepted_by = $3, prep_minutes = $4', [actor.sub, opts.prepMinutes ?? cur.default_prep_minutes]],
      ready: ['ready_at = now()', []],
      delivered: ['delivered_at = now(), closed_at = now()', []],
      rejected: ['closed_at = now(), close_reason = $3', [opts.reason?.trim() || 'Rechazada por la cocina']],
    };
    const [sets, extra] = byTarget[d.to]!;
    const upd = await tx.query(
      `UPDATE orders SET status = $2, ${sets}, version = version + 1, updated_at = now()
       WHERE id = $1 RETURNING *`,
      [orderId, d.to, ...extra],
    );
    await publish(tx, upd.rows[0]);
    return { ok: true, applied: true, order: toSnapshot(upd.rows[0]) };
  });
}

// ─── Vencimiento ────────────────────────────────────────────────────────────

// Vence en lote las órdenes nuevas que nadie aceptó a tiempo. Una sola
// sentencia: la condición status='new' hace que no choque con una aceptación
// simultánea (gana quien bloquee la fila primero; el otro ve el nuevo estado).
export async function expireDue(): Promise<number> {
  return withTx(async (tx) => {
    const { rows } = await tx.query(
      `UPDATE orders SET status = 'expired', closed_at = now(), close_reason = 'Nadie la aceptó a tiempo',
              version = version + 1, updated_at = now()
       WHERE id IN (SELECT id FROM orders WHERE status = 'new' AND expires_at < now() FOR UPDATE SKIP LOCKED)
       RETURNING *`,
    );
    for (const r of rows) await publish(tx, r);
    return rows.length;
  });
}

// ─── Lectura para la terminal ───────────────────────────────────────────────

// Foto inicial: órdenes abiertas + las cerradas en las últimas 2 horas, y el
// cursor del feed desde el que seguir escuchando. La terminal aplica por
// versión, así que solaparse con el feed no duplica nada.
export async function boardSnapshot(storeId: string): Promise<{ cursor: number; orders: OrderSnapshot[] }> {
  return withTx(async (tx) => {
    await tx.query('SET TRANSACTION ISOLATION LEVEL REPEATABLE READ');
    const cur = await tx.query('SELECT COALESCE(MAX(seq), 0) AS seq FROM store_feed WHERE store_id = $1', [storeId]);
    const { rows } = await tx.query(
      `SELECT * FROM orders WHERE store_id = $1
         AND (status IN ('new','accepted','ready') OR closed_at > now() - interval '2 hours')
       ORDER BY COALESCE(received_at, closed_at) DESC LIMIT 300`,
      [storeId],
    );
    return { cursor: cur.rows[0].seq, orders: rows.map(toSnapshot) };
  });
}

export async function feedAfter(storeId: string, after: number, limit = 500) {
  const { rows } = await pool.query(
    'SELECT seq, snapshot FROM store_feed WHERE store_id = $1 AND seq > $2 ORDER BY seq LIMIT $3',
    [storeId, after, limit],
  );
  return rows as { seq: number; snapshot: OrderSnapshot }[];
}
