import type { Order, Store } from './types';

// Conexión en vivo de la terminal.
//
// Ciclo: foto del tablero (GET /board) → flujo SSE desde el cursor de esa foto
// → si el flujo se corta o se queda mudo, reintento con espera creciente y
// vuelta a empezar con una foto nueva. Nada se "acumula" del lado del cliente
// durante el corte: al volver, la foto trae el estado real y el feed trae lo
// que falte; el tablero aplica por versión, así que no hay duplicados.
//
// Usamos fetch + ReadableStream en vez de EventSource para mandar el token en
// la cabecera y para detectar conexiones muertas con nuestro propio reloj.

export type FeedState =
  | { kind: 'connecting'; since: number; attempt: number }
  | { kind: 'live'; since: number }
  | { kind: 'offline'; since: number; attempt: number; lastError: string };

export interface FeedHandlers {
  onSnapshot: (s: { store: Store; orders: Order[]; serverTime: string }) => void;
  onOrder: (o: Order) => void;
  onState: (s: FeedState) => void;
}

const SILENCE_LIMIT_MS = 25_000; // el servidor manda ping cada 10 s

export function startFeed(storeId: string, token: string, h: FeedHandlers): () => void {
  let stopped = false;
  let controller: AbortController | null = null;
  let offlineSince: number | null = null;
  let wakeSleep: (() => void) | null = null;

  const run = async () => {
    for (let attempt = 0; !stopped; attempt++) {
      h.onState(offlineSince ? { kind: 'offline', since: offlineSince, attempt, lastError: 'reintentando' } : { kind: 'connecting', since: Date.now(), attempt });
      controller = new AbortController();
      try {
        const snapRes = await fetch(`/api/stores/${storeId}/board`, { headers: { authorization: `Bearer ${token}` }, signal: controller.signal });
        if (!snapRes.ok) throw new Error(`foto ${snapRes.status}`);
        const snap = await snapRes.json();
        h.onSnapshot(snap);

        const res = await fetch(`/api/stores/${storeId}/stream?after=${snap.cursor}`, {
          headers: { authorization: `Bearer ${token}`, accept: 'text/event-stream' },
          signal: controller.signal,
        });
        if (!res.ok || !res.body) throw new Error(`flujo ${res.status}`);
        offlineSince = null;
        attempt = 0;
        h.onState({ kind: 'live', since: Date.now() });
        await readStream(res.body, controller, h);
        throw new Error('el servidor cerró el flujo');
      } catch (e) {
        if (stopped) return;
        offlineSince ??= Date.now();
        h.onState({ kind: 'offline', since: offlineSince, attempt, lastError: String((e as Error).message ?? e) });
        // 0.5 s, 1 s, 2 s, 4 s, tope 5 s, con algo de azar para no llegar todos juntos.
        const wait = Math.min(5000, 500 * 2 ** Math.min(attempt, 4)) * (0.8 + Math.random() * 0.4);
        await new Promise<void>((r) => { wakeSleep = r; setTimeout(r, wait); });
        wakeSleep = null;
      }
    }
  };

  // Al volver la red no esperamos al próximo intento: cortamos la espera.
  const wake = () => wakeSleep?.();
  // Si el sistema avisa que se fue la red, no esperamos a que el flujo se
  // quede mudo: cortamos ya y mostramos el estado real.
  const lost = () => controller?.abort();
  window.addEventListener('online', wake);
  window.addEventListener('offline', lost);
  run();
  return () => {
    stopped = true; controller?.abort();
    window.removeEventListener('online', wake); window.removeEventListener('offline', lost);
  };
}

async function readStream(body: ReadableStream<Uint8Array>, controller: AbortController, h: FeedHandlers) {
  const reader = body.getReader();
  const decoder = new TextDecoder();
  let buf = '';
  let lastData = Date.now();
  const watchdog = setInterval(() => {
    if (Date.now() - lastData > SILENCE_LIMIT_MS) controller.abort(); // conexión zombi
  }, 2000);
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return;
      lastData = Date.now();
      buf += decoder.decode(value, { stream: true });
      let idx: number;
      while ((idx = buf.indexOf('\n\n')) >= 0) {
        const chunk = buf.slice(0, idx);
        buf = buf.slice(idx + 2);
        const ev = parseEvent(chunk);
        if (ev?.event === 'order') h.onOrder(JSON.parse(ev.data));
      }
    }
  } finally {
    clearInterval(watchdog);
  }
}

export function parseEvent(chunk: string): { event: string; data: string; id?: string } | null {
  let event = 'message', data = '', id: string | undefined;
  for (const line of chunk.split('\n')) {
    if (line.startsWith(':')) continue;
    const i = line.indexOf(':');
    const field = i < 0 ? line : line.slice(0, i);
    const value = i < 0 ? '' : line.slice(i + 1).replace(/^ /, '');
    if (field === 'event') event = value;
    else if (field === 'data') data += (data ? '\n' : '') + value;
    else if (field === 'id') id = value;
  }
  return data ? { event, data, id } : null;
}
