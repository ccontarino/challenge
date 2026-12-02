import { describe, it, expect } from 'vitest';
import { applyMany, applyOrder, columns, needsAttention } from './board';
import { parseEvent } from './feed';
import type { Order } from './types';

const order = (id: string, status: Order['status'], version: number, extra: Partial<Order> = {}): Order => ({
  id, storeId: 'AR-001', status, version, customerName: 'Ana', items: [{ name: 'Empanada', qty: 1 }], totalCents: 100,
  placedAt: null, receivedAt: '2026-12-02T15:00:00Z', expiresAt: null, prepMinutes: null, acceptedAt: null, acceptedBy: null,
  readyAt: null, closedAt: null, closeReason: null, hasCreation: true, ...extra,
});

describe('tablero', () => {
  it('el mismo evento diez veces deja una sola orden', () => {
    const b = applyMany(new Map(), Array.from({ length: 10 }, () => order('o1', 'new', 1)));
    expect(b.size).toBe(1);
  });

  it('una versión vieja que llega tarde no retrocede la orden', () => {
    let b = applyOrder(new Map(), order('o1', 'accepted', 2));
    b = applyOrder(b, order('o1', 'new', 1));
    expect(b.get('o1')!.status).toBe('accepted');
  });

  it('una orden que llegó cancelada nunca pide atención (no suena)', () => {
    const b = applyMany(new Map(), [
      order('o1', 'cancelled', 1, { hasCreation: false }),
      order('o1', 'cancelled', 2, { hasCreation: true }),
    ]);
    expect(needsAttention(b)).toBe(false);
    expect(columns(b).fresh).toHaveLength(0);
  });

  it('las cerradas sin creación (solo lápida) no se muestran', () => {
    const b = applyOrder(new Map(), order('o1', 'cancelled', 1, { hasCreation: false }));
    expect(columns(b).closed).toHaveLength(0);
  });
});

describe('parser SSE', () => {
  it('lee id, evento y datos; ignora comentarios', () => {
    expect(parseEvent(': hola\nid: 7\nevent: order\ndata: {"a":1}')).toEqual({ id: '7', event: 'order', data: '{"a":1}' });
    expect(parseEvent(': solo comentario')).toBeNull();
  });
});
