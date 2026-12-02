import { describe, it, expect } from 'vitest';
import { decideKitchenAction, canCustomerCancel, type OrderStatus } from '../src/domain/order.js';

const o = (status: OrderStatus) => ({ status });

describe('máquina de estados de la orden', () => {
  it('camino feliz: nueva → aceptada → lista → entregada', () => {
    expect(decideKitchenAction(o('new'), 'accept')).toEqual({ kind: 'apply', to: 'accepted' });
    expect(decideKitchenAction(o('accepted'), 'ready')).toEqual({ kind: 'apply', to: 'ready' });
    expect(decideKitchenAction(o('ready'), 'deliver')).toEqual({ kind: 'apply', to: 'delivered' });
  });

  it('aceptar dos veces es idempotente, no un error (dos pestañas)', () => {
    const d = decideKitchenAction(o('accepted'), 'accept');
    expect(d.kind).toBe('already');
  });

  it('aceptar una orden que otra pantalla ya marcó lista tampoco es error', () => {
    expect(decideKitchenAction(o('ready'), 'accept').kind).toBe('already');
  });

  it('saltarse un paso devuelve INVALID_TRANSITION con mensaje claro', () => {
    const d = decideKitchenAction(o('new'), 'deliver');
    expect(d).toMatchObject({ kind: 'error', code: 'INVALID_TRANSITION' });
    if (d.kind === 'error') expect(d.message).toMatch(/nueva a entregada/);
  });

  it('una orden cancelada, vencida o rechazada no admite acciones', () => {
    for (const s of ['cancelled', 'expired'] as const) {
      expect(decideKitchenAction(o(s), 'accept')).toMatchObject({ kind: 'error', code: 'ORDER_CLOSED' });
    }
    expect(decideKitchenAction(o('rejected'), 'accept')).toMatchObject({ kind: 'error', code: 'ORDER_CLOSED' });
  });

  it('rechazar solo desde nueva; repetir el rechazo es idempotente', () => {
    expect(decideKitchenAction(o('new'), 'reject')).toEqual({ kind: 'apply', to: 'rejected' });
    expect(decideKitchenAction(o('rejected'), 'reject').kind).toBe('already');
    expect(decideKitchenAction(o('accepted'), 'reject')).toMatchObject({ kind: 'error', code: 'INVALID_TRANSITION' });
  });

  it('el cliente puede cancelar hasta que la orden se entrega', () => {
    expect(canCustomerCancel('new')).toBe(true);
    expect(canCustomerCancel('ready')).toBe(true);
    expect(canCustomerCancel('delivered')).toBe(false);
    expect(canCustomerCancel('expired')).toBe(false);
  });
});
