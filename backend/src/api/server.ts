import Fastify, { type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyStatic from '@fastify/static';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';
import type { Redis } from 'ioredis';
import { z } from 'zod';
import { pool } from '../lib/db.js';
import { config } from '../lib/config.js';
import { log } from '../lib/log.js';
import { signToken, verifyToken, type Principal } from '../lib/auth.js';
import { orderEvent } from '../domain/events.js';
import { resolveThresholds } from '../domain/monitor.js';
import { isOpenAt } from '../domain/schedule.js';
import { boardSnapshot, ingest, kitchenAction, UnknownStoreError } from '../services/orders.js';
import { claimAlarm, readAllHeartbeats, readHeartbeat, recordHeartbeat } from '../services/presence.js';
import { addTimeline, getStore, getTimeline, presenceLabel, runStoreCommand } from '../services/stores.js';
import { FeedHub } from './feed-hub.js';

declare module 'fastify' {
  interface FastifyRequest { principal?: Principal }
}

const INGEST_KEY = process.env.INGEST_KEY ?? 'dev-ingest-key';

export function buildServer(deps: { redis: Redis; hub: FeedHub }) {
  const { redis, hub } = deps;
  const app = Fastify({ logger: false, bodyLimit: 1_000_000 });

  // ─── Autenticación (token firmado de prueba) ──────────────────────────────
  const auth = (role?: 'ops') => async (req: FastifyRequest, reply: FastifyReply) => {
    const h = req.headers.authorization;
    const p = verifyToken(h?.startsWith('Bearer ') ? h.slice(7) : undefined);
    if (!p) return reply.code(401).send({ code: 'UNAUTHENTICATED', message: 'Falta un token válido.' });
    if (role === 'ops' && p.role !== 'ops') return reply.code(403).send({ code: 'FORBIDDEN', message: 'Solo operaciones.' });
    req.principal = p;
  };

  // Una cocina solo toca su tienda. El intento contra otra queda registrado
  // en la bitácora de la tienda atacada.
  async function guardStore(req: FastifyRequest, reply: FastifyReply, storeId: string): Promise<boolean> {
    const p = req.principal!;
    if (p.role === 'ops' || p.storeId === storeId) return true;
    const exists = await pool.query('SELECT 1 FROM stores WHERE id = $1', [storeId]);
    if (exists.rowCount) {
      await addTimeline(pool, storeId, {
        kind: 'denied', actorType: 'person', actorId: p.sub,
        cause: `Intento desde la tienda ${p.storeId} sobre ${req.method} ${req.url}`,
      });
    }
    log('warn', 'cross_store_denied', { by: p.sub, fromStore: p.storeId, target: storeId, url: req.url });
    reply.code(403).send({ code: 'FORBIDDEN', message: 'Esta terminal no pertenece a esa tienda.' });
    return false;
  }

  app.setErrorHandler((err, req, reply) => {
    log('error', 'unhandled', { url: req.url, error: String(err), stack: err.stack });
    reply.code(err.statusCode && err.statusCode < 500 ? err.statusCode : 500)
      .send({ code: 'INTERNAL', message: err.statusCode && err.statusCode < 500 ? err.message : 'Error interno.' });
  });

  // ─── Salud ────────────────────────────────────────────────────────────────
  app.get('/api/health', async () => {
    const checks: Record<string, string> = {};
    try { await pool.query('SELECT 1'); checks.postgres = 'ok'; } catch (e) { checks.postgres = String(e); }
    try { await redis.ping(); checks.presenceStore = 'ok'; } catch (e) { checks.presenceStore = String(e); }
    const m = (await pool.query('SELECT last_success_at FROM monitor_state WHERE id = 1').catch(() => ({ rows: [] as any[] }))).rows[0];
    return { checks, monitorLastSuccessAt: m?.last_success_at ?? null, sseConnections: hub.connections() };
  });

  // ─── Tokens de prueba ─────────────────────────────────────────────────────
  if (config.devTokens) {
    app.get('/api/dev/token', async (req, reply) => {
      const q = z.object({ role: z.enum(['kitchen', 'ops']), storeId: z.string().optional(), name: z.string().optional() }).parse(req.query);
      if (q.role === 'kitchen') {
        if (!q.storeId) return reply.code(422).send({ code: 'STORE_REQUIRED', message: 'Falta storeId.' });
        return { token: signToken({ role: 'kitchen', storeId: q.storeId, sub: q.name ?? `cocina@${q.storeId}` }) };
      }
      return { token: signToken({ role: 'ops', sub: q.name ?? 'operaciones' }) };
    });
    app.get('/api/dev/stores', async () =>
      (await pool.query('SELECT id, name, country FROM stores ORDER BY country, id')).rows);
  }

  // ─── Ingesta de eventos ───────────────────────────────────────────────────
  app.post('/api/ingest/events', async (req, reply) => {
    if (req.headers['x-ingest-key'] !== INGEST_KEY) return reply.code(401).send({ code: 'UNAUTHENTICATED', message: 'Clave de ingesta inválida.' });
    const body = Array.isArray(req.body) ? req.body : [req.body];
    const results = [];
    for (const raw of body) {
      const parsed = orderEvent.safeParse(raw);
      if (!parsed.success) {
        results.push({ eventId: (raw as any)?.eventId ?? null, status: 422, outcome: 'invalid', issues: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) });
        continue;
      }
      try {
        const outcome = await ingest(parsed.data);
        results.push({ eventId: parsed.data.eventId, status: 200, outcome });
      } catch (e) {
        if (e instanceof UnknownStoreError) { results.push({ eventId: parsed.data.eventId, status: 422, outcome: 'unknown_store' }); continue; }
        // No se registró en la bandeja: el productor puede reintentar.
        log('error', 'ingest_failed', { eventId: parsed.data.eventId, error: String(e) });
        results.push({ eventId: parsed.data.eventId, status: 503, outcome: 'retry' });
      }
    }
    const worst = Math.max(...results.map((r) => r.status));
    return reply.code(Array.isArray(req.body) ? (worst >= 500 ? 503 : 200) : worst).send(Array.isArray(req.body) ? { results } : results[0]);
  });

  // ─── Terminal de cocina ───────────────────────────────────────────────────
  app.get<{ Params: { id: string } }>('/api/stores/:id/board', { preHandler: auth() }, async (req, reply) => {
    if (!(await guardStore(req, reply, req.params.id))) return;
    const store = await getStore(req.params.id);
    if (!store) return reply.code(404).send({ code: 'STORE_NOT_FOUND', message: 'La tienda no existe.' });
    const snap = await boardSnapshot(req.params.id);
    return { store: publicStore(store), ...snap, serverTime: new Date().toISOString() };
  });

  // Flujo SSE. El cliente usa fetch (no EventSource) para poder mandar el
  // token en la cabecera y controlar el cursor de reanudación.
  app.get<{ Params: { id: string }; Querystring: { after?: string } }>('/api/stores/:id/stream', { preHandler: auth() }, async (req, reply) => {
    if (!(await guardStore(req, reply, req.params.id))) return;
    const headerCursor = Number(req.headers['last-event-id']);
    const after = Number.isFinite(headerCursor) && headerCursor > 0 ? headerCursor : Number(req.query.after ?? 0) || 0;

    reply.hijack();
    const res = reply.raw;
    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache, no-transform',
      Connection: 'keep-alive',
      'X-Accel-Buffering': 'no',
    });
    res.write(`retry: 2000\n: conectado desde ${after}\n\n`);
    const unsubscribe = hub.subscribe({
      storeId: req.params.id,
      cursor: after,
      send: (seq, data) => res.write(`id: ${seq}\nevent: order\ndata: ${JSON.stringify(data)}\n\n`),
    });
    // Latido del flujo: mantiene vivos proxies y deja al cliente detectar un corte.
    const ping = setInterval(() => res.write(`event: ping\ndata: ${Date.now()}\n\n`), 10_000);
    req.raw.on('close', () => { clearInterval(ping); unsubscribe(); });
  });

  app.post<{ Params: { id: string } }>('/api/orders/:id/actions', { preHandler: auth() }, async (req, reply) => {
    const body = z.object({
      action: z.enum(['accept', 'reject', 'ready', 'deliver']),
      prepMinutes: z.number().optional(),
      reason: z.string().max(200).optional(),
    }).safeParse(req.body);
    if (!body.success) return reply.code(422).send({ code: 'INVALID_BODY', message: 'Acción inválida.', issues: body.error.issues });
    const p = req.principal!;
    const r = await kitchenAction(req.params.id, { storeId: p.role === 'kitchen' ? p.storeId : null, sub: p.sub }, body.data.action, body.data);
    if (!r.ok) {
      if (r.status === 403 && p.role === 'kitchen' && r.order === undefined) {
        // Orden de otra tienda: se registra en la bitácora de esa tienda.
        const o = await pool.query('SELECT store_id FROM orders WHERE id = $1', [req.params.id]);
        if (o.rows[0]) await addTimeline(pool, o.rows[0].store_id, { kind: 'denied', actorType: 'person', actorId: p.sub, cause: `Intento de ${body.data.action} sobre la orden ${req.params.id} desde la tienda ${p.storeId}` });
      }
      return reply.code(r.status).send({ code: r.code, message: r.message, order: r.order });
    }
    return r;
  });

  app.post<{ Params: { id: string } }>('/api/stores/:id/heartbeat', { preHandler: auth() }, async (req, reply) => {
    if (!(await guardStore(req, reply, req.params.id))) return;
    // wantsAlarm=false: el simulador de flota manda señal pero no tiene parlante.
    const { deviceId, wantsAlarm } = z.object({ deviceId: z.string().min(1).max(100), wantsAlarm: z.boolean().default(true) }).parse(req.body);
    try {
      await recordHeartbeat(redis, req.params.id);
      const alarm = wantsAlarm ? await claimAlarm(redis, req.params.id, deviceId) : { leader: false };
      return { ok: true, alarmLeader: alarm.leader, serverTime: new Date().toISOString() };
    } catch (e) {
      // Sin almacén de presencia: la terminal sigue operando órdenes. La
      // alarma falla abierta (suena en todos los dispositivos): mejor dos
      // alarmas que ninguna.
      log('error', 'heartbeat_store_failed', { storeId: req.params.id, error: String(e) });
      return reply.code(503).send({ ok: false, code: 'PRESENCE_UNAVAILABLE', message: 'No se pudo registrar la señal de presencia.', alarmLeader: null });
    }
  });

  app.post<{ Params: { id: string; cmd: string } }>('/api/stores/:id/:cmd(pause|resume)', { preHandler: auth() }, async (req, reply) => {
    if (!(await guardStore(req, reply, req.params.id))) return;
    const { reason } = z.object({ reason: z.string().max(300).default('') }).parse(req.body ?? {});
    const p = req.principal!;
    const r = await runStoreCommand(req.params.id, req.params.cmd as 'pause' | 'resume',
      { type: p.role === 'ops' ? 'ops' : 'person', id: p.sub },
      reason || (req.params.cmd === 'pause' ? 'Pausada desde la terminal' : 'Reactivada desde la terminal'),
      { channel: 'terminal' });
    if (!r.ok) return reply.code(r.httpStatus).send({ code: r.code, message: r.message });
    return r;
  });

  app.patch<{ Params: { id: string } }>('/api/stores/:id/settings', { preHandler: auth() }, async (req, reply) => {
    if (!(await guardStore(req, reply, req.params.id))) return;
    const b = z.object({ autoAccept: z.boolean().optional(), defaultPrepMinutes: z.number().int().min(1).max(180).optional() }).parse(req.body);
    const { rows } = await pool.query(
      `UPDATE stores SET auto_accept = COALESCE($2, auto_accept), default_prep_minutes = COALESCE($3, default_prep_minutes),
              version = version + 1 WHERE id = $1 RETURNING *`,
      [req.params.id, b.autoAccept ?? null, b.defaultPrepMinutes ?? null],
    );
    return publicStore({ ...rows[0], open_now: isOpenAt(rows[0].hours, rows[0].timezone, new Date()) });
  });

  app.get<{ Params: { id: string } }>('/api/stores/:id/status', { preHandler: auth() }, async (req, reply) => {
    if (!(await guardStore(req, reply, req.params.id))) return;
    const store = await getStore(req.params.id);
    if (!store) return reply.code(404).send({ code: 'STORE_NOT_FOUND', message: 'La tienda no existe.' });
    return publicStore(store);
  });

  // ─── Consola de operaciones ───────────────────────────────────────────────
  app.get('/api/ops/stores', { preHandler: auth('ops') }, async () => {
    const [stores, cfgRows] = await Promise.all([
      pool.query('SELECT * FROM stores ORDER BY country, id'),
      pool.query('SELECT scope, value FROM monitor_config'),
    ]);
    const { forCountry } = resolveThresholds(cfgRows.rows);
    let beats: Map<string, number> | null = null;
    let presenceError: string | null = null;
    try { beats = await readAllHeartbeats(redis); } catch (e) { presenceError = String(e); }
    const now = new Date();
    return {
      presenceError,
      stores: stores.rows.map((s) => {
        const lastSeen = beats?.get(s.id) ?? null;
        return {
          ...publicStore({ ...s, open_now: isOpenAt(s.hours, s.timezone, now) }),
          lastSeenAt: lastSeen ? new Date(lastSeen).toISOString() : null,
          presence: beats ? presenceLabel(s.status, lastSeen, forCountry(s.country).warnAfterS) : 'unknown',
        };
      }),
    };
  });

  app.get<{ Params: { id: string } }>('/api/ops/stores/:id/timeline', { preHandler: auth('ops') }, async (req) =>
    ({ entries: await getTimeline(req.params.id) }));

  app.post<{ Params: { id: string; cmd: string } }>('/api/ops/stores/:id/:cmd(pause|suspend|lift)', { preHandler: auth('ops') }, async (req, reply) => {
    const { reason } = z.object({ reason: z.string().max(300).default('') }).parse(req.body ?? {});
    let lastSeen: number | null = null;
    try { lastSeen = await readHeartbeat(redis, req.params.id); } catch { /* evidencia opcional */ }
    const r = await runStoreCommand(req.params.id, req.params.cmd as 'pause' | 'suspend' | 'lift',
      { type: 'ops', id: req.principal!.sub }, reason,
      { channel: 'consola de operaciones', lastSeenAt: lastSeen ? new Date(lastSeen).toISOString() : null });
    if (!r.ok) return reply.code(r.httpStatus).send({ code: r.code, message: r.message });
    return r;
  });

  app.get('/api/ops/alerts', { preHandler: auth('ops') }, async () => {
    const open = await pool.query('SELECT * FROM alerts WHERE resolved_at IS NULL ORDER BY severity, opened_at DESC');
    const recent = await pool.query('SELECT * FROM alerts WHERE resolved_at IS NOT NULL ORDER BY resolved_at DESC LIMIT 20');
    return { open: open.rows, recent: recent.rows };
  });

  app.get('/api/ops/monitor', { preHandler: auth('ops') }, async () => {
    const m = (await pool.query('SELECT * FROM monitor_state WHERE id = 1')).rows[0];
    const cfg = (await pool.query('SELECT scope, value, updated_at FROM monitor_config ORDER BY scope')).rows;
    return { state: m, config: cfg, staleAfterMs: config.monitorStaleAfterMs };
  });

  // Umbrales en caliente. Se valida acá y también en el monitor al leerlos.
  app.put<{ Params: { scope: string } }>('/api/ops/monitor/config/:scope', { preHandler: auth('ops') }, async (req, reply) => {
    const v = z.object({
      warnAfterS: z.number().positive().optional(), pauseAfterS: z.number().positive().optional(),
      brakePct: z.number().positive().max(100).optional(), brakeMinStores: z.number().int().positive().optional(),
    }).strict().safeParse(req.body);
    if (!v.success) return reply.code(422).send({ code: 'INVALID_CONFIG', message: 'Configuración inválida.', issues: v.error.issues });
    await pool.query(
      `INSERT INTO monitor_config(scope, value) VALUES ($1,$2)
       ON CONFLICT (scope) DO UPDATE SET value = EXCLUDED.value, updated_at = now()`,
      [req.params.scope, JSON.stringify(v.data)],
    );
    log('info', 'monitor_config_changed', { scope: req.params.scope, value: v.data, by: req.principal!.sub });
    return { ok: true };
  });

  // El frontend compilado se sirve desde el mismo origen: sin CORS y una
  // sola cosa que levantar.
  const staticDir = resolve(process.env.STATIC_DIR ?? '../frontend/dist');
  if (existsSync(staticDir)) app.register(fastifyStatic, { root: staticDir });

  return app;
}

function publicStore(s: any) {
  return {
    id: s.id, name: s.name, country: s.country, timezone: s.timezone, hours: s.hours,
    autoAccept: s.auto_accept, defaultPrepMinutes: s.default_prep_minutes,
    status: s.status, statusChangedAt: s.status_changed_at, warnedAt: s.warned_at, openNow: s.open_now,
  };
}
