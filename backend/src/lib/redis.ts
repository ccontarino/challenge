import { Redis } from 'ioredis';
import { config } from './config.js';

// Redis es el almacén de señales de presencia. Lo configuramos para fallar
// rápido: si Redis no está, preferimos un error inmediato a una petición
// colgada, porque el monitor necesita saber "no puedo leer" de inmediato.
export function makeRedis(): Redis {
  return new Redis(config.redisUrl, {
    maxRetriesPerRequest: 1,
    enableOfflineQueue: false,
    connectTimeout: 1000,
    commandTimeout: 1500,
    retryStrategy: (times) => Math.min(times * 200, 2000),
    lazyConnect: false,
  });
}
