import pg from 'pg';
import { config } from '../lib/config.js';
import { log } from '../lib/log.js';
import { feedAfter } from '../services/orders.js';

// Reparte el feed de cada tienda a sus conexiones SSE abiertas.
// Una sola conexión LISTEN por proceso de API; cuando llega un NOTIFY de una
// tienda, se lee el feed una vez desde el cursor más atrasado de sus
// suscriptores y cada uno recibe lo que le falta.

export interface Subscriber {
  storeId: string;
  cursor: number;
  send: (seq: number, data: unknown) => void;
}

export class FeedHub {
  private subs = new Map<string, Set<Subscriber>>();
  private pending = new Set<string>();
  private dirty = new Set<string>();
  private running = false;
  private client: pg.Client | null = null;

  async start() {
    this.running = true;
    await this.connect();
  }

  private async connect() {
    while (this.running) {
      try {
        const c = new pg.Client({ connectionString: config.databaseUrl });
        await c.connect();
        await c.query('LISTEN store_feed');
        c.on('notification', (n) => {
          const storeId = (n.payload ?? '').split('|')[0];
          if (this.subs.has(storeId)) this.schedule(storeId);
        });
        c.on('error', (e) => {
          log('error', 'feed_listen_error', { error: String(e) });
          this.client = null;
          c.end().catch(() => {});
          setTimeout(() => this.connect(), 1000);
        });
        this.client = c;
        // Al (re)conectar pudimos perder NOTIFYs: barremos todas las tiendas suscriptas.
        for (const storeId of this.subs.keys()) this.schedule(storeId);
        return;
      } catch (e) {
        log('error', 'feed_listen_connect_failed', { error: String(e) });
        await new Promise((r) => setTimeout(r, 1000));
      }
    }
  }

  subscribe(sub: Subscriber): () => void {
    let set = this.subs.get(sub.storeId);
    if (!set) this.subs.set(sub.storeId, (set = new Set()));
    set.add(sub);
    this.schedule(sub.storeId); // entrega lo ocurrido entre la foto y la suscripción
    return () => {
      set!.delete(sub);
      if (set!.size === 0) this.subs.delete(sub.storeId);
    };
  }

  // Une varios NOTIFY de la misma tienda en una sola lectura.
  // Si llega un aviso mientras se está leyendo, se marca y se vuelve a leer al
  // terminar: un cambio confirmado durante la lectura no queda sin entregar.
  private schedule(storeId: string) {
    if (this.pending.has(storeId)) { this.dirty.add(storeId); return; }
    this.pending.add(storeId);
    setImmediate(() => this.flush(storeId).finally(() => {
      this.pending.delete(storeId);
      if (this.dirty.delete(storeId)) this.schedule(storeId);
    }));
  }

  private async flush(storeId: string) {
    const set = this.subs.get(storeId);
    if (!set || set.size === 0) return;
    let from = Math.min(...[...set].map((s) => s.cursor));
    try {
      for (;;) {
        const rows = await feedAfter(storeId, from);
        if (rows.length === 0) break;
        for (const sub of set) {
          for (const r of rows) {
            if (r.seq > sub.cursor) {
              sub.send(r.seq, r.snapshot);
              sub.cursor = r.seq;
            }
          }
        }
        from = rows[rows.length - 1].seq;
        if (rows.length < 500) break;
      }
    } catch (e) {
      log('error', 'feed_flush_failed', { storeId, error: String(e) });
    }
  }

  connections(): number {
    let n = 0;
    for (const s of this.subs.values()) n += s.size;
    return n;
  }
}
