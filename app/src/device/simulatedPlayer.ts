// A stand-in for the person holding the guitar. It "plucks" the simulated
// guitar at roughly the right times, with a set accuracy, so the scoring
// path can be exercised with no hardware. It belongs to the simulator, not
// to the app: the app only ever learns what happened from note results.

import { Mode, State } from '../protocol/constants';
import type { SimulatedGuitar } from './simulator';

export interface PlayerOptions {
  /** Chance of playing each note correctly, 0 to 1. */
  accuracy: number;
  /** Largest timing error in real ms, early or late. */
  jitterMs: number;
  /** How long the player takes to find a note in wait mode, real ms. */
  reactionMs: number;
  seed: number;
}

export class SimulatedPlayer {
  enabled = false;
  options: PlayerOptions = { accuracy: 0.9, jitterMs: 40, reactionMs: 350, seed: 1 };
  private rng: () => number;
  /** Notes already attempted in this pass, so each gets one try. */
  private attempted = new Set<number>();
  private lastPosition = 0;
  private waitingSince = -1;

  constructor(
    private readonly guitar: SimulatedGuitar,
    options: Partial<PlayerOptions> = {},
  ) {
    Object.assign(this.options, options);
    this.rng = mulberry32(this.options.seed);
  }

  /** Call after every simulator clock step. */
  tick(): void {
    const d = this.guitar.debug;
    if (d.positionMs < this.lastPosition) this.attempted.clear(); // loop wrap or seek back
    this.lastPosition = d.positionMs;
    if (!this.enabled || d.mode === Mode.Listen) return;

    if (d.state === State.Waiting) {
      if (this.waitingSince < 0) this.waitingSince = d.clockMs;
      if (d.clockMs - this.waitingSince < this.options.reactionMs) return;
      this.waitingSince = -1;
      // Everything due at the gate: one note, or the members of a chord.
      for (let i = 0; i < d.events.length; i++) {
        const e = d.events[i];
        if (e.startMs > d.positionMs) break;
        if (this.guitar.isPending(i)) this.attempt(e.string, e.fret, true);
      }
      return;
    }
    this.waitingSince = -1;
    if (d.state !== State.Playing || d.mode !== Mode.Follow) return;

    const rate = d.tempo / 100;
    for (let i = lowerBound(d.events, d.positionMs - 400 * rate); i < d.events.length; i++) {
      const e = d.events[i];
      if (e.startMs > d.positionMs + this.options.jitterMs * rate) break;
      if (this.attempted.has(i) || !this.guitar.isPending(i)) continue;
      // Each note gets its own fixed timing error, decided on first sight.
      const error = (hash(i * 7919 + this.options.seed) * 2 - 1) * this.options.jitterMs * rate;
      if (d.positionMs < e.startMs + error) continue;
      this.attempted.add(i);
      this.attempt(e.string, e.fret, false);
    }
  }

  private attempt(string: number, fret: number, mustPlay: boolean): void {
    const roll = this.rng();
    if (roll < this.options.accuracy) this.guitar.pluck(string, fret);
    else if (mustPlay || this.rng() < 0.5) this.guitar.pluck(string, fret === 0 ? 1 : fret - 1);
    // Otherwise the note is left unplayed and the guitar reports a miss.
  }
}

function lowerBound(events: { startMs: number }[], ms: number): number {
  let lo = 0;
  let hi = events.length;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if (events[mid].startMs < ms) lo = mid + 1;
    else hi = mid;
  }
  return lo;
}

function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function hash(n: number): number {
  return mulberry32(n)();
}
