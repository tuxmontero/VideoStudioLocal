export interface HubEvent {
  topic: string;
  type: string;
  payload: unknown;
  ts: number;
}

type Listener = (event: HubEvent) => void;

/**
 * Hub mínimo de eventos. En F2 lo usan los jobs (progreso) y en F6 el
 * streaming de IA; de momento sirve para validar WS y SSE de punta a punta.
 */
export class EventHub {
  private readonly listeners = new Set<Listener>();

  subscribe(listener: Listener): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  broadcast(event: Omit<HubEvent, 'ts'>): void {
    const full: HubEvent = { ...event, ts: Date.now() };
    for (const listener of this.listeners) {
      try {
        listener(full);
      } catch {
        // Un cliente roto no debe tumbar el hub.
      }
    }
  }

  get clientCount(): number {
    return this.listeners.size;
  }
}