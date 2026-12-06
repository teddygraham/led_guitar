/** Sizes a canvas to its CSS box at the screen's pixel ratio and returns a context in CSS pixels. */
export function prepare(canvas: HTMLCanvasElement): { ctx: CanvasRenderingContext2D; width: number; height: number } {
  const ratio = window.devicePixelRatio || 1;
  const width = canvas.clientWidth;
  const height = canvas.clientHeight;
  if (canvas.width !== Math.round(width * ratio) || canvas.height !== Math.round(height * ratio)) {
    canvas.width = Math.round(width * ratio);
    canvas.height = Math.round(height * ratio);
  }
  const ctx = canvas.getContext('2d')!;
  ctx.setTransform(ratio, 0, 0, ratio, 0, 0);
  ctx.clearRect(0, 0, width, height);
  return { ctx, width, height };
}

export const COLORS = {
  text: '#e7e9ee',
  muted: '#8d95a3',
  line: '#3a404c',
  faint: '#262a33',
  next: '#4b83ff',
  hit: '#2bd168',
  wrong: '#ff5a4f',
  slip: '#ff9d3c',
  loop: 'rgba(75, 131, 255, 0.16)',
};
