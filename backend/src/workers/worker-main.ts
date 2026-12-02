import { config } from '../lib/config.js';
import { log } from '../lib/log.js';
import { expireDue } from '../services/orders.js';

// Proceso que vence órdenes que nadie aceptó en N segundos.
// Si este proceso cae, las órdenes vencen tarde pero vencen: la condición es
// "expires_at < now()", no "pasó un tick".

async function loop() {
  for (;;) {
    try {
      const n = await expireDue();
      if (n > 0) log('info', 'orders_expired', { count: n });
    } catch (e) {
      log('error', 'expirer_failed', { error: String(e) });
    }
    await new Promise((r) => setTimeout(r, config.expirerIntervalMs));
  }
}

log('info', 'worker_started', { orderExpireS: config.orderExpireS });
loop();
