export type OrderStatus = 'new' | 'accepted' | 'ready' | 'delivered' | 'rejected' | 'cancelled' | 'expired';

export interface Order {
  id: string;
  storeId: string;
  status: OrderStatus;
  version: number;
  customerName: string | null;
  items: { name: string; qty: number; notes?: string }[] | null;
  totalCents: number | null;
  placedAt: string | null;
  receivedAt: string | null;
  expiresAt: string | null;
  prepMinutes: number | null;
  acceptedAt: string | null;
  acceptedBy: string | null;
  readyAt: string | null;
  closedAt: string | null;
  closeReason: string | null;
  hasCreation: boolean;
}

export type StoreStatus = 'active' | 'auto_paused' | 'manual_paused' | 'suspended';

export interface Store {
  id: string;
  name: string;
  country: string;
  timezone: string;
  autoAccept: boolean;
  defaultPrepMinutes: number;
  status: StoreStatus;
  statusChangedAt: string;
  warnedAt: string | null;
  openNow: boolean;
}
