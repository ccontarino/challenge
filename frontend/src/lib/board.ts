import type { Order } from './types';

// Estado del tablero: un mapa id → orden. Toda fuente (foto inicial, feed SSE,
// respuesta de una acción, mensaje de otra pestaña) pasa por `applyOrder`,
// que solo acepta versiones más nuevas. Por eso repetir, reordenar o solapar
// fuentes nunca duplica ni retrocede una orden.

export type Board = ReadonlyMap<string, Order>;

export function applyOrder(board: Board, o: Order): Board {
  const cur = board.get(o.id);
  if (cur && cur.version >= o.version) return board;
  const next = new Map(board);
  next.set(o.id, o);
  return next;
}

export function applyMany(board: Board, orders: Order[]): Board {
  let b = board;
  for (const o of orders) b = applyOrder(b, o);
  return b;
}

export const columns = (board: Board) => {
  const all = [...board.values()];
  const by = (s: Order['status']) => all.filter((o) => o.status === s);
  const oldestFirst = (a: Order, b: Order) => (a.receivedAt ?? '').localeCompare(b.receivedAt ?? '');
  return {
    fresh: by('new').sort(oldestFirst),
    cooking: by('accepted').sort(oldestFirst),
    ready: by('ready').sort(oldestFirst),
    closed: all
      .filter((o) => ['delivered', 'rejected', 'cancelled', 'expired'].includes(o.status) && o.hasCreation)
      .sort((a, b) => (b.closedAt ?? '').localeCompare(a.closedAt ?? '')),
  };
};

// ¿Hay algo que deba hacer sonar la alarma? Solo órdenes en 'new'. Una orden
// que llegó ya cancelada nunca estuvo en 'new', así que nunca suena.
export const needsAttention = (board: Board) => [...board.values()].some((o) => o.status === 'new');

export const shortCode = (id: string) => id.replace(/[^a-zA-Z0-9]/g, '').slice(-4).toUpperCase();
