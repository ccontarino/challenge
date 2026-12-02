import type { Order } from './types';

// Coordinación entre pestañas del mismo navegador.
//
// - Líder por tienda con Web Locks: solo la pestaña que tiene el candado manda
//   la señal de presencia y hace sonar la alarma. Si se cierra, el navegador
//   suelta el candado y otra pestaña lo toma sola.
// - BroadcastChannel para compartir al instante el resultado de una acción y
//   para bloquear el botón en las demás pestañas mientras una acción viaja.
//
// Entre dispositivos distintos decide el servidor (arrendamiento de alarma en
// Redis). Ver ADR 0003.

export type TabMessage =
  | { type: 'order'; order: Order }
  | { type: 'pending'; orderId: string; on: boolean }
  | { type: 'alarm-owner'; deviceLeader: boolean | null };

export function deviceId(): string {
  try {
    let id = localStorage.getItem('fogon-device');
    if (!id) { id = `dev-${crypto.randomUUID().slice(0, 8)}`; localStorage.setItem('fogon-device', id); }
    return id;
  } catch {
    return `dev-${Math.random().toString(36).slice(2, 10)}`;
  }
}

export function startCoordination(storeId: string, onLeader: (leader: boolean) => void, onMessage: (m: TabMessage) => void) {
  const channel = typeof BroadcastChannel !== 'undefined' ? new BroadcastChannel(`fogon-${storeId}`) : null;
  channel?.addEventListener('message', (e) => onMessage(e.data as TabMessage));

  let release: (() => void) | null = null;
  let stopped = false;
  const abort = new AbortController(); // cancela la espera del candado si nos desmontan antes de obtenerlo
  if (navigator.locks?.request) {
    onLeader(false);
    navigator.locks.request(`fogon-leader-${storeId}`, { signal: abort.signal }, () => new Promise<void>((resolve) => {
      release = resolve;
      if (stopped) resolve(); else onLeader(true);
    })).catch((e) => { if (!stopped && (e as Error).name !== 'AbortError') onLeader(true); });
  } else {
    // Sin Web Locks (navegador viejo): cada pestaña se cree líder. Puede sonar
    // dos veces, pero nunca dejar de sonar. Las acciones siguen siendo seguras
    // porque la idempotencia está en el servidor.
    onLeader(true);
  }

  return {
    post: (m: TabMessage) => channel?.postMessage(m),
    stop: () => { stopped = true; abort.abort(); release?.(); channel?.close(); },
  };
}
