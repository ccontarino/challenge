// Máquina de estados de la tienda. Quién puede mover qué:
//
//   active ◀──────────────▶ auto_paused        solo el monitor (pausa / reactiva)
//   active / auto_paused ─▶ manual_paused      la cocina o operaciones
//   manual_paused / auto ─▶ active             la cocina o operaciones
//   cualquiera ───────────▶ suspended          solo operaciones
//   suspended ────────────▶ active             solo operaciones, nunca solo
//
// "Conectada" y "en silencio" no son estados guardados: salen de la última
// señal de presencia y se calculan al leer.

export type StoreStatus = 'active' | 'auto_paused' | 'manual_paused' | 'suspended';
export type ActorType = 'person' | 'monitor' | 'ops' | 'system';
export type StoreCommand = 'pause' | 'resume' | 'suspend' | 'lift' | 'auto_pause' | 'auto_resume';

export type StoreDecision =
  | { kind: 'apply'; to: StoreStatus }
  | { kind: 'already' }
  | { kind: 'forbidden'; message: string }
  | { kind: 'error'; message: string };

const ALLOWED: Record<StoreCommand, ActorType[]> = {
  pause: ['person', 'ops'],
  resume: ['person', 'ops'],
  suspend: ['ops'],
  lift: ['ops'],
  auto_pause: ['monitor'],
  auto_resume: ['monitor'],
};

export function decideStoreCommand(from: StoreStatus, cmd: StoreCommand, actor: ActorType): StoreDecision {
  if (!ALLOWED[cmd].includes(actor)) {
    return { kind: 'forbidden', message: `La acción "${cmd}" no está permitida para ${actor}.` };
  }
  switch (cmd) {
    case 'pause':
      if (from === 'manual_paused') return { kind: 'already' };
      if (from === 'suspended') return { kind: 'error', message: 'La tienda está suspendida por operaciones.' };
      return { kind: 'apply', to: 'manual_paused' };
    case 'resume':
      if (from === 'active') return { kind: 'already' };
      if (from === 'suspended') {
        return { kind: 'forbidden', message: 'La tienda está suspendida por operaciones; solo operaciones puede levantarla.' };
      }
      return { kind: 'apply', to: 'active' };
    case 'suspend':
      return from === 'suspended' ? { kind: 'already' } : { kind: 'apply', to: 'suspended' };
    case 'lift':
      return from === 'active' ? { kind: 'already' } : { kind: 'apply', to: 'active' };
    case 'auto_pause':
      // El monitor solo pausa tiendas activas: nunca pisa una decisión humana.
      return from === 'active' ? { kind: 'apply', to: 'auto_paused' } : { kind: 'already' };
    case 'auto_resume':
      // Y solo reactiva lo que él mismo pausó.
      return from === 'auto_paused' ? { kind: 'apply', to: 'active' } : { kind: 'already' };
  }
}
