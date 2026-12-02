// Configuración de proceso. Todo sale de variables de entorno con valores
// por defecto pensados para la demo local (umbrales cortos para ver las fallas
// en segundos, no en minutos). En producción se usarían minutos; ver DESIGN.md.

const num = (name: string, def: number): number => {
  const raw = process.env[name];
  if (raw === undefined || raw === '') return def;
  const n = Number(raw);
  if (!Number.isFinite(n)) throw new Error(`Variable ${name} no es un número: ${raw}`);
  return n;
};

export const config = {
  databaseUrl: process.env.DATABASE_URL ?? 'postgres://fogon@127.0.0.1:5432/fogon',
  redisUrl: process.env.REDIS_URL ?? 'redis://127.0.0.1:6379',
  port: num('PORT', 3000),
  tokenSecret: process.env.TOKEN_SECRET ?? 'solo-para-pruebas-no-usar-en-produccion',
  devTokens: (process.env.DEV_TOKENS ?? '1') === '1',

  // Ciclo de la orden
  orderExpireS: num('ORDER_EXPIRE_S', 90),
  expirerIntervalMs: num('EXPIRER_INTERVAL_MS', 1000),

  // Presencia
  heartbeatTtlS: num('HEARTBEAT_TTL_S', 24 * 3600),
  alarmLeaseMs: num('ALARM_LEASE_MS', 15000),

  // Monitor
  monitorIntervalMs: num('MONITOR_INTERVAL_MS', 5000),
  // El vigilante del monitor alerta si no hubo una pasada exitosa en este tiempo.
  monitorStaleAfterMs: num('MONITOR_STALE_AFTER_MS', 20000),
};
