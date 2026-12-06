// Two views of the song: a scrolling tab that follows the playhead, and an
// overview strip of every bar for jumping around and setting a loop.

import { Flag, Result, STRING_COUNT } from '../protocol/constants';
import type { Bar, Song } from '../song/types';
import { COLORS, prepare } from './canvas';

/** What the views need to know about the current session. */
export interface TabState {
  song: Song | null;
  positionMs: number;
  /** Latest result for each event in this pass; absent means not played yet. */
  outcome: Map<number, number>;
  /** Events that got a wrong note before being hit (wait mode). */
  slipped: Set<number>;
  loop: { startMs: number; endMs: number } | null;
  /** Index of the next event the guitar expects, or -1. */
  nextEvent: number;
}

const PX_PER_MS = 0.14;
const PLAYHEAD = 0.22;

export function barAt(bars: Bar[], ms: number): number {
  let lo = 0;
  let hi = bars.length - 1;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (bars[mid].startMs <= ms) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}

function techniqueMark(flags: number): string {
  if (flags & Flag.Legato) return 'h';
  if (flags & Flag.Bend) return 'b';
  if (flags & Flag.Slide) return '/';
  if (flags & Flag.Tremolo) return '~';
  if (flags & Flag.PalmMute) return 'pm';
  if (flags & Flag.Harmonic) return '◇';
  return '';
}

export class TabView {
  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly getState: () => TabState,
    onSeek: (ms: number) => void,
  ) {
    canvas.addEventListener('click', (ev) => {
      const { song, positionMs } = this.getState();
      if (!song) return;
      const x = ev.clientX - canvas.getBoundingClientRect().left;
      const ms = positionMs + (x - canvas.clientWidth * PLAYHEAD) / PX_PER_MS;
      if (ms < 0 || ms > song.durationMs) return;
      onSeek(song.bars[barAt(song.bars, ms)].startMs);
    });
  }

  draw(): void {
    const { ctx, width, height } = prepare(this.canvas);
    const { song, positionMs, outcome, slipped, loop, nextEvent } = this.getState();
    const top = 30;
    const gap = (height - top - 18) / (STRING_COUNT - 1);
    const y = (string: number) => top + (string - 1) * gap;
    const x = (ms: number) => width * PLAYHEAD + (ms - positionMs) * PX_PER_MS;

    if (!song) {
      ctx.fillStyle = COLORS.muted;
      ctx.font = '13px system-ui, sans-serif';
      ctx.textAlign = 'center';
      ctx.fillText('Import a tab or pick a song to see it here.', width / 2, height / 2);
      return;
    }

    const fromMs = positionMs - (width * PLAYHEAD) / PX_PER_MS - 2000;
    const toMs = positionMs + (width * (1 - PLAYHEAD)) / PX_PER_MS;

    if (loop) {
      ctx.fillStyle = COLORS.loop;
      ctx.fillRect(x(loop.startMs), 0, (loop.endMs - loop.startMs) * PX_PER_MS, height);
    }

    // String lines
    ctx.fillStyle = COLORS.line;
    for (let s = 1; s <= STRING_COUNT; s++) ctx.fillRect(0, y(s), width, 1);

    // Bar lines and numbers
    ctx.font = '11px system-ui, sans-serif';
    ctx.textAlign = 'left';
    for (const bar of song.bars) {
      if (bar.endMs < fromMs || bar.startMs > toMs) continue;
      ctx.fillStyle = COLORS.line;
      ctx.fillRect(x(bar.startMs), top - 6, 1, y(STRING_COUNT) - top + 12);
      ctx.fillStyle = COLORS.muted;
      ctx.fillText(String(bar.number), x(bar.startMs) + 5, 14);
    }

    // Notes
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    song.events.forEach((e, i) => {
      if (e.startMs + e.durationMs < fromMs || e.startMs > toMs) return;
      const result = outcome.get(i);
      let color = COLORS.text;
      if (result === Result.Hit) color = slipped.has(i) ? COLORS.slip : COLORS.hit;
      else if (result === Result.Miss) color = COLORS.wrong;
      else if (result === Result.Wrong) color = COLORS.slip;
      else if (i === nextEvent || (nextEvent >= 0 && song.events[nextEvent].startMs === e.startMs)) color = COLORS.next;
      const nx = x(e.startMs);
      const ny = y(e.string);
      // Sustain tail
      const tail = Math.max(0, e.durationMs * PX_PER_MS - 14);
      if (tail > 0) {
        ctx.globalAlpha = 0.28;
        ctx.fillStyle = color;
        ctx.fillRect(nx + 9, ny - 1.5, tail, 3);
        ctx.globalAlpha = 1;
      }
      const label = String(e.fret);
      const w = label.length > 1 ? 22 : 18;
      ctx.fillStyle = '#15181d';
      ctx.beginPath();
      ctx.roundRect(nx - w / 2, ny - 9, w, 18, 5);
      ctx.fill();
      ctx.strokeStyle = color;
      ctx.lineWidth = result === undefined ? 1 : 1.6;
      ctx.stroke();
      ctx.fillStyle = color;
      ctx.font = '600 12px ui-monospace, SFMono-Regular, Menlo, monospace';
      ctx.fillText(label, nx, ny + 0.5);
      const mark = techniqueMark(e.flags);
      if (mark) {
        ctx.fillStyle = COLORS.muted;
        ctx.font = '10px system-ui, sans-serif';
        ctx.fillText(mark, nx + w / 2 + 6, ny - 8);
      }
    });
    ctx.textBaseline = 'alphabetic';

    // Playhead
    ctx.fillStyle = COLORS.next;
    ctx.fillRect(width * PLAYHEAD - 1, 0, 2, height);
  }
}

export class OverviewView {
  private dragFrom = -1;
  private dragTo = -1;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly getState: () => TabState,
    handlers: { onSeek: (ms: number) => void; onLoop: (startMs: number, endMs: number) => void },
  ) {
    const barUnder = (ev: PointerEvent): number => {
      const { song } = this.getState();
      if (!song) return -1;
      const box = canvas.getBoundingClientRect();
      const fraction = Math.max(0, Math.min(0.9999, (ev.clientX - box.left) / box.width));
      return barAt(song.bars, fraction * song.durationMs);
    };
    canvas.addEventListener('pointerdown', (ev) => {
      this.dragFrom = this.dragTo = barUnder(ev);
      if (this.dragFrom >= 0) canvas.setPointerCapture(ev.pointerId);
    });
    canvas.addEventListener('pointermove', (ev) => {
      if (this.dragFrom >= 0) this.dragTo = barUnder(ev);
    });
    canvas.addEventListener('pointerup', (ev) => {
      const { song } = this.getState();
      const from = Math.min(this.dragFrom, this.dragTo);
      const to = Math.max(this.dragFrom, this.dragTo);
      const dragged = this.dragFrom !== this.dragTo;
      this.dragFrom = this.dragTo = -1;
      if (!song || from < 0) return;
      canvas.releasePointerCapture(ev.pointerId);
      if (dragged) handlers.onLoop(song.bars[from].startMs, song.bars[to].endMs);
      else handlers.onSeek(song.bars[from].startMs);
    });
    canvas.addEventListener('pointercancel', () => (this.dragFrom = this.dragTo = -1));
  }

  draw(): void {
    const { ctx, width, height } = prepare(this.canvas);
    const { song, positionMs, outcome, loop } = this.getState();
    if (!song) return;
    const x = (ms: number) => (ms / song.durationMs) * width;

    // Tally results per bar for the tint.
    const tally = song.bars.map(() => ({ good: 0, bad: 0 }));
    for (const [index, result] of outcome) {
      const bar = tally[barAt(song.bars, song.events[index].startMs)];
      if (result === Result.Hit) bar.good++;
      else bar.bad++;
    }

    song.bars.forEach((bar, i) => {
      const left = x(bar.startMs);
      const w = Math.max(1, x(bar.endMs) - left - 1);
      const { good, bad } = tally[i];
      ctx.fillStyle = COLORS.faint;
      if (good + bad > 0) ctx.fillStyle = bad === 0 ? 'rgba(43, 209, 104, 0.55)' : good >= bad ? 'rgba(255, 180, 0, 0.5)' : 'rgba(255, 90, 79, 0.55)';
      ctx.beginPath();
      ctx.roundRect(left, 6, w, height - 20, 2);
      ctx.fill();
      if (w > 16) {
        ctx.fillStyle = COLORS.muted;
        ctx.font = '10px system-ui, sans-serif';
        ctx.textAlign = 'center';
        ctx.fillText(String(bar.number), left + w / 2, height - 2);
      }
    });

    const band = (startMs: number, endMs: number, stroke: string) => {
      ctx.fillStyle = COLORS.loop;
      ctx.strokeStyle = stroke;
      ctx.lineWidth = 1.5;
      ctx.beginPath();
      ctx.roundRect(x(startMs) + 0.75, 2.75, x(endMs) - x(startMs) - 2.5, height - 13.5, 3);
      ctx.fill();
      ctx.stroke();
    };
    if (this.dragFrom >= 0 && this.dragFrom !== this.dragTo) {
      const from = Math.min(this.dragFrom, this.dragTo);
      const to = Math.max(this.dragFrom, this.dragTo);
      band(song.bars[from].startMs, song.bars[to].endMs, COLORS.muted);
    } else if (loop) {
      band(loop.startMs, loop.endMs, COLORS.next);
    }

    ctx.fillStyle = COLORS.text;
    ctx.fillRect(Math.min(width - 2, x(positionMs)), 2, 2, height - 12);
  }
}
