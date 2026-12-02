import { describe, it, expect } from 'vitest';
import { decideMonitorPass, resolveThresholds, SAFE_DEFAULTS, type StoreSnapshot, type MonitorInput } from '../src/domain/monitor.js';

const NOW = new Date('2026-12-02T15:00:00Z');
const T = NOW.getTime();
const UP = new Date(T - 3600_000); // el monitor corre hace una hora
const th = () => ({ warnAfterS: 20, pauseAfterS: 40, brakePct: 30, brakeMinStores: 3 });

function store(id: string, over: Partial<StoreSnapshot> = {}): StoreSnapshot {
  return { id, country: 'AR', status: 'active', openNow: true, warnedAt: null, lastSeenMs: T - 5_000, ...over };
}
function fleet(n: number, country = 'AR'): StoreSnapshot[] {
  return Array.from({ length: n }, (_, i) => store(`${country}-${i}`, { country }));
}
function run(stores: StoreSnapshot[], over: Partial<MonitorInput> = {}) {
  return decideMonitorPass({ now: NOW, monitorUpSince: UP, presence: { ok: true }, stores, thresholds: th, ...over });
}
const types = (r: ReturnType<typeof run>, id: string) => r.actions.filter((a) => a.storeId === id).map((a) => a.type);

describe('monitor: no actúa si no puede leer las señales', () => {
  it('almacén de presencia caído → ninguna acción y alerta crítica', () => {
    const stores = fleet(10).map((s) => ({ ...s, lastSeenMs: T - 600_000, warnedAt: new Date(T - 60_000) }));
    const r = run(stores, { presence: { ok: false, error: 'ECONNREFUSED' } });
    expect(r.acted).toBe(false);
    expect(r.actions).toEqual([]);
    expect(r.alerts[0].key).toBe('PRESENCE_STORE_UNREADABLE');
  });

  it('nadie escribe señales (tubería rota) → no pausa a nadie', () => {
    const stores = fleet(10).map((s) => ({ ...s, lastSeenMs: T - 600_000, warnedAt: new Date(T - 60_000) }));
    const r = run(stores);
    expect(r.acted).toBe(false);
    expect(r.alerts[0].key).toBe('PRESENCE_PIPELINE_STALE');
  });
});

describe('monitor: aviso, pausa y reactivación', () => {
  it('silencio > X → aviso; todavía no pausa', () => {
    const stores = [...fleet(9), store('S', { lastSeenMs: T - 25_000 })];
    expect(types(run(stores), 'S')).toEqual(['warn']);
  });

  it('avisada y silencio > pausa → pausa automática', () => {
    const stores = [...fleet(9), store('S', { lastSeenMs: T - 45_000, warnedAt: new Date(T - 25_000) })];
    expect(types(run(stores), 'S')).toEqual(['auto_pause']);
  });

  it('la gracia se cuenta desde el aviso, no desde el silencio', () => {
    // Silencio largo, pero el aviso es de hace 5 s: todavía no pausa.
    const stores = [...fleet(9), store('S', { lastSeenMs: T - 300_000, warnedAt: new Date(T - 5_000) })];
    expect(types(run(stores), 'S')).toEqual([]);
  });

  it('vuelve la señal → limpia el aviso', () => {
    const stores = [...fleet(9), store('S', { warnedAt: new Date(T - 10_000) })];
    expect(types(run(stores), 'S')).toEqual(['clear_warning']);
  });

  it('pausada automáticamente y vuelve la señal → se reactiva sola', () => {
    const stores = [...fleet(9), store('S', { status: 'auto_paused' })];
    expect(types(run(stores), 'S')).toEqual(['auto_resume']);
  });

  it('pausada a mano o suspendida → nunca se reactiva sola', () => {
    const stores = [...fleet(8), store('M', { status: 'manual_paused' }), store('X', { status: 'suspended' })];
    const r = run(stores);
    expect(types(r, 'M')).toEqual([]);
    expect(types(r, 'X')).toEqual([]);
  });

  it('cerrada por horario y en silencio → ni aviso ni pausa (falla 8)', () => {
    const stores = [...fleet(9), store('C', { openNow: false, lastSeenMs: T - 3_600_000 })];
    expect(types(run(stores), 'C')).toEqual([]);
  });

  it('tienda que nunca envió señal y está abierta → se avisa', () => {
    const stores = [...fleet(9), store('N', { lastSeenMs: null })];
    expect(types(run(stores), 'N')).toEqual(['warn']);
  });
});

describe('monitor: después de estar caído (falla 7)', () => {
  it('un aviso anterior al arranque del proceso no habilita pausar: se vuelve a avisar', () => {
    const upSince = new Date(T - 10_000); // recién vuelve
    const stores = [...fleet(9), store('S', { lastSeenMs: T - 700_000, warnedAt: new Date(T - 650_000) })];
    const r = run(stores, { monitorUpSince: upSince });
    expect(r.actions.find((a) => a.storeId === 'S')).toMatchObject({ type: 'warn', rewarn: true });
  });
});

describe('monitor: freno de seguridad (falla 6)', () => {
  it('pausaría al 40 % de un país → no pausa a nadie y alerta', () => {
    const ok = fleet(6);
    const silent = Array.from({ length: 4 }, (_, i) => store(`Q${i}`, { lastSeenMs: T - 60_000, warnedAt: new Date(T - 30_000) }));
    const r = run([...ok, ...silent]);
    expect(r.actions.filter((a) => a.type === 'auto_pause')).toEqual([]);
    expect(r.actions.filter((a) => a.type === 'brake_held')).toHaveLength(4);
    expect(r.alerts.map((a) => a.key)).toContain('BRAKE_ENGAGED:AR');
  });

  it('el freno es por país: otro país sigue funcionando', () => {
    const ar = [...fleet(6, 'AR'), ...Array.from({ length: 4 }, (_, i) => store(`AQ${i}`, { lastSeenMs: T - 60_000, warnedAt: new Date(T - 30_000) }))];
    const co = [...fleet(9, 'CO'), store('CQ', { country: 'CO', lastSeenMs: T - 60_000, warnedAt: new Date(T - 30_000) })];
    const r = run([...ar, ...co]);
    expect(types(r, 'CQ')).toEqual(['auto_pause']);
    expect(types(r, 'AQ0')).toEqual(['brake_held']);
  });

  it('pocas tiendas en silencio en un país chico no disparan el freno', () => {
    const stores = [...fleet(3), store('S', { lastSeenMs: T - 60_000, warnedAt: new Date(T - 30_000) })];
    expect(types(run(stores), 'S')).toEqual(['auto_pause']); // 1 de 4 = 25 %, y menos del mínimo
  });
});

describe('configuración de umbrales', () => {
  it('clave ausente o inválida usa el valor seguro, nunca "apagado"', () => {
    const { forCountry, problems } = resolveThresholds([
      { scope: 'default', value: { warnAfterS: 30 } },
      { scope: 'MX', value: { brakePct: 0, pauseAfterS: 'mucho' } },
    ]);
    expect(forCountry('AR')).toEqual({ ...SAFE_DEFAULTS, warnAfterS: 30, pauseAfterS: 40 });
    expect(forCountry('MX').brakePct).toBe(SAFE_DEFAULTS.brakePct);
    expect(problems).toHaveLength(2);
  });

  it('el país pisa al default', () => {
    const { forCountry } = resolveThresholds([
      { scope: 'default', value: { brakePct: 30 } },
      { scope: 'CO', value: { brakePct: 50 } },
    ]);
    expect(forCountry('CO').brakePct).toBe(50);
    expect(forCountry('AR').brakePct).toBe(30);
  });
});

describe('monitor: freno contra pausas en cámara lenta', () => {
  it('las tiendas ya pausadas cuentan: 5 pausadas + 3 nuevas de 20 (40 %) frena', () => {
    const ok = fleet(12);
    const already = Array.from({ length: 5 }, (_, i) => store(`P${i}`, { status: 'auto_paused', lastSeenMs: T - 90_000 }));
    const fresh = Array.from({ length: 3 }, (_, i) => store(`Q${i}`, { lastSeenMs: T - 60_000, warnedAt: new Date(T - 30_000) }));
    const r = run([...ok, ...already, ...fresh]);
    expect(r.actions.filter((a) => a.type === 'auto_pause')).toEqual([]);
    expect(r.alerts.map((a) => a.key)).toContain('BRAKE_ENGAGED:AR');
  });

  it('una pausa aislada con otra ya pausada en un país grande pasa', () => {
    const r = run([...fleet(18), store('P', { status: 'auto_paused', lastSeenMs: T - 90_000 }), store('Q', { lastSeenMs: T - 60_000, warnedAt: new Date(T - 30_000) })]);
    expect(types(r, 'Q')).toEqual(['auto_pause']);
  });
});

describe('monitor: freno anticipado', () => {
  it('frena aunque esta pasada solo tenga 2 candidatas, si hay 8 de 20 en silencio', () => {
    const ok = fleet(12);
    const ready = Array.from({ length: 2 }, (_, i) => store(`R${i}`, { lastSeenMs: T - 60_000, warnedAt: new Date(T - 30_000) }));
    const coming = Array.from({ length: 6 }, (_, i) => store(`C${i}`, { lastSeenMs: T - 60_000, warnedAt: new Date(T - 19_000) }));
    const r = run([...ok, ...ready, ...coming]);
    expect(r.actions.filter((a) => a.type === 'auto_pause')).toEqual([]);
    expect(r.actions.filter((a) => a.type === 'brake_held')).toHaveLength(2);
  });

  it('con silencio masivo pero sin candidatas todavía, ya alerta', () => {
    const silent = Array.from({ length: 8 }, (_, i) => store(`S${i}`, { lastSeenMs: T - 25_000 }));
    const r = run([...fleet(12), ...silent]);
    expect(r.alerts.map((a) => a.key)).toContain('BRAKE_ENGAGED:AR');
    expect(r.actions.filter((a) => a.type === 'warn')).toHaveLength(8); // los avisos siguen: son visibilidad, no castigo
  });
});
