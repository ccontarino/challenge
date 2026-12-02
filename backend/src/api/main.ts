import { config } from '../lib/config.js';
import { log } from '../lib/log.js';
import { pool } from '../lib/db.js';
import { makeRedis } from '../lib/redis.js';
import { raiseAlert, resolveAlerts } from '../services/stores.js';
import { buildServer } from './server.js';
import { FeedHub } from './feed-hub.js';

// Proceso de API. Además de servir HTTP, vigila al monitor: el monitor no
// puede avisar de su propia muerte, así que lo hace otro proceso.
// (Incidente: el monitor dejó de funcionar 9 días y nadie lo notó.)

async function watchdog() {
  try {
    const m = (await pool.query('SELECT last_success_at, last_pass_at, last_pass FROM monitor_state WHERE id = 1')).rows[0];
    const last = m?.last_success_at ? new Date(m.last_success_at).getTime() : null;
    const ageMs = last === null ? Infinity : Date.now() - last;
    if (ageMs > config.monitorStaleAfterMs) {
      await raiseAlert('MONITOR_STALE', 'critical',
        last === null
          ? 'El monitor de presencia nunca completó una pasada.'
          : `El monitor de presencia no completa una pasada desde hace ${Math.round(ageMs / 1000)} s. Las tiendas en silencio no se están vigilando.`,
        { lastSuccessAt: m?.last_success_at ?? null, lastPassAt: m?.last_pass_at ?? null, lastPass: m?.last_pass ?? null });
    } else {
      await resolveAlerts(['MONITOR_STALE']);
    }
  } catch (e) {
    log('error', 'watchdog_failed', { error: String(e) });
  }
}

async function main() {
  const redis = makeRedis();
  redis.on('error', (e) => log('warn', 'redis_error', { error: String(e) }));
  const hub = new FeedHub();
  await hub.start();
  const app = buildServer({ redis, hub });
  await app.listen({ port: config.port, host: '0.0.0.0' });
  log('info', 'api_listening', { port: config.port });

  // Le damos al monitor un margen al arrancar todo junto.
  setTimeout(() => setInterval(watchdog, 5000), config.monitorStaleAfterMs);
}

main().catch((e) => { log('error', 'api_crashed', { error: String(e) }); process.exit(1); });
