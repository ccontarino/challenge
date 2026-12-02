import { useState } from 'react';
import { shortCode } from '../lib/board';
import type { Order } from '../lib/types';

export type TicketAction = 'accept' | 'reject' | 'ready' | 'deliver';

const PREP_CHOICES = [10, 15, 20, 30, 45];
const REJECT_REASONS = ['Producto agotado', 'Cocina saturada', 'Cerramos en minutos'];

const mmss = (ms: number) => {
  const neg = ms < 0;
  const s = Math.floor(Math.abs(ms) / 1000);
  return `${neg ? '+' : ''}${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
};
// Horas en la zona de la tienda, no del dispositivo.
const clock = (iso: string | null, timeZone?: string) =>
  iso ? new Date(iso).toLocaleTimeString('es-AR', { hour: '2-digit', minute: '2-digit', hourCycle: 'h23', timeZone }) : '';

export function Ticket(p: {
  order: Order; serverNow: number; timeZone?: string; busy: boolean; disabled: boolean; defaultPrep: number;
  onAction: (a: TicketAction, extra?: { prepMinutes?: number; reason?: string }) => void;
}) {
  const { order: o } = p;
  const [prep, setPrep] = useState(PREP_CHOICES.includes(p.defaultPrep) ? p.defaultPrep : 15);
  const [rejecting, setRejecting] = useState(false);
  const lock = p.busy || p.disabled;

  let timer: React.ReactNode = null;
  if (o.status === 'new' && o.expiresAt && o.receivedAt) {
    const total = new Date(o.expiresAt).getTime() - new Date(o.receivedAt).getTime();
    const left = new Date(o.expiresAt).getTime() - p.serverNow;
    const frac = Math.max(0, Math.min(1, left / total));
    timer = (
      <div className={`fuse ${frac < 0.33 ? 'short' : ''}`} aria-label={`Vence en ${mmss(left)}`}>
        <div className="fuse-burn" style={{ transform: `scaleX(${frac})` }} />
        <span>{left > 0 ? `Vence en ${mmss(left)}` : 'Venciendo…'}</span>
      </div>
    );
  } else if (o.status === 'accepted' && o.acceptedAt && o.prepMinutes) {
    const due = new Date(o.acceptedAt).getTime() + o.prepMinutes * 60_000;
    const left = due - p.serverNow;
    timer = <div className={`cook-clock ${left < 0 ? 'late' : ''}`}>{left >= 0 ? `Faltan ${mmss(left)}` : `Atrasada ${mmss(left).slice(1)}`}</div>;
  } else if (o.status === 'ready') {
    timer = <div className="cook-clock">Lista desde las {clock(o.readyAt, p.timeZone)}</div>;
  }

  return (
    <article className={`ticket st-${o.status} ${p.busy ? 'busy' : ''}`} aria-label={`Orden ${shortCode(o.id)} de ${o.customerName}`}>
      <header className="ticket-head">
        <span className="ticket-code">{shortCode(o.id)}</span>
        <span className="ticket-who">{o.customerName}<small>Entró {clock(o.receivedAt, p.timeZone)}</small></span>
      </header>
      {timer}
      <ul className="ticket-items">
        {(o.items ?? []).map((it, i) => (
          <li key={i}><b>{it.qty}×</b> {it.name}{it.notes && <em>{it.notes}</em>}</li>
        ))}
      </ul>
      {o.acceptedBy === 'autoaceptación' && o.status === 'accepted' && <p className="ticket-note">Aceptada automáticamente</p>}

      <div className="ticket-actions">
        {o.status === 'new' && !rejecting && (
          <>
            <div className="prep" role="radiogroup" aria-label="Tiempo de cocina en minutos">
              {PREP_CHOICES.map((m) => (
                <button key={m} role="radio" aria-checked={prep === m} className={prep === m ? 'on' : ''} onClick={() => setPrep(m)} disabled={lock}>
                  {m}
                </button>
              ))}
              <span className="prep-unit">min</span>
            </div>
            <button className="btn primary" disabled={lock} onClick={() => p.onAction('accept', { prepMinutes: prep })}>
              Aceptar, {prep} min
            </button>
            <button className="btn ghost" disabled={lock} onClick={() => setRejecting(true)}>Rechazar</button>
          </>
        )}
        {o.status === 'new' && rejecting && (
          <div className="reject">
            <p>¿Por qué la rechazás?</p>
            {REJECT_REASONS.map((r) => (
              <button key={r} className="btn danger" disabled={lock} onClick={() => p.onAction('reject', { reason: r })}>{r}</button>
            ))}
            <button className="btn ghost" onClick={() => setRejecting(false)}>Volver</button>
          </div>
        )}
        {o.status === 'accepted' && <button className="btn primary" disabled={lock} onClick={() => p.onAction('ready')}>Marcar lista</button>}
        {o.status === 'ready' && <button className="btn primary" disabled={lock} onClick={() => p.onAction('deliver')}>Entregada al repartidor</button>}
      </div>
    </article>
  );
}
