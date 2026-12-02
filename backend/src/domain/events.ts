import { z } from 'zod';

// Contrato de eventos de órdenes que emite el sistema de pedidos (aquí, el simulador).
// Entrega al menos una vez: el mismo eventId puede llegar varias veces, y una
// cancelación puede llegar antes que su creación.

const item = z.object({ name: z.string().min(1), qty: z.number().int().positive(), notes: z.string().optional() });

export const orderCreated = z.object({
  eventId: z.string().min(1),
  type: z.literal('order.created'),
  orderId: z.string().min(1),
  storeId: z.string().min(1),
  occurredAt: z.string().datetime(),
  payload: z.object({
    customerName: z.string().min(1),
    items: z.array(item).min(1),
    totalCents: z.number().int().nonnegative(),
  }),
});

export const orderCancelled = z.object({
  eventId: z.string().min(1),
  type: z.literal('order.cancelled'),
  orderId: z.string().min(1),
  storeId: z.string().min(1),
  occurredAt: z.string().datetime(),
  payload: z.object({ reason: z.string().default('Cancelada por el cliente') }).default({}),
});

export const orderEvent = z.discriminatedUnion('type', [orderCreated, orderCancelled]);
export type OrderEvent = z.infer<typeof orderEvent>;
export type OrderCreated = z.infer<typeof orderCreated>;
export type OrderCancelled = z.infer<typeof orderCancelled>;
