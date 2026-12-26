/**
 * Spaces: named regions drawn on a sheet (a level, a unit, a room). A mark belongs to the innermost space that
 * contains its anchor point; spaces nest by geometry, so a room drawn inside a level reads "Level 1 › Room 104".
 * Shared by the API (Excel export, measurement list) and the canvas (live labels).
 */
import { centroid, inPoly, midAlong, polyArea, type Kind, type Pt } from './geometry.ts';

export interface SpaceShape { id: number; drawing_id: number; page: number; name: string; points: Pt[] }

export const SPACE_SEP = ' › ';

/** Area-weighted centroid of a polygon; falls back to the vertex average for degenerate shapes. */
export function polyCentroid(pts: Pt[]): Pt {
  let a = 0; let cx = 0; let cy = 0;
  for (let i = 0; i < pts.length; i++) {
    const p = pts[i]; const q = pts[(i + 1) % pts.length];
    const f = p.x * q.y - q.x * p.y;
    a += f; cx += (p.x + q.x) * f; cy += (p.y + q.y) * f;
  }
  if (Math.abs(a) < 1e-9) return centroid(pts);
  return { x: cx / (3 * a), y: cy / (3 * a) };
}

/** The point that decides which space a mark is in: the marker of a count, halfway along a line, the middle of an area. */
export function markAnchor(kind: Kind, pts: Pt[]): Pt | null {
  if (!pts.length) return null;
  if (kind === 'count' || pts.length === 1) return pts[0];
  if (kind === 'linear') return midAlong(pts);
  const c = polyCentroid(pts);
  // An L- or U-shaped area can have its centroid outside itself; use a point that is inside.
  if (inPoly(c, pts)) return c;
  for (let i = 0; i < pts.length; i++) {
    const a = pts[i]; const b = pts[(i + 1) % pts.length]; const d = pts[(i + 2) % pts.length];
    const t = { x: (a.x + b.x + d.x) / 3, y: (a.y + b.y + d.y) / 3 };
    if (inPoly(t, pts)) return t;
  }
  return c;
}

/** Spaces on the same sheet that contain the point, outermost first. */
export function spacesAt(p: Pt, spaces: SpaceShape[]): SpaceShape[] {
  return spaces.filter((s) => s.points.length > 2 && inPoly(p, s.points))
    .map((s) => ({ s, a: polyArea(s.points) }))
    .sort((x, y) => y.a - x.a)
    .map((x) => x.s);
}

export const spacePathOf = (chain: SpaceShape[]) => chain.map((s) => s.name || 'Unnamed space').join(SPACE_SEP);

/** Builds a lookup that gives the automatic space path of a mark ('' when it is in no space). */
export function spaceResolver(spaces: SpaceShape[]) {
  const bySheet = new Map<string, SpaceShape[]>();
  for (const s of spaces) {
    const k = `${s.drawing_id}:${s.page}`;
    const list = bySheet.get(k); if (list) list.push(s); else bySheet.set(k, [s]);
  }
  return (m: { drawing_id: number; page: number; points: Pt[] }, kind: Kind): string => {
    const list = bySheet.get(`${m.drawing_id}:${m.page}`);
    if (!list) return '';
    const p = markAnchor(kind, m.points);
    return p ? spacePathOf(spacesAt(p, list)) : '';
  };
}

/** The space shown for a mark: what the estimator typed wins, otherwise the space it was drawn in. */
export const effectiveSpace = (m: { space?: string; space_auto?: string }) => (m.space || '').trim() || m.space_auto || '';
