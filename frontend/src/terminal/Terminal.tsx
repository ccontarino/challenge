import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { api, ApiError, ensureToken } from '../lib/api';
import { applyMany, applyOrder, columns, needsAttention, shortCode, type Board } from '../lib/board';
import { startFeed, type FeedState } from '../lib/feed';
import { deviceId, startCoordination } from '../lib/coordination';
import { getAlarm, type AudioState } from '../lib/alarm';
import type { Order, Store } from '../lib/types';
import { Ticket, type TicketAction } from './Ticket';
import { StoreControls } from './StoreControls';

const HEARTBEAT_MS = 5000;
const ALARM_EVERY_MS = 2500;

interface Toast { id: number; text: string; tone: 'info' | 'error' }

export function Terminal({ storeId }: { storeId: string }) {
  const [token, setToken] = useState<string | null>(null);
  const [store, setStore] = useState<Store | null>(null);
  const [board, setBoard] = useState<Board>(new Map());
  const [feed, setFeed] = useState<FeedState>({ kind: 'connecting', since: Date.now(), attempt: 0 });
  const [skewMs, setSkewMs] = useState(0);
  const [tabLeader, setTabLeader] = useState(false);
  const [deviceAlarm, setDeviceAlarm] = useState<boolean | null | undefined>(undefined);
  const [presenceOk, setPresenceOk] = useState(true);
  const [audio, setAudio] = useState<AudioState>(getAlarm().state);
  const [pending, setPending] = useState<ReadonlySet<string>>(new Set());
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [now, setNow] = useState(Date.now());
  const coord = useRef<ReturnType<typeof startCoordination> | null>(null);

  const toast = useCallback((text: string, tone: Toast['tone'] = 'info') => {
    const id = Math.random();
    setToasts((t) => [...t.slice(-2), { id, text, tone }]);
    setTimeout(() => setToasts((t) => t.filter((x) => x.id !== id)), 4500);
  }, []);

  const markPending = (orderId: string, on: boolean) =>
    setPending((p) => { const n = new Set(p); on ? n.add(orderId) : n.delete(orderId); return n; });

  useEffect(() => { ensureToken(`kitchen:${storeId}`, `role=kitchen&storeId=${encodeURIComponent(storeId)}`).then(setToken); }, [storeId]);
  useEffect(() => { const off = getAlarm().onChange(setAudio); return () => { off(); }; }, []);
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 1000); return () => clearInterval(t); }, []);

  // Feed en vivo.
  useEffect(() => {
    if (!token) return;
    return startFeed(storeId, token, {
      onSnapshot: ({ store, orders, serverTime }) => {
        setStore(store);
        setSkewMs(new Date(serverTime).getTime() - Date.now());
        setBoard((b) => applyMany(b, orders));
      },
      onOrder: (o) => setBoard((b) => applyOrder(b, o)),
      onState: setFeed,
    });
  }, [storeId, token]);

  // Pestañas.
  useEffect(() => {
    const c = startCoordination(storeId, setTabLeader, (m) => {
      if (m.type === 'order') setBoard((b) => applyOrder(b, m.order));
      if (m.type === 'pending') markPending(m.orderId, m.on);
      if (m.type === 'alarm-owner') setDeviceAlarm(m.deviceLeader);
    });
    coord.current = c;
    return () => c.stop();
  }, [storeId]);

  // Señal de presencia: solo la pestaña líder, para no multiplicar el tráfico.
  useEffect(() => {
    if (!token || !tabLeader) return;
    const dev = deviceId();
    const beat = async () => {
      try {
        const r = await api<{ alarmLeader: boolean }>(token, 'POST', `/api/stores/${storeId}/heartbeat`, { deviceId: dev });
        setDeviceAlarm(r.alarmLeader); setPresenceOk(true);
        coord.current?.post({ type: 'alarm-owner', deviceLeader: r.alarmLeader });
      } catch (e) {
        // Sin servidor o sin almacén de presencia: no sabemos quién suena →
        // sonamos nosotros (falla abierta de la alarma).
        setDeviceAlarm(null); setPresenceOk(false);
        coord.current?.post({ type: 'alarm-owner', deviceLeader: null });
      }
    };
    beat();
    const t = setInterval(beat, HEARTBEAT_MS);
    return () => clearInterval(t);
  }, [storeId, token, tabLeader]);

  // Estado de la tienda (pausas del monitor u operaciones).
  useEffect(() => {
    if (!token) return;
    const t = setInterval(() => api<Store>(token, 'GET', `/api/stores/${storeId}/status`).then(setStore).catch(() => {}), 8000);
    return () => clearInterval(t);
  }, [storeId, token]);

  const attention = needsAttention(board);
  const iRing = tabLeader && deviceAlarm !== false;

  // Alarma.
  useEffect(() => {
    if (!attention || !iRing) return;
    const ring = () => getAlarm().ring();
    ring();
    const t = setInterval(ring, ALARM_EVERY_MS);
    return () => clearInterval(t);
  }, [attention, iRing]);

  // Título de la pestaña: aviso visible aunque el audio esté bloqueado.
  const cols = useMemo(() => columns(board), [board]);
  useEffect(() => {
    document.title = cols.fresh.length ? `(${cols.fresh.length}) Nueva orden · ${store?.name ?? storeId}` : `${store?.name ?? storeId} · Fogón`;
  }, [cols.fresh.length, store, storeId]);

  const act = async (order: Order, action: TicketAction, extra: { prepMinutes?: number; reason?: string } = {}) => {
    if (!token) return;
    markPending(order.id, true);
    coord.current?.post({ type: 'pending', orderId: order.id, on: true });
    try {
      const r = await api<{ applied: boolean; message?: string; order: Order }>(token, 'POST', `/api/orders/${order.id}/actions`, { action, ...extra });
      setBoard((b) => applyOrder(b, r.order));
      coord.current?.post({ type: 'order', order: r.order });
      // Otra pantalla se adelantó: no es un error, solo se informa.
      if (!r.applied && r.message) toast(`${r.message} Otra pantalla se adelantó.`);
    } catch (e) {
      if (e instanceof ApiError && e.body?.order) {
        setBoard((b) => applyOrder(b, e.body.order));
        toast(e.message, 'error');
      } else {
        toast('No se pudo enviar. Revisá la conexión y probá de nuevo.', 'error');
      }
    } finally {
      markPending(order.id, false);
      coord.current?.post({ type: 'pending', orderId: order.id, on: false });
    }
  };

  const serverNow = now + skewMs;
  const offline = feed.kind !== 'live';

  return (
    <div className={`terminal ${attention ? 'has-new' : ''}`}>
      <header className="t-head">
        <div className="t-store">
          <a href="#/" className="t-back" aria-label="Cambiar de tienda">Fogón</a>
          <h1>{store?.name ?? storeId}</h1>
          <ConnectionPill feed={feed} now={now} presenceOk={presenceOk} />
        </div>
        {store && token && <StoreControls store={store} token={token} onStore={setStore} toast={toast} />}
      </header>

      <Banners
        feed={feed} now={now} audio={audio} attention={attention} iRing={iRing}
        deviceAlarm={deviceAlarm} tabLeader={tabLeader} store={store}
      />

      <main className="rail" aria-busy={feed.kind === 'connecting'}>
        <Column title="Nuevas" count={cols.fresh.length} tone="new" empty="Sin órdenes nuevas. Cuando entre una, suena la alarma.">
          {cols.fresh.map((o) => (
            <Ticket key={o.id} order={o} serverNow={serverNow} timeZone={store?.timezone} busy={pending.has(o.id)} disabled={offline}
              defaultPrep={store?.defaultPrepMinutes ?? 15} onAction={(a, x) => act(o, a, x)} />
          ))}
        </Column>
        <Column title="En cocina" count={cols.cooking.length} tone="cooking" empty="Nada en preparación.">
          {cols.cooking.map((o) => (
            <Ticket key={o.id} order={o} serverNow={serverNow} timeZone={store?.timezone} busy={pending.has(o.id)} disabled={offline}
              defaultPrep={store?.defaultPrepMinutes ?? 15} onAction={(a, x) => act(o, a, x)} />
          ))}
        </Column>
        <Column title="Listas" count={cols.ready.length} tone="ready" empty="Nada esperando al repartidor.">
          {cols.ready.map((o) => (
            <Ticket key={o.id} order={o} serverNow={serverNow} timeZone={store?.timezone} busy={pending.has(o.id)} disabled={offline}
              defaultPrep={store?.defaultPrepMinutes ?? 15} onAction={(a, x) => act(o, a, x)} />
          ))}
        </Column>
      </main>

      <ClosedStrip orders={cols.closed} />

      <div className="toasts" role="status" aria-live="polite">
        {toasts.map((t) => <div key={t.id} className={`toast ${t.tone}`}>{t.text}</div>)}
      </div>
    </div>
  );
}

function Column({ title, count, tone, empty, children }: { title: string; count: number; tone: string; empty: string; children: React.ReactNode }) {
  return (
    <section className={`col col-${tone}`} aria-label={`${title}: ${count}`}>
      <h2><span>{title}</span><span className="col-count">{count}</span></h2>
      <div className="col-body">{count === 0 ? <p className="col-empty">{empty}</p> : children}</div>
    </section>
  );
}

const fmtSince = (ms: number) => {
  const s = Math.max(0, Math.floor(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};

function ConnectionPill({ feed, now, presenceOk }: { feed: FeedState; now: number; presenceOk: boolean }) {
  if (feed.kind === 'live') {
    return <span className={`pill ${presenceOk ? 'ok' : 'warn'}`}>{presenceOk ? 'En línea' : 'En línea, sin señal de presencia'}</span>;
  }
  if (feed.kind === 'connecting') return <span className="pill wait">Conectando…</span>;
  return <span className="pill bad">Sin conexión hace {fmtSince(now - feed.since)}</span>;
}

function Banners(p: {
  feed: FeedState; now: number; audio: AudioState; attention: boolean; iRing: boolean;
  deviceAlarm: boolean | null | undefined; tabLeader: boolean; store: Store | null;
}) {
  const out: React.ReactNode[] = [];
  if (p.store && p.store.status !== 'active') {
    const text = {
      auto_paused: 'Fogón pausó la tienda porque no recibía señal de esta terminal. Se reactiva sola en cuanto vuelve la conexión.',
      manual_paused: 'La tienda está pausada: no entran órdenes nuevas.',
      suspended: 'Operaciones suspendió la tienda. Para reactivarla, contactá a soporte.',
    }[p.store.status];
    out.push(<div key="paused" className="banner paused">{text}</div>);
  }
  if (p.feed.kind === 'offline') {
    out.push(
      <div key="off" className="banner offline">
        Sin conexión hace {fmtSince(p.now - p.feed.since)}. Las órdenes que entren mientras tanto aparecen solas al volver; no hace falta recargar.
      </div>,
    );
  }
  if (p.iRing && p.audio !== 'ready') {
    out.push(
      <button key="audio" className={`banner audio ${p.attention ? 'urgent' : ''}`} onClick={() => getAlarm().unlock()}>
        {p.audio === 'unsupported'
          ? 'Este navegador no puede reproducir la alarma. Mantené la pantalla a la vista.'
          : 'El navegador bloqueó el sonido. Tocá acá para activar la alarma de órdenes nuevas.'}
      </button>,
    );
  }
  if (p.tabLeader && p.deviceAlarm === false) {
    out.push(<div key="elsewhere" className="banner quiet">La alarma suena en otra terminal de esta tienda.</div>);
  } else if (!p.tabLeader) {
    out.push(<div key="tab" className="banner quiet">Esta tienda ya está abierta en otra pestaña; la alarma suena allá.</div>);
  }
  return out.length ? <div className="banners">{out}</div> : null;
}

const CLOSED_LABEL: Record<string, string> = { delivered: 'Entregada', rejected: 'Rechazada', cancelled: 'Cancelada', expired: 'Vencida' };

function ClosedStrip({ orders }: { orders: Order[] }) {
  const [open, setOpen] = useState(false);
  return (
    <footer className="closed">
      <button className="closed-toggle" aria-expanded={open} onClick={() => setOpen(!open)}>
        Cerradas en las últimas 2 horas ({orders.length})
      </button>
      {open && (
        <ul className="closed-list">
          {orders.map((o) => (
            <li key={o.id} className={`closed-${o.status}`}>
              <strong>{shortCode(o.id)}</strong> {o.customerName ?? '—'}
              <span>{CLOSED_LABEL[o.status]}{o.closeReason ? `: ${o.closeReason}` : ''}</span>
            </li>
          ))}
        </ul>
      )}
    </footer>
  );
}
