// Terminal de cocina "sin pantalla" para make chaos: mismo algoritmo que la
// terminal web (foto + flujo desde el cursor + aplicar por versión), para
// medir desde afuera qué recibe una terminal real.

export interface Snap { id: string; version: number; status: string; hasCreation: boolean }

export class HeadlessTerminal {
  board = new Map<string, Snap>();
  received: Snap[] = [];            // todo lo que llegó por el flujo, sin filtrar
  sawNew = new Set<string>();       // órdenes que alguna vez estuvieron en 'new' (= habrían sonado)
  private ctrl: AbortController | null = null;
  private loop: Promise<void> | null = null;

  constructor(private api: string, private storeId: string, private token: string) {}

  private apply(o: Snap) {
    const cur = this.board.get(o.id);
    if (cur && cur.version >= o.version) return;
    this.board.set(o.id, o);
    if (o.status === 'new') this.sawNew.add(o.id);
  }

  async connect(): Promise<void> {
    this.ctrl = new AbortController();
    const h = { authorization: `Bearer ${this.token}` };
    const snap = await (await fetch(`${this.api}/api/stores/${this.storeId}/board`, { headers: h, signal: this.ctrl.signal })).json();
    for (const o of snap.orders) this.apply(o);
    const res = await fetch(`${this.api}/api/stores/${this.storeId}/stream?after=${snap.cursor}`, { headers: h, signal: this.ctrl.signal });
    const reader = res.body!.getReader();
    const dec = new TextDecoder();
    this.loop = (async () => {
      let buf = '';
      try {
        for (;;) {
          const { value, done } = await reader.read();
          if (done) return;
          buf += dec.decode(value, { stream: true });
          let i: number;
          while ((i = buf.indexOf('\n\n')) >= 0) {
            const chunk = buf.slice(0, i); buf = buf.slice(i + 2);
            if (!chunk.includes('event: order')) continue;
            const data = chunk.split('\n').find((l) => l.startsWith('data: '))!.slice(6);
            const o = JSON.parse(data) as Snap;
            this.received.push(o);
            this.apply(o);
          }
        }
      } catch { /* corte provocado */ }
    })();
  }

  disconnect() { this.ctrl?.abort(); }
  async waitClosed() { await this.loop; }

  visibleIds(): string[] {
    return [...this.board.values()].filter((o) => o.hasCreation).map((o) => o.id);
  }
}
