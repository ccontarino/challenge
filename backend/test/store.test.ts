import { describe, it, expect } from 'vitest';
import { decideStoreCommand } from '../src/domain/store.js';

describe('máquina de estados de la tienda', () => {
  it('el monitor solo pausa tiendas activas, nunca pisa una decisión humana', () => {
    expect(decideStoreCommand('active', 'auto_pause', 'monitor')).toEqual({ kind: 'apply', to: 'auto_paused' });
    expect(decideStoreCommand('manual_paused', 'auto_pause', 'monitor').kind).toBe('already');
    expect(decideStoreCommand('suspended', 'auto_pause', 'monitor').kind).toBe('already');
  });

  it('el monitor solo reactiva lo que él pausó', () => {
    expect(decideStoreCommand('auto_paused', 'auto_resume', 'monitor')).toEqual({ kind: 'apply', to: 'active' });
    expect(decideStoreCommand('manual_paused', 'auto_resume', 'monitor').kind).toBe('already');
    expect(decideStoreCommand('suspended', 'auto_resume', 'monitor').kind).toBe('already');
  });

  it('una suspensión no la levanta la cocina', () => {
    expect(decideStoreCommand('suspended', 'resume', 'person').kind).toBe('forbidden');
    expect(decideStoreCommand('suspended', 'lift', 'person').kind).toBe('forbidden');
    expect(decideStoreCommand('suspended', 'lift', 'ops')).toEqual({ kind: 'apply', to: 'active' });
  });

  it('solo operaciones suspende', () => {
    expect(decideStoreCommand('active', 'suspend', 'person').kind).toBe('forbidden');
    expect(decideStoreCommand('active', 'suspend', 'ops')).toEqual({ kind: 'apply', to: 'suspended' });
  });

  it('una persona no puede hacerse pasar por el monitor', () => {
    expect(decideStoreCommand('active', 'auto_pause', 'person').kind).toBe('forbidden');
  });
});
