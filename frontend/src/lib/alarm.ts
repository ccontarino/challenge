// Alarma de orden nueva con Web Audio (sin archivos de sonido).
//
// Los navegadores bloquean el audio hasta que la persona toca la página. No
// lo escondemos: el estado 'blocked' se muestra en pantalla con una franja
// que pide un toque, y mientras tanto el tablero parpadea y el título de la
// pestaña avisa. (Incidente: el navegador bloqueó el audio y nadie lo supo.)

export type AudioState = 'blocked' | 'ready' | 'unsupported';

export class Alarm {
  private ctx: AudioContext | null = null;
  private listeners = new Set<(s: AudioState) => void>();
  state: AudioState = 'blocked';

  constructor() {
    const Ctx = window.AudioContext ?? (window as any).webkitAudioContext;
    if (!Ctx) { this.state = 'unsupported'; return; }
    this.ctx = new Ctx();
    this.ctx.onstatechange = () => this.refresh();
    this.refresh();
    // Cualquier toque en la página desbloquea.
    const unlock = () => this.unlock();
    window.addEventListener('pointerdown', unlock, { capture: true });
    window.addEventListener('keydown', unlock, { capture: true });
  }

  onChange(fn: (s: AudioState) => void) { this.listeners.add(fn); fn(this.state); return () => this.listeners.delete(fn); }

  private refresh() {
    const next: AudioState = !this.ctx ? 'unsupported' : this.ctx.state === 'running' ? 'ready' : 'blocked';
    if (next !== this.state) { this.state = next; this.listeners.forEach((l) => l(next)); }
  }

  async unlock() {
    if (!this.ctx || this.ctx.state === 'running') return;
    try { await this.ctx.resume(); } catch { /* sigue bloqueado */ }
    this.refresh();
  }

  // Dos tonos cortos y ascendentes, fuertes: tiene que oírse sobre una campana extractora.
  ring(): boolean {
    if (!this.ctx || this.ctx.state !== 'running') { this.refresh(); return false; }
    const t0 = this.ctx.currentTime;
    for (const [i, freq] of [880, 1320, 880, 1320].entries()) {
      const osc = this.ctx.createOscillator();
      const gain = this.ctx.createGain();
      osc.type = 'square';
      osc.frequency.value = freq;
      const start = t0 + i * 0.18;
      gain.gain.setValueAtTime(0.0001, start);
      gain.gain.exponentialRampToValueAtTime(0.25, start + 0.02);
      gain.gain.exponentialRampToValueAtTime(0.0001, start + 0.16);
      osc.connect(gain).connect(this.ctx.destination);
      osc.start(start);
      osc.stop(start + 0.17);
    }
    return true;
  }
}

let shared: Alarm | null = null;
export const getAlarm = () => (shared ??= new Alarm());
