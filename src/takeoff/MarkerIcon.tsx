import type { MarkerShape } from '../api';

/** SVG path `d` for a marker shape centred at (cx, cy) with radius r. */
export function markerPath(shape: MarkerShape, cx: number, cy: number, r: number): string {
  const f = (n: number) => Math.round(n * 100) / 100;
  switch (shape) {
    case 'square':
      return `M${f(cx - r)} ${f(cy - r)}H${f(cx + r)}V${f(cy + r)}H${f(cx - r)}Z`;
    case 'triangle':
      return `M${f(cx)} ${f(cy - r)}L${f(cx + r * 0.9)} ${f(cy + r * 0.7)}H${f(cx - r * 0.9)}Z`;
    case 'diamond':
      return `M${f(cx)} ${f(cy - r)}L${f(cx + r)} ${f(cy)}L${f(cx)} ${f(cy + r)}L${f(cx - r)} ${f(cy)}Z`;
    case 'cross': {
      const t = r * 0.38;
      const pts: [number, number][] = [
        [-t, -r], [t, -r], [t, -t], [r, -t], [r, t], [t, t], [t, r], [-t, r], [-t, t], [-r, t], [-r, -t], [-t, -t],
      ];
      return 'M' + pts.map(([x, y]) => `${f(cx + x)} ${f(cy + y)}`).join('L') + 'Z';
    }
    case 'star': {
      const pts: string[] = [];
      for (let i = 0; i < 10; i++) {
        const a = -Math.PI / 2 + (i * Math.PI) / 5;
        const rad = i % 2 === 0 ? r : r * 0.45;
        pts.push(`${f(cx + Math.cos(a) * rad)} ${f(cy + Math.sin(a) * rad)}`);
      }
      return 'M' + pts.join('L') + 'Z';
    }
    default:
      return `M${f(cx - r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx + r)} ${f(cy)}A${f(r)} ${f(r)} 0 1 0 ${f(cx - r)} ${f(cy)}Z`;
  }
}

export function MarkerIcon({ shape, color, size = 12 }: { shape: MarkerShape; color: string; size?: number }) {
  const h = size / 2;
  return (
    <svg width={size} height={size} viewBox={`0 0 ${size} ${size}`} style={{ flex: 'none', display: 'block' }} aria-hidden="true">
      <path d={markerPath(shape, h, h, h - 0.75)} fill={color} stroke="rgba(0,0,0,0.45)" strokeWidth={0.75} strokeLinejoin="round" />
    </svg>
  );
}
