/**
 * Review markups that sit on a sheet without counting in quantities: revision clouds, arrows, boxes and ellipses.
 * Geometry is shared by the canvas (SVG) and the marked-up PDF export so both draw the same outline.
 */
import type { Pt } from './geometry.ts';

export const MARKUP_KINDS = ['cloud', 'arrow', 'box', 'ellipse'] as const;
export type MarkupKind = (typeof MARKUP_KINDS)[number];
export const isMarkupKind = (k: string): k is MarkupKind => (MARKUP_KINDS as readonly string[]).includes(k);

/** Colours offered for markups (and the other annotations) in the style bar. */
export const MARKUP_COLORS = ['#dc2626', '#ea580c', '#ca8a04', '#16a34a', '#0891b2', '#2563eb', '#7c3aed', '#111827'];

const perimeter = (pts: Pt[]) => pts.reduce((s, p, i) => { const q = pts[(i + 1) % pts.length]; return s + Math.hypot(q.x - p.x, q.y - p.y); }, 0);

/** Size of one scallop of a cloud, in page units: scales with the outline so small and large clouds both read as clouds. */
export const cloudBump = (pts: Pt[]) => Math.min(40, Math.max(5, perimeter(pts) / 32));

/**
 * Scalloped outline around a closed polygon, as a dense point list (semicircles bulging outwards on every edge).
 * Works for either winding direction.
 */
export function cloudOutline(pts: Pt[], bump = cloudBump(pts), steps = 8): Pt[] {
  if (pts.length < 3) return pts;
  let s = 0;
  for (let i = 0; i < pts.length; i++) { const p = pts[i]; const q = pts[(i + 1) % pts.length]; s += p.x * q.y - q.x * p.y; }
  const out: Pt[] = [];
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]; const b = pts[(i + 1) % pts.length];
    const L = Math.hypot(b.x - a.x, b.y - a.y);
    if (L < 1e-9) continue;
    const ux = (b.x - a.x) / L; const uy = (b.y - a.y) / L;
    // Outward normal: with y pointing down, a positive shoelace sum runs clockwise on screen, so outside is on the left.
    const nx = s > 0 ? uy : -uy; const ny = s > 0 ? -ux : ux;
    const n = Math.max(1, Math.round(L / bump)); const seg = L / n; const r = seg / 2;
    for (let k = 0; k < n; k++) {
      const mx = a.x + ux * (k * seg + r); const my = a.y + uy * (k * seg + r);
      for (let j = 0; j < steps; j++) {
        const t = (Math.PI * j) / steps;
        out.push({ x: mx - ux * r * Math.cos(t) + nx * r * Math.sin(t), y: my - uy * r * Math.cos(t) + ny * r * Math.sin(t) });
      }
    }
  }
  return out;
}

/** Ellipse inscribed in the box between two corners, as a closed point list. */
export function ellipseOutline(a: Pt, b: Pt, n = 72): Pt[] {
  const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2; const rx = Math.abs(b.x - a.x) / 2; const ry = Math.abs(b.y - a.y) / 2;
  return Array.from({ length: n }, (_, i) => { const t = (2 * Math.PI * i) / n; return { x: cx + rx * Math.cos(t), y: cy + ry * Math.sin(t) }; });
}

/** Distance from a point to the outline of the ellipse in the box a–b (approximate, exact on the axes); `inside` when within it. */
export function ellipseHit(p: Pt, a: Pt, b: Pt): { d: number; inside: boolean } {
  const cx = (a.x + b.x) / 2; const cy = (a.y + b.y) / 2; const rx = Math.max(Math.abs(b.x - a.x) / 2, 1e-6); const ry = Math.max(Math.abs(b.y - a.y) / 2, 1e-6);
  const r = Math.hypot((p.x - cx) / rx, (p.y - cy) / ry);
  return { d: Math.abs(r - 1) * Math.min(rx, ry), inside: r <= 1 };
}

/** Filled triangle of an arrowhead whose tip is at `tip`, pointing away from `from`. `len` in the same units as the points. */
export function arrowHead(from: Pt, tip: Pt, len: number): Pt[] {
  const L = Math.hypot(tip.x - from.x, tip.y - from.y);
  if (L < 1e-9) return [];
  const hl = Math.min(len, L * 0.6); const hw = hl * 0.42;
  const ux = (from.x - tip.x) / L; const uy = (from.y - tip.y) / L;
  return [tip, { x: tip.x + ux * hl - uy * hw, y: tip.y + uy * hl + ux * hw }, { x: tip.x + ux * hl + uy * hw, y: tip.y + uy * hl - ux * hw }];
}

/** Where a markup's text label goes: just above the top-left of its outline (the start of an arrow). */
export function markupLabelAt(kind: MarkupKind, pts: Pt[]): Pt {
  if (kind === 'arrow') return pts[0];
  const x = Math.min(...pts.map((p) => p.x)); const y = Math.min(...pts.map((p) => p.y));
  // A cloud's scallops stick out by half a bump; keep the label clear of them.
  return { x, y: kind === 'cloud' ? y - cloudBump(pts) / 2 : y };
}
