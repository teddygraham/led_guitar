import type { GuitarLink } from './link';
import { SimulatedGuitar } from './simulator';

/**
 * Connects the app to the in-app simulated guitar. Bytes are copied in both
 * directions so neither side can share objects with the other, and writes
 * resolve on a later microtask, as a Bluetooth write would.
 */
export class SimulatorLink implements GuitarLink {
  readonly name = 'Simulated guitar';
  readonly simulated = true;
  private listeners = new Set<(bytes: Uint8Array) => void>();
  private disconnectListeners = new Set<() => void>();
  private connected = false;
  private timer: ReturnType<typeof setInterval> | null = null;

  /**
   * @param realtime Drive the guitar's clock from a timer. Tests pass false
   * and call `guitar.advance()` themselves.
   */
  constructor(
    readonly guitar: SimulatedGuitar = new SimulatedGuitar(),
    private readonly realtime = true,
    /** Called after every clock step, for the simulated player. */
    private readonly afterStep: () => void = () => {},
  ) {}

  async connect(): Promise<void> {
    this.connected = true;
    this.guitar.notify = (bytes) => {
      if (!this.connected) return;
      for (const listener of [...this.listeners]) listener(bytes.slice());
    };
    if (this.realtime && !this.timer) {
      let last = performance.now();
      this.timer = setInterval(() => {
        const now = performance.now();
        // A background tab throttles timers; cap the catch-up so the song
        // does not leap ahead when the tab comes back.
        this.guitar.advance(Math.min(now - last, 250));
        last = now;
        this.afterStep();
      }, 5);
    }
  }

  async disconnect(): Promise<void> {
    this.connected = false;
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
    for (const listener of [...this.disconnectListeners]) listener();
  }

  async writeControl(bytes: Uint8Array): Promise<void> {
    this.requireConnection();
    this.guitar.writeControl(bytes.slice());
  }

  async writeSongData(bytes: Uint8Array): Promise<void> {
    this.requireConnection();
    this.guitar.writeSongData(bytes.slice());
  }

  async readInfo(): Promise<Uint8Array> {
    this.requireConnection();
    return this.guitar.readInfo();
  }

  onNotification(listener: (bytes: Uint8Array) => void): () => void {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  }

  onDisconnect(listener: () => void): () => void {
    this.disconnectListeners.add(listener);
    return () => this.disconnectListeners.delete(listener);
  }

  private requireConnection(): void {
    if (!this.connected) throw new Error('Not connected to the guitar.');
  }
}
