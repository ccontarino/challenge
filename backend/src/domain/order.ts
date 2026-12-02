// Máquina de estados de la orden. Función pura: recibe la orden actual y una
// acción, y dice qué hacer. La capa de base de datos solo ejecuta la decisión
// dentro de una transacción con la fila bloqueada.
//
//   new ──accept──▶ accepted ──ready──▶ ready ──deliver──▶ delivered
//    │                 │                  │
//    ├──reject──▶ rejected                │
//    ├──(timer)──▶ expired                │
//    └──(cliente cancela)─────────────────┴──▶ cancelled
//
// Idempotencia: repetir una acción que ya ocurrió (o que la orden ya superó en
// el camino feliz) no es error: devuelve "ya aplicada" con la orden actual.
// Así, dos pestañas que aceptan a la vez ven ambas la orden aceptada.

export type OrderStatus = 'new' | 'accepted' | 'ready' | 'delivered' | 'rejected' | 'cancelled' | 'expired';
export type KitchenAction = 'accept' | 'reject' | 'ready' | 'deliver';

export const TERMINAL: ReadonlySet<OrderStatus> = new Set(['delivered', 'rejected', 'cancelled', 'expired']);

const HAPPY_RANK: Partial<Record<OrderStatus, number>> = { new: 0, accepted: 1, ready: 2, delivered: 3 };
const ACTION_TARGET: Record<KitchenAction, OrderStatus> = {
  accept: 'accepted', reject: 'rejected', ready: 'ready', deliver: 'delivered',
};

export interface OrderLike { status: OrderStatus }

export type Decision =
  | { kind: 'apply'; to: OrderStatus }
  | { kind: 'already'; reason: string }
  | { kind: 'error'; code: 'INVALID_TRANSITION' | 'ORDER_CLOSED'; message: string };

const LABEL: Record<OrderStatus, string> = {
  new: 'nueva', accepted: 'aceptada', ready: 'lista', delivered: 'entregada',
  rejected: 'rechazada', cancelled: 'cancelada por el cliente', expired: 'vencida',
};

export function decideKitchenAction(order: OrderLike, action: KitchenAction): Decision {
  const from = order.status;
  const to = ACTION_TARGET[action];

  if (action === 'reject') {
    if (from === 'new') return { kind: 'apply', to };
    if (from === 'rejected') return { kind: 'already', reason: 'La orden ya estaba rechazada.' };
    return closedOrInvalid(from, to);
  }

  const fromRank = HAPPY_RANK[from];
  const toRank = HAPPY_RANK[to]!;
  if (fromRank === undefined) return closedOrInvalid(from, to);
  if (fromRank >= toRank) return { kind: 'already', reason: `La orden ya está ${LABEL[from]}.` };
  if (fromRank === toRank - 1) return { kind: 'apply', to };
  return {
    kind: 'error', code: 'INVALID_TRANSITION',
    message: `No se puede pasar de ${LABEL[from]} a ${LABEL[to]}: falta un paso intermedio.`,
  };
}

function closedOrInvalid(from: OrderStatus, to: OrderStatus): Decision {
  if (TERMINAL.has(from)) {
    return { kind: 'error', code: 'ORDER_CLOSED', message: `La orden está ${LABEL[from]}; ya no admite cambios.` };
  }
  return { kind: 'error', code: 'INVALID_TRANSITION', message: `No se puede pasar de ${LABEL[from]} a ${LABEL[to]}.` };
}

// La cancelación del cliente: llega por la ingesta, no por la terminal.
export function canCustomerCancel(from: OrderStatus): boolean {
  return from === 'new' || from === 'accepted' || from === 'ready';
}

export function isValidPrepMinutes(n: unknown): n is number {
  return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 180;
}
