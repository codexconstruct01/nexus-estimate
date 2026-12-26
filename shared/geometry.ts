/**
 * Plan geometry shared by the API (authoritative quantities) and the canvas (live preview).
 * Points are in PDF-point page units (1/72 inch of paper). A scale converts page units to feet,
 * optionally with a different vertical factor for sheets plotted with unequal X / Y scales.
 */
export interface Pt { x: number; y: number }
export interface Scale { sx: number; sy: number }
export type Kind = 'area' | 'linear' | 'count';
/** Axis-aligned rectangle [x0, y0, x1, y1] in page units. */
export type Rect = [number, number, number, number];

export const dist = (a: Pt, b: Pt) => Math.hypot(a.x - b.x, a.y - b.y);
export const scaledDist = (a: Pt, b: Pt, s: Scale) => Math.hypot((a.x - b.x) * s.sx, (a.y - b.y) * s.sy);
export const polyLen = (pts: Pt[]) => pts.slice(1).reduce((t, p, i) => t + dist(pts[i], p), 0);
export const scaledLen = (pts: Pt[], s: Scale) => pts.slice(1).reduce((t, p, i) => t + scaledDist(pts[i], p, s), 0);
export const polyArea = (pts: Pt[]) =>
  Math.abs(pts.reduce((t, p, i) => { const q = pts[(i + 1) % pts.length]; return t + p.x * q.y - q.x * p.y; }, 0)) / 2;
export const centroid = (pts: Pt[]) => ({
  x: pts.reduce((t, p) => t + p.x, 0) / pts.length,
  y: pts.reduce((t, p) => t + p.y, 0) / pts.length,
});
export const translate = (pts: Pt[], dx: number, dy: number) => pts.map((p) => ({ x: p.x + dx, y: p.y + dy }));

export function inPoly(p: Pt, poly: Pt[]) {
  let inside = false;
  for (let i = 0, j = poly.length - 1; i < poly.length; j = i++) {
    const a = poly[i]; const b = poly[j];
    if ((a.y > p.y) !== (b.y > p.y) && p.x < ((b.x - a.x) * (p.y - a.y)) / (b.y - a.y) + a.x) inside = !inside;
  }
  return inside;
}
export const inRect = (p: Pt, r: Rect) => p.x >= Math.min(r[0], r[2]) && p.x <= Math.max(r[0], r[2]) && p.y >= Math.min(r[1], r[3]) && p.y <= Math.max(r[1], r[3]);
export const normRect = (a: Pt, b: Pt): Rect => [Math.min(a.x, b.x), Math.min(a.y, b.y), Math.max(a.x, b.x), Math.max(a.y, b.y)];

/** Closest point on segment ab to p, with the parameter t in [0, 1]. */
export function projectOnSegment(p: Pt, a: Pt, b: Pt) {
  const dx = b.x - a.x; const dy = b.y - a.y; const l2 = dx * dx + dy * dy;
  const t = l2 ? Math.max(0, Math.min(1, ((p.x - a.x) * dx + (p.y - a.y) * dy) / l2)) : 0;
  const q = { x: a.x + t * dx, y: a.y + t * dy };
  return { q, t, d: dist(p, q) };
}
export const segDist = (p: Pt, a: Pt, b: Pt) => projectOnSegment(p, a, b).d;

/** Nearest point on a polyline (closed when `closed`), with the index of the segment it lies on. */
export function nearestOnPath(p: Pt, pts: Pt[], closed = false) {
  const path = closed ? [...pts, pts[0]] : pts;
  let best = { q: path[0], seg: 0, d: Infinity };
  for (let i = 1; i < path.length; i++) {
    const r = projectOnSegment(p, path[i - 1], path[i]);
    if (r.d < best.d) best = { q: r.q, seg: i - 1, d: r.d };
  }
  return best;
}

/** Splits an open polyline at the nearest point to p. Returns null when p is at an end. */
export function splitPolyline(pts: Pt[], p: Pt): [Pt[], Pt[]] | null {
  const { q, seg } = nearestOnPath(p, pts);
  const a = [...pts.slice(0, seg + 1), q];
  const b = [q, ...pts.slice(seg + 1)];
  if (polyLen(a) < 1e-6 || polyLen(b) < 1e-6) return null;
  return [a, b];
}

/** Point halfway along a polyline, for its label. */
export function midAlong(pts: Pt[]) {
  const half = polyLen(pts) / 2; let acc = 0;
  for (let i = 1; i < pts.length; i++) {
    const d = dist(pts[i - 1], pts[i]);
    if (acc + d >= half && d > 0) {
      const t = (half - acc) / d;
      return { x: pts[i - 1].x + (pts[i].x - pts[i - 1].x) * t, y: pts[i - 1].y + (pts[i].y - pts[i - 1].y) * t };
    }
    acc += d;
  }
  return pts[0];
}

export function rectPts(a: Pt, b: Pt, closedLine = false): Pt[] {
  const r = [a, { x: b.x, y: a.y }, b, { x: a.x, y: b.y }];
  return closedLine ? [...r, a] : r;
}

/**
 * Circular arc from a through m to b, as `segments` straight pieces (excluding the start point a).
 * Falls back to the straight segment when the three points are collinear.
 */
export function arcThrough(a: Pt, m: Pt, b: Pt, segments = 24): Pt[] {
  const d = 2 * (a.x * (m.y - b.y) + m.x * (b.y - a.y) + b.x * (a.y - m.y));
  if (Math.abs(d) < 1e-9) return [b];
  const a2 = a.x * a.x + a.y * a.y; const m2 = m.x * m.x + m.y * m.y; const b2 = b.x * b.x + b.y * b.y;
  const c = { x: (a2 * (m.y - b.y) + m2 * (b.y - a.y) + b2 * (a.y - m.y)) / d, y: (a2 * (b.x - m.x) + m2 * (a.x - b.x) + b2 * (m.x - a.x)) / d };
  const r = dist(a, c);
  const angA = Math.atan2(a.y - c.y, a.x - c.x);
  const angM = Math.atan2(m.y - c.y, m.x - c.x);
  const angB = Math.atan2(b.y - c.y, b.x - c.x);
  const norm = (t: number) => ((t % (2 * Math.PI)) + 2 * Math.PI) % (2 * Math.PI);
  // Sweep counter-clockwise from A to B; if M is not on that sweep, go the other way.
  let sweep = norm(angB - angA);
  if (norm(angM - angA) > sweep) sweep -= 2 * Math.PI;
  const out: Pt[] = [];
  for (let i = 1; i <= segments; i++) {
    const t = angA + (sweep * i) / segments;
    out.push({ x: c.x + r * Math.cos(t), y: c.y + r * Math.sin(t) });
  }
  out[out.length - 1] = b;
  return out;
}

/** Locks p to 0/45/90° (and the diagonals) around `from`. */
export function orthoLock(p: Pt, from: Pt): Pt {
  const a = Math.atan2(p.y - from.y, p.x - from.x);
  const q = Math.round(a / (Math.PI / 4)) * (Math.PI / 4);
  const len = dist(p, from) * Math.cos(a - q);
  return { x: from.x + len * Math.cos(q), y: from.y + len * Math.sin(q) };
}

/** Quantity of one mark in its measured unit (SF / LF / EA), before the repeat multiplier. */
export function markValue(kind: Kind, pts: Pt[], holes: Pt[][], s: Scale | null): number {
  if (kind === 'count') return 1;
  if (!s || pts.length < 2) return 0;
  if (kind === 'linear') return scaledLen(pts, s);
  const net = polyArea(pts) - holes.reduce((t, h) => t + polyArea(h), 0);
  return Math.max(0, net) * s.sx * s.sy;
}

/** Picks the viewport scale whose rectangle holds the first point, else the page scale. */
export function scaleAt(p: Pt | undefined, page: Scale | null, viewports: { rect: Rect; scale: Scale }[]): Scale | null {
  if (p) for (const v of viewports) if (inRect(p, v.rect)) return v.scale;
  return page;
}

export const pitchFactor = (rise: number) => Math.sqrt(1 + (rise / 12) ** 2);

/** Formats decimal feet as 12'-6". */
export function fmtFeet(ft: number) {
  const sign = ft < 0 ? '-' : '';
  const a = Math.abs(ft);
  let f = Math.floor(a); let i = Math.round((a - f) * 12);
  if (i === 12) { f += 1; i = 0; }
  return `${sign}${f}'-${i}"`;
}

/** Inches as written on drawings: 4, 4.5, 1/8, 4 1/8, 4-1/8. Empty = 0. */
function parseInches(s: string): number | null {
  const t = s.trim();
  if (!t) return 0;
  let m = t.match(/^(\d+(?:\.\d+)?)$/);
  if (m) return Number(m[1]);
  m = t.match(/^(\d+)\s*\/\s*(\d+)$/);
  if (m) return Number(m[2]) ? Number(m[1]) / Number(m[2]) : null;
  m = t.match(/^(\d+)(?:\s+|\s*-\s*)(\d+)\s*\/\s*(\d+)$/);
  if (m) return Number(m[3]) ? Number(m[1]) + Number(m[2]) / Number(m[3]) : null;
  return null;
}

/**
 * Parses 12.5, 12', 12'6", 12' 6, 12-6, 6", and drawing-style fractions such as
 * 18'-4 1/8", 14'-9 3/8", 4 1/2" or 3/4" into decimal feet.
 */
export function parseFeet(s: string): number | null {
  const t = s.trim().replace(/[’′]/g, "'").replace(/[”″]/g, '"').toLowerCase();
  if (!t) return null;
  const ft = t.match(/^(\d+(?:\.\d+)?)\s*(?:'|ft)\s*(?:-\s*)?(.*?)\s*(?:"|in)?$/);
  if (ft) { const i = parseInches(ft[2]); return i === null ? null : Number(ft[1]) + i / 12; }
  const inOnly = t.match(/^(.+?)\s*(?:"|in)$/);
  if (inOnly) { const i = parseInches(inOnly[1]); return i === null ? null : i / 12; }
  const plain = t.match(/^(\d+(?:\.\d+)?)$/);
  if (plain) return Number(plain[1]);
  const ftIn = t.match(/^(\d+(?:\.\d+)?)(?:\s*-\s*|\s+)(.+)$/); // 12-6, 12 6, 12-6 1/2 = feet then inches
  if (ftIn) { const i = parseInches(ftIn[2]); return i === null ? null : Number(ftIn[1]) + i / 12; }
  return null;
}
