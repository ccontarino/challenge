import { useState } from 'react';
import { api, ApiError } from '../lib/api';
import type { Store } from '../lib/types';

const PAUSE_REASONS = ['Mucha demanda', 'Faltan insumos', 'Problema en la cocina', 'Cerramos antes'];

export function StoreControls({ store, token, onStore, toast }: {
  store: Store; token: string; onStore: (s: Store) => void; toast: (t: string, tone?: 'info' | 'error') => void;
}) {
  const [asking, setAsking] = useState(false);
  const [busy, setBusy] = useState(false);

  const run = async (fn: () => Promise<unknown>) => {
    setBusy(true);
    try {
      await fn();
      onStore(await api<Store>(token, 'GET', `/api/stores/${store.id}/status`));
    } catch (e) {
      toast(e instanceof ApiError ? e.message : 'No se pudo guardar. Revisá la conexión.', 'error');
    } finally {
      setBusy(false); setAsking(false);
    }
  };

  const paused = store.status === 'manual_paused' || store.status === 'auto_paused';

  return (
    <div className="controls">
      <label className="switch">
        <input type="checkbox" checked={store.autoAccept} disabled={busy}
          onChange={(e) => run(() => api(token, 'PATCH', `/api/stores/${store.id}/settings`, { autoAccept: e.target.checked }))} />
        <span>Aceptar órdenes automáticamente</span>
      </label>

      {store.status === 'active' && !asking && (
        <button className="btn ghost light" disabled={busy} onClick={() => setAsking(true)}>Pausar tienda</button>
      )}
      {asking && (
        <div className="pause-menu" role="dialog" aria-label="Motivo de la pausa">
          <span>Pausar por:</span>
          {PAUSE_REASONS.map((r) => (
            <button key={r} className="btn ghost light" disabled={busy}
              onClick={() => run(() => api(token, 'POST', `/api/stores/${store.id}/pause`, { reason: r }))}>{r}</button>
          ))}
          <button className="btn link" onClick={() => setAsking(false)}>Cancelar</button>
        </div>
      )}
      {paused && (
        <button className="btn primary" disabled={busy}
          onClick={() => run(() => api(token, 'POST', `/api/stores/${store.id}/resume`, { reason: 'Reactivada desde la terminal' }))}>
          Reabrir tienda
        </button>
      )}
    </div>
  );
}
