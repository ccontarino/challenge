import type { Redis } from 'ioredis';
import { config } from '../lib/config.js';

// Almacén de señales de presencia (Redis).
//   presence          hash  storeId → epoch ms de la última señal
//   alarm:{storeId}   string con TTL: qué dispositivo hace sonar la alarma
//
// Se separa de Postgres a propósito: la señal se escribe cada pocos segundos
// por cada terminal (la carga más alta del sistema) y perderla no pierde
// órdenes. Si Redis cae, las órdenes siguen funcionando y el monitor no pausa.

const KEY = 'presence';

export async function recordHeartbeat(redis: Redis, storeId: string, nowMs = Date.now()): Promise<void> {
  // Nunca retrocede: una señal atrasada (reintento de red) no pisa una más nueva.
  await redis.eval(
    `local cur = tonumber(redis.call('HGET', KEYS[1], ARGV[1]) or '0')
     if tonumber(ARGV[2]) > cur then redis.call('HSET', KEYS[1], ARGV[1], ARGV[2]) end
     return 1`,
    1, KEY, storeId, String(nowMs),
  );
}

export async function readAllHeartbeats(redis: Redis): Promise<Map<string, number>> {
  const raw = await redis.hgetall(KEY);
  const out = new Map<string, number>();
  for (const [k, v] of Object.entries(raw)) out.set(k, Number(v));
  return out;
}

export async function readHeartbeat(redis: Redis, storeId: string): Promise<number | null> {
  const v = await redis.hget(KEY, storeId);
  return v === null ? null : Number(v);
}

// Arrendamiento de la alarma entre dispositivos de una misma tienda: el primero
// que lo pide lo tiene mientras lo renueve con su señal. Si se apaga, otro lo
// toma al vencer. Devuelve si este dispositivo es el que suena.
export async function claimAlarm(redis: Redis, storeId: string, deviceId: string): Promise<{ leader: boolean; holder: string | null }> {
  const res = (await redis.eval(
    `local cur = redis.call('GET', KEYS[1])
     if (not cur) or cur == ARGV[1] then
       redis.call('SET', KEYS[1], ARGV[1], 'PX', ARGV[2])
       return ARGV[1]
     end
     return cur`,
    1, `alarm:${storeId}`, deviceId, String(config.alarmLeaseMs),
  )) as string;
  return { leader: res === deviceId, holder: res };
}
