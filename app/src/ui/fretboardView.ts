// Draws the simulated guitar's neck with its LEDs, and turns clicks into
// picked notes. Fret spacing follows the real rule (each fret is 1/2^(1/12)
// of the remaining scale length), so it looks like the neck will.

import { STRING_COUNT } from '../protocol/constants';
import { prepare } from './canvas';

const INLAYS = [3, 5, 7, 9, 15, 17, 19, 21];
const STRING_WIDTHS = [1, 1.2, 1.5, 2, 2.5, 3];

export class FretboardView {
  private nutX = 44;
  private width = 0;
  private height = 0;

  constructor(
    private readonly canvas: HTMLCanvasElement,
    private readonly numFrets: number,
    onPluck: (string: number, fret: number) => void,
  ) {
    canvas.addEventListener('pointerdown', (ev) => {
      const box = canvas.getBoundingClientRect();
      const x = ev.clientX - box.left;
      const y = ev.clientY - box.top;
      let string = 1;
      for (let s = 2; s <= STRING_COUNT; s++) {
        if (Math.abs(this.stringY(s) - y) < Math.abs(this.stringY(string) - y)) string = s;
      }
      let fret = 0;
      while (fret < this.numFrets && x > this.fretX(fret)) fret++;
      onPluck(string, fret);
    });
  }

  /** X of fret wire `n`; fret 0 is the nut. */
  private fretX(n: number): number {
    const span = this.width - this.nutX - 14;
    return this.nutX + (span * (1 - 2 ** (-n / 12))) / (1 - 2 ** (-this.numFrets / 12));
  }

  private stringY(string: number): number {
    const pad = 22;
    return pad + ((this.height - pad * 2) * (string - 1)) / (STRING_COUNT - 1);
  }

  /** LEDs sit just behind each fret wire, where the fingertip goes; fret 0 is at the nut. */
  private ledX(fret: number): number {
    if (fret === 0) return this.nutX - 20;
    return this.fretX(fret - 1) + (this.fretX(fret) - this.fretX(fret - 1)) * 0.62;
  }

  /** `frame` is RGB triples indexed (string-1)*(numFrets+1)+fret, or null to draw a dark neck. */
  draw(frame: Uint8Array | null): void {
    const { ctx, width, height } = prepare(this.canvas);
    this.width = width;
    this.height = height;
    const top = this.stringY(1) - 14;
    const bottom = this.stringY(STRING_COUNT) + 14;

    // Board
    ctx.fillStyle = '#2b2019';
    ctx.beginPath();
    ctx.roundRect(this.nutX, top, this.fretX(this.numFrets) - this.nutX + 8, bottom - top, 4);
    ctx.fill();

    // Inlays
    ctx.fillStyle = '#4a3b30';
    const midY = (top + bottom) / 2;
    const dot = (fret: number, y: number) => {
      ctx.beginPath();
      ctx.arc((this.fretX(fret - 1) + this.fretX(fret)) / 2, y, 5, 0, Math.PI * 2);
      ctx.fill();
    };
    for (const fret of INLAYS) if (fret <= this.numFrets) dot(fret, midY);
    if (this.numFrets >= 12) {
      dot(12, midY - (bottom - top) / 4);
      dot(12, midY + (bottom - top) / 4);
    }

    // Frets and nut
    for (let n = 1; n <= this.numFrets; n++) {
      ctx.fillStyle = '#8a8f98';
      ctx.fillRect(this.fretX(n) - 1, top, 2, bottom - top);
    }
    ctx.fillStyle = '#d8d4c8';
    ctx.fillRect(this.nutX - 4, top, 5, bottom - top);

    // Fret numbers
    ctx.fillStyle = '#6f7785';
    ctx.font = '10px system-ui, sans-serif';
    ctx.textAlign = 'center';
    for (const n of [3, 5, 7, 9, 12, 15, 17, 19, 21]) {
      if (n <= this.numFrets) ctx.fillText(String(n), (this.fretX(n - 1) + this.fretX(n)) / 2, height - 2);
    }

    // Strings
    for (let s = 1; s <= STRING_COUNT; s++) {
      ctx.fillStyle = '#a9adb5';
      ctx.fillRect(8, this.stringY(s) - STRING_WIDTHS[s - 1] / 2, width - 16, STRING_WIDTHS[s - 1]);
    }

    // LEDs
    for (let s = 1; s <= STRING_COUNT; s++) {
      for (let f = 0; f <= this.numFrets; f++) {
        const i = ((s - 1) * (this.numFrets + 1) + f) * 3;
        const r = frame ? frame[i] : 0;
        const g = frame ? frame[i + 1] : 0;
        const b = frame ? frame[i + 2] : 0;
        const x = this.ledX(f);
        const y = this.stringY(s);
        const level = Math.max(r, g, b) / 255;
        if (level === 0) {
          ctx.fillStyle = 'rgba(0, 0, 0, 0.45)';
          ctx.beginPath();
          ctx.arc(x, y, 2.2, 0, Math.PI * 2);
          ctx.fill();
          continue;
        }
        // An LED's colour stays the same as it dims; only its glow shrinks.
        const k = 255 / Math.max(r, g, b);
        const color = `${Math.round(r * k)}, ${Math.round(g * k)}, ${Math.round(b * k)}`;
        const alpha = 0.35 + 0.65 * level;
        const glow = ctx.createRadialGradient(x, y, 0, x, y, 16);
        glow.addColorStop(0, `rgba(${color}, ${0.75 * alpha})`);
        glow.addColorStop(1, `rgba(${color}, 0)`);
        ctx.fillStyle = glow;
        ctx.beginPath();
        ctx.arc(x, y, 16, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(${color}, ${alpha})`;
        ctx.beginPath();
        ctx.arc(x, y, 5.5, 0, Math.PI * 2);
        ctx.fill();
        ctx.fillStyle = `rgba(255, 255, 255, ${0.55 * level})`;
        ctx.beginPath();
        ctx.arc(x, y, 2.2, 0, Math.PI * 2);
        ctx.fill();
      }
    }
  }
}
