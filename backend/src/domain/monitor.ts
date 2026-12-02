// Decisión del monitor de presencia. Función pura: recibe una foto del mundo y
// devuelve acciones y alertas. No toca base de datos ni Redis, así que cada
// regla del enunciado tiene su prueba unitaria.
//
// Las tres preguntas que se hace en cada pasada, en este orden:
//   1. ¿Puedo leer las señales? Si no, no actúo (falla cerrado) y alerto.
//   2. ¿Qué haría con cada tienda? (avisar, pausar, reactivar, limpiar aviso)
//   3. ¿Lo que haría es plausible? Si pausaría más del Y % de un país, freno.

import type { StoreStatus } from './store.js';

export interface MonitorThresholds {
  warnAfterS: number;    // silencio para avisar
  pauseAfterS: number;   // silencio para pausar (≥ warnAfterS)
  brakePct: number;      // % de tiendas abiertas de un país por encima del cual no se pausa
  brakeMinStores: number; // el freno solo cuenta a partir de este número de pausas
}

// Valores seguros. Una clave ausente o inválida en la configuración usa esto:
// nunca significa "sin freno" ni "sin umbral".
export const SAFE_DEFAULTS: MonitorThresholds = {
  warnAfterS: 20,
  pauseAfterS: 40,
  brakePct: 30,
  brakeMinStores: 3,
};

export interface StoreSnapshot {
  id: string;
  country: string;
  status: StoreStatus;
  openNow: boolean;
  warnedAt: Date | null;
  lastSeenMs: number | null; // última señal de presencia; null = nunca vista
}

export interface MonitorInput {
  now: Date;
  monitorUpSince: Date;        // desde cuándo corre ESTE proceso del monitor
  presence: { ok: true } | { ok: false; error: string };
  stores: StoreSnapshot[];
  thresholds: (country: string) => MonitorThresholds;
}

export interface Evidence {
  lastSeenAt: string | null;
  silenceS: number | null;
  warnAfterS: number;
  pauseAfterS: number;
  warnedAt?: string | null;
}

export type MonitorAction =
  | { type: 'warn'; storeId: string; evidence: Evidence; rewarn: boolean }
  | { type: 'clear_warning'; storeId: string; cause: 'signal_back' | 'closed' | 'not_active'; evidence: Evidence }
  | { type: 'auto_pause'; storeId: string; evidence: Evidence }
  | { type: 'auto_resume'; storeId: string; evidence: Evidence }
  | { type: 'brake_held'; storeId: string; evidence: Evidence & { country: string; wouldPause: number; openActive: number; brakePct: number } };

export interface MonitorAlert {
  key: string;
  severity: 'warning' | 'critical';
  message: string;
  details: Record<string, unknown>;
}

export interface MonitorResult {
  acted: boolean;              // false = la pasada no tocó tiendas (falla cerrado)
  actions: MonitorAction[];
  alerts: MonitorAlert[];      // alertas que deben quedar abiertas tras esta pasada
  summary: Record<string, unknown>;
}

export function decideMonitorPass(input: MonitorInput): MonitorResult {
  const { now, stores } = input;
  const nowMs = now.getTime();

  // 1a. El almacén de señales no responde: no sabemos nada, no hacemos nada.
  if (!input.presence.ok) {
    return {
      acted: false, actions: [],
      alerts: [{
        key: 'PRESENCE_STORE_UNREADABLE', severity: 'critical',
        message: 'El monitor no puede leer las señales de presencia. No se pausa ninguna tienda hasta que vuelva.',
        details: { error: input.presence.error },
      }],
      summary: { skipped: 'presence_unreadable' },
    };
  }

  // 1b. El almacén responde pero nadie escribe en él: si la señal más fresca de
  // toda la flota es vieja, lo roto es la tubería de presencia, no las tiendas.
  // (Incidente: un error al guardar la señal pausó a miles de tiendas sanas.)
  const watched = stores.filter((s) => s.openNow && s.status === 'active');
  const freshest = stores.reduce<number | null>((m, s) => (s.lastSeenMs !== null && (m === null || s.lastSeenMs > m) ? s.lastSeenMs : m), null);
  const globalWarn = Math.min(...[...new Set(stores.map((s) => s.country))].map((c) => input.thresholds(c).warnAfterS), SAFE_DEFAULTS.warnAfterS);
  if (watched.length >= 5 && (freshest === null || nowMs - freshest > globalWarn * 1000)) {
    return {
      acted: false, actions: [],
      alerts: [{
        key: 'PRESENCE_PIPELINE_STALE', severity: 'critical',
        message: 'Ninguna tienda reporta presencia reciente: probablemente falla la escritura de señales. No se pausa a nadie.',
        details: { freshestSignalAt: freshest ? new Date(freshest).toISOString() : null, watchedStores: watched.length },
      }],
      summary: { skipped: 'presence_pipeline_stale' },
    };
  }

  // 2. Decisión por tienda.
  const actions: MonitorAction[] = [];
  const pauseCandidates = new Map<string, MonitorAction[]>(); // por país
  const silentByCountry = new Map<string, number>();           // abiertas, activas y en silencio

  for (const s of stores) {
    const t = input.thresholds(s.country);
    const silenceS = s.lastSeenMs === null ? null : Math.max(0, (nowMs - s.lastSeenMs) / 1000);
    const evidence: Evidence = {
      lastSeenAt: s.lastSeenMs === null ? null : new Date(s.lastSeenMs).toISOString(),
      silenceS: silenceS === null ? null : Math.round(silenceS),
      warnAfterS: t.warnAfterS, pauseAfterS: t.pauseAfterS,
      warnedAt: s.warnedAt?.toISOString() ?? null,
    };
    const silent = silenceS === null || silenceS > t.warnAfterS;

    if (s.status === 'auto_paused') {
      // Volvió la señal: se reactiva sola, abierta o no, porque la pausa fue nuestra.
      if (!silent) actions.push({ type: 'auto_resume', storeId: s.id, evidence });
      continue;
    }
    if (s.status !== 'active') {
      // Pausa manual o suspensión: el monitor no opina.
      if (s.warnedAt) actions.push({ type: 'clear_warning', storeId: s.id, cause: 'not_active', evidence });
      continue;
    }
    if (!s.openNow) {
      // Cerrada por horario: el silencio es lo esperado. Ni aviso ni pausa.
      if (s.warnedAt) actions.push({ type: 'clear_warning', storeId: s.id, cause: 'closed', evidence });
      continue;
    }
    if (!silent) {
      if (s.warnedAt) actions.push({ type: 'clear_warning', storeId: s.id, cause: 'signal_back', evidence });
      continue;
    }

    // Abierta, activa y en silencio.
    silentByCountry.set(s.country, (silentByCountry.get(s.country) ?? 0) + 1);
    // Un aviso emitido antes de que arrancara este proceso no cuenta como
    // período de gracia observado: si el monitor estuvo caído, no sabe qué pasó
    // en el hueco. Se vuelve a avisar y la gracia corre de nuevo.
    const warnIsFresh = s.warnedAt !== null && s.warnedAt.getTime() >= input.monitorUpSince.getTime();
    if (!warnIsFresh) {
      actions.push({ type: 'warn', storeId: s.id, evidence, rewarn: s.warnedAt !== null });
      continue;
    }
    const graceS = t.pauseAfterS - t.warnAfterS;
    const warnedForS = (nowMs - s.warnedAt!.getTime()) / 1000;
    if (silenceS !== null && silenceS <= t.pauseAfterS) continue; // avisada, todavía en gracia
    if (warnedForS < graceS) continue;                           // la gracia se mide desde el aviso
    const list = pauseCandidates.get(s.country) ?? [];
    list.push({ type: 'auto_pause', storeId: s.id, evidence });
    pauseCandidates.set(s.country, list);
  }

  // 3. Freno de seguridad por país.
  // La pregunta no es "¿cuántas pausaría en esta pasada?" sino "¿cuántas
  // terminarían pausadas si sigo?": las que ya están en pausa automática más
  // todas las que hoy están en silencio y van camino a la pausa. Así una
  // caída masiva frena antes de la primera pausa, aunque los avisos se
  // repartan entre pasadas por unos milisegundos.
  const alerts: MonitorAlert[] = [];
  const braked: string[] = [];
  const countries = new Set([...pauseCandidates.keys(), ...silentByCountry.keys()]);
  for (const country of countries) {
    const list = pauseCandidates.get(country) ?? [];
    const t = input.thresholds(country);
    const inCountry = stores.filter((s) => s.country === country && s.openNow);
    const alreadyAuto = inCountry.filter((s) => s.status === 'auto_paused').length;
    const base = inCountry.filter((s) => s.status === 'active' || s.status === 'auto_paused').length;
    const wouldBe = alreadyAuto + (silentByCountry.get(country) ?? 0);
    const pct = base === 0 ? 100 : (wouldBe / base) * 100;
    if (wouldBe >= t.brakeMinStores && pct > t.brakePct) {
      braked.push(country);
      alerts.push({
        key: `BRAKE_ENGAGED:${country}`, severity: 'critical',
        message: `Freno activado en ${country}: ${wouldBe} de ${base} tiendas abiertas están en silencio o ya pausadas (${pct.toFixed(0)} %, límite ${t.brakePct} %). El monitor no pausa ninguna más hasta que baje.`,
        details: { country, silentNow: silentByCountry.get(country) ?? 0, alreadyAutoPaused: alreadyAuto, openStores: base, pct: Math.round(pct), brakePct: t.brakePct },
      });
      for (const a of list) {
        actions.push({ type: 'brake_held', storeId: a.storeId, evidence: { ...a.evidence, country, wouldPause: wouldBe, openActive: base, brakePct: t.brakePct } });
      }
    } else {
      actions.push(...list);
    }
  }

  return {
    acted: true, actions, alerts,
    summary: {
      stores: stores.length, watched: watched.length,
      warn: actions.filter((a) => a.type === 'warn').length,
      pause: actions.filter((a) => a.type === 'auto_pause').length,
      resume: actions.filter((a) => a.type === 'auto_resume').length,
      brakedCountries: braked,
    },
  };
}

// Mezcla configuración guardada con los valores seguros. Devuelve también los
// problemas encontrados para alertarlos: una configuración rota se ve.
export function resolveThresholds(
  rows: { scope: string; value: unknown }[],
): { forCountry: (c: string) => MonitorThresholds; problems: string[] } {
  const problems: string[] = [];
  const clean = new Map<string, Partial<MonitorThresholds>>();
  for (const r of rows) {
    const v = (r.value ?? {}) as Record<string, unknown>;
    const out: Partial<MonitorThresholds> = {};
    for (const k of Object.keys(SAFE_DEFAULTS) as (keyof MonitorThresholds)[]) {
      if (!(k in v)) continue;
      const n = v[k];
      if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) {
        problems.push(`${r.scope}.${k} inválido (${JSON.stringify(n)}); se usa el valor seguro`);
        continue;
      }
      out[k] = n;
    }
    clean.set(r.scope, out);
  }
  const forCountry = (c: string): MonitorThresholds => {
    const t = { ...SAFE_DEFAULTS, ...clean.get('default'), ...clean.get(c) };
    if (t.pauseAfterS < t.warnAfterS) t.pauseAfterS = t.warnAfterS;
    if (t.brakePct > 100) t.brakePct = 100;
    return t;
  };
  return { forCountry, problems };
}
