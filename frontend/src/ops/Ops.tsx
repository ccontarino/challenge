import { useCallback, useEffect, useMemo, useState } from 'react';
import { api, ApiError, ensureToken } from '../lib/api';

// Consola de operaciones. Se actualiza por sondeo cada 3 s: la usa poca gente,
// tolera unos segundos de atraso y así no compite con las terminales por
// conexiones SSE. Ver ADR 0002.

type Presence = 'connected' | 'silent' | 'auto_paused' | 'manual_paused' | 'suspended' | 'unknown';

interface OpsStore {
  id: string; name: string; country: string; status: string; openNow: boolean;
  warnedAt: string | null; lastSeenAt: string | null; presence: Presence; statusChangedAt: string;
}
interface Entry {
  id: number; at: string; kind: string; from_status: string | null; to_status: string | null;
  actor_type: string; actor_id: string; cause: string; evidence: Record<string, unknown>;
}
interface Alert { id: number; key: string; severity: string; message: string; opened_at: string; occurrences: number; resolved_at: string | null }

const STATES: { key: Presence; label: string }[] = [
  { key: 'connected', label: 'Conectadas' },
  { key: 'silent', label: 'En silencio' },
  { key: 'auto_paused', label: 'Pausa automática' },
  { key: 'manual_paused', label: 'Pausa manual' },
  { key: 'suspended', label: 'Suspendidas' },
];
const LABEL: Record<string, string> = {
  connected: 'Conectada', silent: 'En silencio', auto_paused: 'Pausa automática', manual_paused: 'Pausa manual',
  suspended: 'Suspendida', unknown: 'Sin datos de presencia', active: 'Activa',
};
const ACTOR: Record<string, string> = { person: 'Persona', monitor: 'Monitor', ops: 'Operaciones', system: 'Sistema' };
const KIND: Record<string, string> = {
  status_change: 'Cambio de estado', warning: 'Aviso de silencio', warning_cleared: 'Aviso levantado',
  brake_held: 'Pausa retenida por el freno', denied: 'Intento rechazado',
};

const ago = (iso: string | null, now: number) => {
  if (!iso) return 'nunca';
  const s = Math.round((now - new Date(iso).getTime()) / 1000);
  if (s < 60) return `hace ${s} s`;
  if (s < 3600) return `hace ${Math.floor(s / 60)} min`;
  return `hace ${Math.floor(s / 3600)} h`;
};
const when = (iso: string) => new Date(iso).toLocaleString('es-AR', { day: '2-digit', month: '2-digit', hour: '2-digit', minute: '2-digit', second: '2-digit' });

export function Ops() {
  const [token, setToken] = useState<string | null>(null);
  const [stores, setStores] = useState<OpsStore[]>([]);
  const [presenceError, setPresenceError] = useState<string | null>(null);
  const [alerts, setAlerts] = useState<{ open: Alert[]; recent: Alert[] }>({ open: [], recent: [] });
  const [monitor, setMonitor] = useState<any>(null);
  const [filter, setFilter] = useState<Presence | 'all'>('all');
  const [country, setCountry] = useState<string>('all');
  const [selected, setSelected] = useState<string | null>(null);
  const [timeline, setTimeline] = useState<Entry[]>([]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [now, setNow] = useState(Date.now());

  useEffect(() => { ensureToken('ops', 'role=ops&name=ops%40fogon').then(setToken); }, []);

  const refresh = useCallback(async () => {
    if (!token) return;
    try {
      const [s, a, m] = await Promise.all([
        api<{ stores: OpsStore[]; presenceError: string | null }>(token, 'GET', '/api/ops/stores'),
        api<{ open: Alert[]; recent: Alert[] }>(token, 'GET', '/api/ops/alerts'),
        api<any>(token, 'GET', '/api/ops/monitor'),
      ]);
      setStores(s.stores); setPresenceError(s.presenceError); setAlerts(a); setMonitor(m);
      if (selected) setTimeline((await api<{ entries: Entry[] }>(token, 'GET', `/api/ops/stores/${selected}/timeline`)).entries);
      setLoadError(null);
    } catch (e) {
      setLoadError(e instanceof Error ? e.message : String(e));
    }
    setNow(Date.now());
  }, [token, selected]);

  useEffect(() => { refresh(); const t = setInterval(refresh, 3000); return () => clearInterval(t); }, [refresh]);

  const countries = useMemo(() => [...new Set(stores.map((s) => s.country))], [stores]);
  const inCountry = stores.filter((s) => country === 'all' || s.country === country);
  const shown = inCountry.filter((s) => filter === 'all' || s.presence === filter);
  const current = stores.find((s) => s.id === selected) ?? null;

  const lastPassAge = monitor?.state?.last_success_at ? now - new Date(monitor.state.last_success_at).getTime() : Infinity;
  const monitorOk = lastPassAge < (monitor?.staleAfterMs ?? 20000);

  return (
    <div className="ops">
      <header className="ops-head">
        <a href="#/" className="t-back">Fogón</a>
        <h1>Presencia de tiendas</h1>
        <div className={`monitor-chip ${monitorOk ? 'ok' : 'bad'}`} title={JSON.stringify(monitor?.state?.last_pass ?? {})}>
          {monitor?.state?.last_success_at
            ? `Monitor: última pasada ${ago(monitor.state.last_success_at, now)}`
            : 'Monitor: sin pasadas registradas'}
        </div>
      </header>

      {loadError && <div className="ops-alert critical">No se pudo actualizar la consola: {loadError}. Se reintenta cada 3 s.</div>}
      {presenceError && <div className="ops-alert critical">No se puede leer el almacén de presencia. Los estados de conexión no están disponibles.</div>}
      {alerts.open.length > 0 && (
        <section className="ops-alerts" aria-label="Alertas abiertas">
          {alerts.open.map((a) => (
            <div key={a.id} className={`ops-alert ${a.severity}`}>
              <strong>{a.message}</strong>
              <span>Abierta {ago(a.opened_at, now)}, vista {a.occurrences} {a.occurrences === 1 ? 'vez' : 'veces'}</span>
            </div>
          ))}
        </section>
      )}

      <div className="ops-grid">
        <section className="ops-list">
          <div className="filters">
            <div className="seg" role="tablist" aria-label="Filtrar por estado">
              <button role="tab" aria-selected={filter === 'all'} className={filter === 'all' ? 'on' : ''} onClick={() => setFilter('all')}>
                Todas <b>{inCountry.length}</b>
              </button>
              {STATES.map((st) => (
                <button key={st.key} role="tab" aria-selected={filter === st.key} className={`${filter === st.key ? 'on' : ''} dot-${st.key}`} onClick={() => setFilter(st.key)}>
                  {st.label} <b>{inCountry.filter((s) => s.presence === st.key).length}</b>
                </button>
              ))}
            </div>
            <select value={country} onChange={(e) => setCountry(e.target.value)} aria-label="País">
              <option value="all">Todos los países</option>
              {countries.map((c) => <option key={c} value={c}>{c}</option>)}
            </select>
          </div>
          <table>
            <thead>
              <tr><th>Tienda</th><th>País</th><th>Estado</th><th>Última señal</th><th>Horario</th></tr>
            </thead>
            <tbody>
              {shown.map((s) => (
                <tr key={s.id} className={s.id === selected ? 'sel' : ''} onClick={() => setSelected(s.id)} tabIndex={0}
                  onKeyDown={(e) => e.key === 'Enter' && setSelected(s.id)}>
                  <td><b>{s.name}</b><small>{s.id}</small></td>
                  <td>{s.country}</td>
                  <td><span className={`state st-${s.presence}`}>{LABEL[s.presence]}</span>{s.warnedAt && s.presence === 'silent' && <small className="warned">avisada {ago(s.warnedAt, now)}</small>}</td>
                  <td>{ago(s.lastSeenAt, now)}</td>
                  <td>{s.openNow ? 'Abierta' : 'Cerrada'}</td>
                </tr>
              ))}
              {shown.length === 0 && <tr><td colSpan={5} className="empty">Ninguna tienda en este estado.</td></tr>}
            </tbody>
          </table>
        </section>

        <aside className="ops-detail">
          {current && token ? (
            <StoreDetail store={current} token={token} timeline={timeline} now={now} onDone={refresh} />
          ) : (
            <p className="empty">Elegí una tienda para ver su línea de tiempo y cambiar su estado.</p>
          )}
        </aside>
      </div>
    </div>
  );
}

function StoreDetail({ store, token, timeline, now, onDone }: { store: OpsStore; token: string; timeline: Entry[]; now: number; onDone: () => void }) {
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => { setReason(''); setMsg(null); }, [store.id]);

  const run = async (cmd: 'pause' | 'suspend' | 'lift', label: string) => {
    if (!reason.trim()) { setMsg('Escribí el motivo: queda en la línea de tiempo de la tienda.'); return; }
    setBusy(true);
    try {
      const r = await api<{ applied: boolean }>(token, 'POST', `/api/ops/stores/${store.id}/${cmd}`, { reason });
      setMsg(r.applied ? `${label}: listo.` : 'La tienda ya estaba en ese estado.');
      setReason('');
      onDone();
    } catch (e) {
      setMsg(e instanceof ApiError ? e.message : 'No se pudo aplicar. Probá de nuevo.');
    } finally { setBusy(false); }
  };

  return (
    <>
      <h2>{store.name}</h2>
      <p className="detail-sub">
        {store.id} en {store.country}, {store.openNow ? 'abierta' : 'cerrada'} por horario.{' '}
        <span className={`state st-${store.presence}`}>{LABEL[store.presence]}</span>; última señal {ago(store.lastSeenAt, now)}.
      </p>

      <div className="detail-actions">
        <label htmlFor="reason">Motivo</label>
        <input id="reason" value={reason} onChange={(e) => setReason(e.target.value)} placeholder="Ej.: el dueño pidió pausar por inventario" />
        <div className="row">
          {store.status !== 'manual_paused' && store.status !== 'suspended' && <button className="btn ghost" disabled={busy} onClick={() => run('pause', 'Tienda pausada')}>Pausar</button>}
          {store.status !== 'suspended' && <button className="btn danger" disabled={busy} onClick={() => run('suspend', 'Tienda suspendida')}>Suspender</button>}
          {store.status !== 'active' && <button className="btn primary" disabled={busy} onClick={() => run('lift', 'Tienda reactivada')}>Levantar {store.status === 'suspended' ? 'suspensión' : 'pausa'}</button>}
        </div>
        {msg && <p className="detail-msg" role="status">{msg}</p>}
      </div>

      <h3>Línea de tiempo</h3>
      <ol className="timeline">
        {timeline.map((e) => (
          <li key={e.id} className={`tl-${e.kind}`}>
            <time dateTime={e.at}>{when(e.at)}</time>
            <div>
              <b>{KIND[e.kind] ?? e.kind}</b>
              {e.from_status && e.to_status && <span className="tl-change">{LABEL[e.from_status] ?? e.from_status} a {LABEL[e.to_status] ?? e.to_status}</span>}
              <p>{e.cause}</p>
              <small>{ACTOR[e.actor_type]}: {e.actor_id}</small>
              {Object.keys(e.evidence ?? {}).length > 0 && (
                <details><summary>Evidencia</summary><pre>{JSON.stringify(e.evidence, null, 2)}</pre></details>
              )}
            </div>
          </li>
        ))}
        {timeline.length === 0 && <li className="empty">Sin cambios registrados.</li>}
      </ol>
    </>
  );
}
