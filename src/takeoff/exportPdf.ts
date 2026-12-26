/**
 * Marked-up PDF export, entirely in the browser (pdf-lib).
 * Copies the chosen pages of the original drawing into a new document and draws the takeoff marks,
 * annotations, quantity labels and a per-page legend on top as real vector content.
 */
import { LineCapStyle, PDFDocument, PDFHexString, PDFName, PDFNumber, StandardFonts, degrees, rgb } from 'pdf-lib';
import type { PDFFont, PDFImage, PDFPage, RGB } from 'pdf-lib';
import { api, num } from '../api';
import type { Annotation, Condition, Drawing, Measurement, PageData, Pt } from '../api';
import { centroid, fmtFeet, midAlong, normRect, scaleAt, scaledDist } from '../../shared/geometry';
import type { Rect, Scale } from '../../shared/geometry';
import { markerPath } from './MarkerIcon';
import { arrowHead, cloudOutline, ellipseOutline, markupLabelAt, type MarkupKind } from '../../shared/markup';

export interface ExportPdfOptions {
  pid: number;
  drawing: Drawing;
  /** 1-based page numbers of the drawing to export (images: always page 1). */
  pages: number[];
  conditions: Condition[];
  includeMeasurements: boolean;
  includeAnnotations: boolean;
  /** Write each mark's quantity next to it. */
  labelQuantities: boolean;
  /** Draw a legend box (label colour, name, page total) on each page that has marks. */
  legend: boolean;
  /** Marks of these labels are left out (pass an empty set to export everything). */
  hiddenLabels?: Set<number>;
  /** Written to the PDF's Author field (the estimator's name). */
  author?: string;
  /** Sheet names by 1-based page number, used for the PDF bookmarks (falls back to "Page N"). */
  pageTitles?: Record<number, string>;
  onProgress?(done: number, total: number): void;
  signal?: AbortSignal;
}
export interface ExportPdfResult { blob: Blob; filename: string; pageCount: number }

/**
 * How one output page maps our page units to PDF user space.
 * [x0, y0, x1, y1] is the visible box (CropBox clipped to the MediaBox) in user space, `rot` the page's
 * /Rotate (clockwise, degrees) and `unit` the page's UserUnit (1 unless the file says otherwise).
 */
export interface PageXf { x0: number; y0: number; x1: number; y1: number; rot: 0 | 90 | 180 | 270; unit: number }

export function pageXf(page: PDFPage): PageXf {
  const box = (b: { x: number; y: number; width: number; height: number }) =>
    [Math.min(b.x, b.x + b.width), Math.min(b.y, b.y + b.height), Math.max(b.x, b.x + b.width), Math.max(b.y, b.y + b.height)] as const;
  const m = box(page.getMediaBox());
  const c = box(page.getCropBox());
  // The viewer shows the CropBox clipped to the MediaBox, or the MediaBox when the two do not overlap.
  let [x0, y0, x1, y1] = [Math.max(m[0], c[0]), Math.max(m[1], c[1]), Math.min(m[2], c[2]), Math.min(m[3], c[3])];
  if (!(x1 > x0 && y1 > y0)) [x0, y0, x1, y1] = m;
  const angle = (((Math.round(page.getRotation().angle / 90) * 90) % 360) + 360) % 360;
  const uu = page.node.lookupMaybe(PDFName.of('UserUnit'), PDFNumber)?.asNumber() ?? 1;
  return { x0, y0, x1, y1, rot: angle as PageXf['rot'], unit: uu > 0 ? uu : 1 };
}

/**
 * Converts a point in our page units to PDF user space.
 *
 * Page units are the on-screen page at scale 1: origin at the top-left corner of the page as displayed
 * (after CropBox and /Rotate), x to the right, y down. PDF user space is unrotated with y up, and the
 * visible box runs from (x0, y0) bottom-left to (x1, y1) top-right. Writing (vx, vy) for the page-unit
 * point (divided by UserUnit) and (X, Y) for user space:
 *
 *   /Rotate 0   - displayed as stored. Screen-left is X = x0, screen-top is Y = y1.
 *                 vx = X - x0, vy = y1 - Y        =>  X = x0 + vx,  Y = y1 - vy
 *   /Rotate 90  - stored page turned 90 degrees clockwise for display. The stored bottom-left corner
 *                 lands at the top-left of the screen; going right on screen walks up the stored page
 *                 (+Y) and going down on screen walks right on it (+X).
 *                 vx = Y - y0, vy = X - x0        =>  X = x0 + vy,  Y = y0 + vx
 *   /Rotate 180 - upside down. The stored bottom-right corner lands at the top-left of the screen;
 *                 screen-right is -X and screen-down is +Y.
 *                 vx = x1 - X, vy = Y - y0        =>  X = x1 - vx,  Y = y0 + vy
 *   /Rotate 270 - turned 90 degrees counter-clockwise for display. The stored top-right corner lands at
 *                 the top-left of the screen; screen-right is -Y and screen-down is -X.
 *                 vx = y1 - Y, vy = x1 - X        =>  X = x1 - vy,  Y = y1 - vx
 *
 * Image drawings get a page of exactly the image's pixel size with no rotation, so they use the
 * /Rotate 0 row with (x0, y0) = (0, 0): X = vx, Y = height - vy.
 */
export function toPdfSpace(pt: Pt, page: PDFPage | PageXf): Pt {
  const t = 'rot' in page ? page : pageXf(page);
  const vx = pt.x / t.unit; const vy = pt.y / t.unit;
  switch (t.rot) {
    case 90: return { x: t.x0 + vy, y: t.y0 + vx };
    case 180: return { x: t.x1 - vx, y: t.y0 + vy };
    case 270: return { x: t.x1 - vy, y: t.y1 - vx };
    default: return { x: t.x0 + vx, y: t.y1 - vy };
  }
}
/** Size of the page as displayed, in page units. */
function viewSize(t: PageXf) {
  const w = (t.x1 - t.x0) * t.unit; const h = (t.y1 - t.y0) * t.unit;
  return t.rot === 90 || t.rot === 270 ? { w: h, h: w } : { w, h };
}

// ---------- colour + text helpers ----------
function hexColor(hex: string | undefined, fallback: RGB = rgb(0.2, 0.2, 0.2)): RGB {
  const m = /^#?([0-9a-f]{3}|[0-9a-f]{6})$/i.exec((hex ?? '').trim());
  if (!m) return fallback;
  const h = m[1].length === 3 ? m[1].split('').map((ch) => ch + ch).join('') : m[1];
  return rgb(parseInt(h.slice(0, 2), 16) / 255, parseInt(h.slice(2, 4), 16) / 255, parseInt(h.slice(4, 6), 16) / 255);
}
const WHITE = rgb(1, 1, 1);
const INK = rgb(0.08, 0.1, 0.13);
const YELLOW = rgb(0.98, 0.8, 0.08);

const SUBSTITUTES: Record<string, string> = {
  '′': "'", '″': '"', '≤': '<=', '≥': '>=', '→': '->', '←': '<-', '✓': 'x', '−': '-', ' ': ' ',
  '⁄': '/', '⌀': 'dia ', '≈': '~', '≠': '!=', '∞': 'inf',
};
/** Returns a function that rewrites text so the standard (WinAnsi) font can encode every character. */
function winAnsiCleaner(font: PDFFont) {
  const ok = new Set(font.getCharacterSet());
  return (text: string) => {
    let out = '';
    for (const ch of text.replace(/[\r\n\t\f\v]+/g, ' ')) {
      const cp = ch.codePointAt(0)!;
      if (cp < 32 || cp === 127) continue;
      if (ok.has(cp)) { out += ch; continue; }
      const sub = SUBSTITUTES[ch];
      if (sub !== undefined) { out += sub; continue; }
      // Try the unaccented / compatibility form before giving up on the character.
      const plain = [...ch.normalize('NFKD')].filter((x) => ok.has(x.codePointAt(0)!)).join('');
      out += plain || '?';
    }
    return out;
  };
}

interface Style { fill?: RGB; fillOpacity?: number; stroke?: RGB; strokeOpacity?: number; width?: number; dash?: number[]; round?: boolean }

/** Drawing helpers for one page. Every coordinate they take is in our page units. */
function painter(page: PDFPage, xf: PageXf, font: PDFFont) {
  const k = 1 / xf.unit; // page units -> user-space units for sizes
  const rot = degrees(xf.rot);
  const clean = winAnsiCleaner(font);
  const f = (n: number) => String(Math.round(n * 100) / 100);
  // drawSvgPath flips y (SVG is y-down), so a user-space point (X, Y) is written as "X -Y" with the path origin at (0, 0).
  const P = (p: Pt) => { const q = toPdfSpace(p, xf); return `${f(q.x)} ${f(-q.y)}`; };
  const svgOpts = (s: Style, scale: number) => ({
    color: s.fill,
    opacity: s.fill ? s.fillOpacity ?? 1 : undefined,
    borderColor: s.stroke,
    borderWidth: s.stroke ? (s.width ?? 1) * scale : 0,
    borderOpacity: s.stroke ? s.strokeOpacity ?? 1 : undefined,
    borderDashArray: s.dash?.map((d) => d * scale),
    borderLineCap: s.round ? LineCapStyle.Round : undefined,
  });

  /** Closed rings (first ring outer, the rest holes) or open polylines through page-unit points. */
  function path(rings: Pt[][], closed: boolean, s: Style) {
    const d = rings.filter((r) => r.length > 1).map((r) => `M ${r.map(P).join(' L ')}${closed ? ' Z' : ''}`).join(' ');
    if (d) page.drawSvgPath(d, { x: 0, y: 0, ...svgOpts(s, k) });
  }
  /**
   * An SVG path written in page units relative to `at` (used for marker shapes). Rotating the path by the
   * page's /Rotate angle about the anchor is exactly the page-unit -> user-space mapping for offsets.
   */
  function shape(d: string, at: Pt, s: Style) {
    const q = toPdfSpace(at, xf);
    page.drawSvgPath(d, { x: q.x, y: q.y, rotate: rot, scale: k, ...svgOpts(s, 1) });
  }
  const rect = (r: Rect, s: Style) => path([[{ x: r[0], y: r[1] }, { x: r[2], y: r[1] }, { x: r[2], y: r[3] }, { x: r[0], y: r[3] }]], true, s);
  const textWidth = (text: string, size: number) => font.widthOfTextAtSize(clean(text), size);
  /** One line of text with its baseline starting at `at`, reading left to right on the displayed page. */
  function text(str: string, at: Pt, size: number, color: RGB) {
    const s = clean(str);
    if (!s.trim()) return;
    const q = toPdfSpace(at, xf);
    page.drawText(s, { x: q.x, y: q.y, size: size * k, font, color, rotate: rot });
  }
  /** Text lines with a top-left anchor, optionally on a backing box. Returns the box. */
  function block(lines: string[], topLeft: Pt, size: number, color: RGB, backing?: { fill: RGB; opacity: number; stroke?: RGB }): Rect {
    const pad = backing ? size * 0.35 : 0;
    const lh = size * 1.25;
    const w = Math.max(0, ...lines.map((l) => textWidth(l, size)));
    const box: Rect = [topLeft.x, topLeft.y, topLeft.x + w + pad * 2, topLeft.y + lines.length * lh + pad * 2];
    if (backing) rect(box, { fill: backing.fill, fillOpacity: backing.opacity, stroke: backing.stroke, width: 0.75 });
    lines.forEach((l, i) => text(l, { x: topLeft.x + pad, y: topLeft.y + pad + i * lh + size * 0.92 }, size, color));
    return box;
  }
  /** A short text chip centred on a point (quantity labels). */
  function chip(str: string, center: Pt, size: number, color: RGB) {
    const w = textWidth(str, size);
    block([str], { x: center.x - w / 2 - size * 0.35, y: center.y - size * 0.975 }, size, color, { fill: WHITE, opacity: 0.82 });
  }
  return { path, shape, rect, text, textWidth, block, chip };
}
type Painter = ReturnType<typeof painter>;

// ---------- marks ----------
/** Base radius of a count marker in page units, multiplied by the label's marker size. */
const MARKER_RADIUS = 7;
const signedArea = (pts: Pt[]) => pts.reduce((t, p, i) => { const q = pts[(i + 1) % pts.length]; return t + p.x * q.y - q.x * p.y; }, 0) / 2;
const signedQty = (m: Measurement) => (m.deduct ? -1 : 1) * m.value * (m.multiplier || 1);

function qtyText(c: Condition, qty: number) {
  if (c.kind === 'linear') return fmtFeet(qty);
  if (c.kind === 'area') return `${num(qty, 1)} SF`;
  return `${num(qty, Number.isInteger(qty) ? 0 : 2)} EA`;
}

function drawMark(pt: Painter, m: Measurement, c: Condition, labelQty: boolean, fontSize: number) {
  const col = hexColor(c.color, rgb(0.15, 0.39, 0.92));
  const deduct = Boolean(m.deduct);
  const pts = m.points ?? [];
  if (!pts.length) return;
  if (c.kind === 'area' && pts.length >= 3) {
    // The fill uses the non-zero winding rule, so each hole is wound opposite to the outline to cut it out.
    const outerSign = Math.sign(signedArea(pts)) || 1;
    const holes = (m.holes ?? []).filter((h) => h.length >= 3).map((h) => (Math.sign(signedArea(h)) === outerSign ? [...h].reverse() : h));
    pt.path([pts, ...holes], true, { fill: col, fillOpacity: deduct ? 0.12 : 0.25, stroke: col, width: 1.5, dash: deduct ? [6, 4] : undefined });
    if (labelQty) pt.chip(qtyText(c, signedQty(m)), centroid(pts), fontSize, INK);
  } else if (c.kind === 'count') {
    const r = MARKER_RADIUS * (c.marker_size > 0 ? c.marker_size : 1);
    for (const p of pts) {
      pt.shape(markerPath(c.marker, 0, 0, r), p, {
        fill: col, fillOpacity: deduct ? 0.3 : 0.9, stroke: deduct ? col : rgb(0, 0, 0), strokeOpacity: deduct ? 1 : 0.55,
        width: deduct ? 1.2 : 0.75, dash: deduct ? [2.5, 2] : undefined,
      });
    }
    if (labelQty && (m.multiplier || 1) !== 1) pt.chip(`x${num(m.multiplier, Number.isInteger(m.multiplier) ? 0 : 2)}`, { x: pts[0].x, y: pts[0].y + r + fontSize }, fontSize, INK);
  } else if (pts.length >= 2) {
    pt.path([pts], false, { stroke: col, strokeOpacity: 0.9, width: 3, dash: deduct ? [8, 5] : undefined, round: !deduct });
    if (labelQty) pt.chip(qtyText(c, signedQty(m)), midAlong(pts), fontSize, INK);
  }
}

function drawLegend(pt: Painter, marks: Measurement[], conds: Map<number, Condition>, view: { w: number; h: number }, size: number) {
  const totals = new Map<number, number>();
  for (const m of marks) totals.set(m.condition_id, (totals.get(m.condition_id) ?? 0) + signedQty(m));
  const rows = [...totals.entries()].map(([id, qty]) => ({ c: conds.get(id)!, qty })).filter((r) => r.c)
    .sort((a, b) => (a.c.subject || '').localeCompare(b.c.subject || '') || a.c.name.localeCompare(b.c.name));
  if (!rows.length) return;
  const pad = size * 0.7; const lh = size * 1.55; const sw = size * 0.95; const gap = size * 0.6;
  const names = rows.map((r) => (r.c.name.length > 48 ? `${r.c.name.slice(0, 47)}...` : r.c.name));
  const qtys = rows.map((r) => qtyText(r.c, r.qty));
  const nameW = Math.max(pt.textWidth('Legend', size), ...names.map((n) => pt.textWidth(n, size)));
  const qtyW = Math.max(...qtys.map((q) => pt.textWidth(q, size)));
  const w = pad * 2 + sw + gap + nameW + gap * 2 + qtyW;
  const h = pad * 2 + lh * (rows.length + 1);
  const margin = Math.max(10, Math.min(view.w, view.h) * 0.012);
  const x = Math.max(0, view.w - margin - w); const y = margin;
  pt.rect([x, y, x + w, y + h], { fill: WHITE, fillOpacity: 0.93, stroke: rgb(0.45, 0.48, 0.53), width: 0.75 });
  pt.text('Legend', { x: x + pad, y: y + pad + size * 0.9 }, size, rgb(0.37, 0.41, 0.47));
  rows.forEach((r, i) => {
    const top = y + pad + lh * (i + 1);
    const col = hexColor(r.c.color);
    if (r.c.kind === 'count') pt.shape(markerPath(r.c.marker, 0, 0, sw / 2), { x: x + pad + sw / 2, y: top + lh / 2 - size * 0.1 }, { fill: col, stroke: rgb(0, 0, 0), strokeOpacity: 0.5, width: 0.5 });
    else if (r.c.kind === 'linear') pt.path([[{ x: x + pad, y: top + lh / 2 - size * 0.1 }, { x: x + pad + sw, y: top + lh / 2 - size * 0.1 }]], false, { stroke: col, width: Math.max(2, size * 0.28) });
    else pt.rect([x + pad, top + (lh - sw) / 2 - size * 0.1, x + pad + sw, top + (lh + sw) / 2 - size * 0.1], { fill: col, fillOpacity: 0.45, stroke: col, width: 0.9 });
    pt.text(names[i], { x: x + pad + sw + gap, y: top + size * 0.95 }, size, INK);
    pt.text(qtys[i], { x: x + w - pad - pt.textWidth(qtys[i], size), y: top + size * 0.95 }, size, INK);
  });
}

// ---------- annotations ----------
function drawAnnotation(pt: Painter, a: Annotation, scale: Scale | null, viewports: { rect: Rect; scale: Scale }[]) {
  const pts = a.points ?? [];
  if (!pts.length) return;
  const col = hexColor(a.color, rgb(0.86, 0.15, 0.15));
  const size = a.style?.fontSize && a.style.fontSize > 0 ? a.style.fontSize : 12;
  const lines = (a.text ?? '').split(/\r?\n/);
  const hasText = Boolean((a.text ?? '').trim());
  switch (a.kind) {
    case 'text':
      // Same placement as the canvas: points[0] is the top-left of the text box.
      if (hasText) lines.forEach((l, i) => pt.text(l, { x: pts[0].x + size * 0.5, y: pts[0].y + size * (0.95 + i * 1.25) }, size, col));
      break;
    case 'callout': {
      // points[0] is what the callout points at; points[1] is the top-left of its text box.
      const tip = pts[0]; const at = pts[1] ?? pts[0];
      const shown = hasText ? lines : [' '];
      const w = Math.max(...shown.map((l) => pt.textWidth(l, size))) + size;
      const h = shown.length * size * 1.25 + size * 0.5;
      if (pts.length > 1) {
        const from = { x: at.x, y: at.y + h / 2 };
        const len = Math.hypot(tip.x - from.x, tip.y - from.y);
        if (len > 1e-6) {
          pt.path([[from, tip]], false, { stroke: col, width: 1.25 });
          const ux = (from.x - tip.x) / len; const uy = (from.y - tip.y) / len;
          const hl = Math.min(10, len * 0.6); const hw = hl * 0.4;
          pt.path([[tip, { x: tip.x + ux * hl - uy * hw, y: tip.y + uy * hl + ux * hw }, { x: tip.x + ux * hl + uy * hw, y: tip.y + uy * hl - ux * hw }]], true, { fill: col });
        }
      }
      pt.rect([at.x, at.y - size * 0.25, at.x + w, at.y - size * 0.25 + h], { fill: WHITE, fillOpacity: 0.9, stroke: col, width: 1 });
      if (hasText) lines.forEach((l, i) => pt.text(l, { x: at.x + size * 0.5, y: at.y + size * (0.95 + i * 1.25) }, size, col));
      break;
    }
    case 'note': {
      // A folded-corner square with its top-left at points[0]; the text goes underneath (always printed, even when collapsed on screen).
      const at = pts[0]; const s = 12;
      pt.path([[at, { x: at.x + s, y: at.y }, { x: at.x + s, y: at.y + s * 0.7 }, { x: at.x + s * 0.7, y: at.y + s }, { x: at.x, y: at.y + s }]], true,
        { fill: rgb(0.99, 0.88, 0.28), stroke: rgb(0.63, 0.38, 0.03), width: 0.8 });
      if (hasText) pt.block(lines, { x: at.x, y: at.y + s + 2 }, 9, rgb(0.26, 0.13, 0.02), { fill: rgb(1, 0.98, 0.76), opacity: 0.95, stroke: rgb(0.63, 0.38, 0.03) });
      break;
    }
    case 'highlight': {
      const hl = hexColor(a.color, YELLOW);
      if (pts.length < 2) break;
      if (a.style?.line) pt.path([[pts[0], pts[1]]], false, { stroke: hl, strokeOpacity: a.style.opacity && a.style.opacity > 0 ? Math.min(1, a.style.opacity) : 0.45, width: 10, round: true });
      else pt.rect(normRect(pts[0], pts[1]), { fill: hl, fillOpacity: a.style?.opacity && a.style.opacity > 0 ? Math.min(1, a.style.opacity) : 0.35 });
      break;
    }
    case 'cloud': case 'arrow': case 'box': case 'ellipse': {
      if (pts.length < 2) break;
      const w = a.style?.width ?? 2; const width = w * 0.75;
      const dash = a.style?.dash ? [w * 3 + 2, w * 2 + 2] : undefined;
      const fill = a.kind !== 'arrow' && a.style?.fill ? { fill: col, fillOpacity: 0.16 } : {};
      if (a.kind === 'arrow') {
        pt.path([[pts[0], pts[1]]], false, { stroke: col, width, dash, round: true });
        pt.path([arrowHead(pts[0], pts[1], 9 + w * 1.5)], true, { fill: col });
        if (a.style?.both) pt.path([arrowHead(pts[1], pts[0], 9 + w * 1.5)], true, { fill: col });
      } else {
        const ring = a.kind === 'box' ? [pts[0], { x: pts[1].x, y: pts[0].y }, pts[1], { x: pts[0].x, y: pts[1].y }]
          : a.kind === 'ellipse' ? ellipseOutline(pts[0], pts[1]) : cloudOutline(pts);
        pt.path([ring], true, { stroke: col, width, dash, round: true, ...fill });
      }
      if (hasText) { const at = markupLabelAt(a.kind as MarkupKind, pts); pt.text(a.text.trim(), { x: at.x, y: at.y - size * 0.4 }, size, col); }
      break;
    }
    case 'dimension': {
      if (pts.length < 2) break;
      const [p, q] = [pts[0], pts[pts.length - 1]];
      const len = Math.hypot(q.x - p.x, q.y - p.y);
      if (len < 1e-6) break;
      const nx = -(q.y - p.y) / len; const ny = (q.x - p.x) / len; const t = 5;
      pt.path([[p, q]], false, { stroke: col, width: 1 });
      for (const e of [p, q]) pt.path([[{ x: e.x + nx * t, y: e.y + ny * t }, { x: e.x - nx * t, y: e.y - ny * t }]], false, { stroke: col, width: 1 });
      const s = scaleAt(p, scale, viewports);
      const label = s ? fmtFeet(scaledDist(p, q, s)) : (a.text ?? '').trim();
      // The label sits just off the line, on the same side as on screen.
      if (label) pt.chip(label, { x: (p.x + q.x) / 2 + nx * 10, y: (p.y + q.y) / 2 + ny * 10 }, 9, col);
      break;
    }
  }
}

// ---------- page selection + image sources ----------
/** Parses "1-4, 9" into sorted unique page numbers within 1..max. Returns null when the text is not a valid range. */
export function parsePageRange(text: string, max: number): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = /^(\d+)(?:\s*-\s*(\d+))?$/.exec(part);
    if (!m) return null;
    const a = Number(m[1]); const b = m[2] ? Number(m[2]) : a;
    if (a < 1 || b < a) return null;
    for (let i = a; i <= Math.min(b, max); i++) out.add(i);
  }
  return [...out].sort((x, y) => x - y);
}

async function canvasBytes(bitmap: ImageBitmap, type: 'image/png' | 'image/jpeg'): Promise<ArrayBuffer> {
  const canvas = document.createElement('canvas');
  canvas.width = bitmap.width; canvas.height = bitmap.height;
  canvas.getContext('2d')!.drawImage(bitmap, 0, 0);
  const blob = await new Promise<Blob | null>((resolve) => canvas.toBlob(resolve, type, 0.92));
  if (!blob) throw new Error('This image is too large to convert in the browser.');
  return blob.arrayBuffer();
}
/** Embeds an image drawing. PNG and JPEG go in as they are; anything else (WebP...) is redrawn to PNG first. */
async function embedImage(doc: PDFDocument, bytes: ArrayBuffer, mime: string): Promise<{ image: PDFImage; width: number; height: number }> {
  const bitmap = await createImageBitmap(new Blob([bytes], { type: mime }));
  try {
    const { width, height } = bitmap;
    let image: PDFImage;
    if (mime === 'image/png') image = await doc.embedPng(bytes);
    else if (mime === 'image/jpeg' || mime === 'image/jpg') {
      image = await doc.embedJpg(bytes);
      // A JPEG stored sideways (EXIF orientation) is shown upright by the browser; redraw it so the marks line up.
      if (image.width !== width || image.height !== height) image = await doc.embedJpg(await canvasBytes(bitmap, 'image/jpeg'));
    } else image = await doc.embedPng(await canvasBytes(bitmap, 'image/png'));
    return { image, width, height };
  } finally { bitmap.close(); }
}

/** Writes one top-level bookmark per output page so a reviewer can jump between sheets. */
function addOutline(doc: PDFDocument, items: { title: string; page: PDFPage }[]) {
  if (!items.length) return;
  const ctx = doc.context;
  const root = ctx.nextRef();
  const refs = items.map(() => ctx.nextRef());
  items.forEach((it, i) => {
    ctx.assign(refs[i], ctx.obj({
      Title: PDFHexString.fromText(it.title),
      Parent: root,
      Dest: [it.page.ref, 'Fit'],
      ...(i > 0 ? { Prev: refs[i - 1] } : {}),
      ...(i < items.length - 1 ? { Next: refs[i + 1] } : {}),
    }));
  });
  ctx.assign(root, ctx.obj({ Type: 'Outlines', First: refs[0], Last: refs[refs.length - 1], Count: items.length }));
  doc.catalog.set(PDFName.of('Outlines'), root);
  doc.catalog.set(PDFName.of('PageMode'), PDFName.of('UseOutlines'));
}

const aborted = () => Object.assign(new Error('Export cancelled'), { name: 'AbortError' });

/** Builds the marked-up PDF. Does not download it; see `downloadBlob`. */
export async function exportMarkedPdf(o: ExportPdfOptions): Promise<ExportPdfResult> {
  const check = () => { if (o.signal?.aborted) throw aborted(); };
  const res = await fetch(`/api/drawings/${o.drawing.id}/file`, { signal: o.signal });
  if (!res.ok) throw new Error(`Could not load the drawing file (${res.status}).`);
  const bytes = await res.arrayBuffer();
  check();

  const out = await PDFDocument.create();
  const font = await out.embedFont(StandardFonts.Helvetica);
  const conds = new Map(o.conditions.map((c) => [c.id, c]));
  const hidden = o.hiddenLabels ?? new Set<number>();
  const pdf = o.drawing.mime === 'application/pdf';

  let pageNos: number[];
  let pages: PDFPage[];
  if (pdf) {
    let src: PDFDocument;
    try { src = await PDFDocument.load(bytes, { ignoreEncryption: true, updateMetadata: false }); } catch {
      throw new Error('This PDF could not be read for export (it may be damaged or protected).');
    }
    const count = src.getPageCount();
    pageNos = [...new Set(o.pages.filter((n) => Number.isInteger(n) && n >= 1 && n <= count))].sort((a, b) => a - b);
    if (!pageNos.length) throw new Error('None of the chosen pages exist in this drawing.');
    pages = await out.copyPages(src, pageNos.map((n) => n - 1));
  } else {
    const { image, width, height } = await embedImage(out, bytes, o.drawing.mime);
    const page = out.addPage([width, height]);
    page.drawImage(image, { x: 0, y: 0, width, height });
    pageNos = [1];
    pages = [page];
  }

  o.onProgress?.(0, pageNos.length);
  const outline: { title: string; page: PDFPage }[] = [];
  for (let i = 0; i < pageNos.length; i++) {
    check();
    const page = pdf ? out.addPage(pages[i]) : pages[i];
    outline.push({ title: o.pageTitles?.[pageNos[i]]?.trim() || `Page ${pageNos[i]}`, page });
    const data = await api<PageData>(`/projects/${o.pid}/page-data?drawing_id=${o.drawing.id}&page=${pageNos[i]}`, { signal: o.signal });
    const xf = pageXf(page);
    const view = viewSize(xf);
    const pt = painter(page, xf, font);
    const base = Math.min(view.w, view.h);
    const labelSize = Math.max(6.5, Math.min(11, base / 150));
    const marks = o.includeMeasurements ? data.measurements.filter((m) => conds.has(m.condition_id) && !hidden.has(m.condition_id)) : [];

    if (o.includeAnnotations) {
      const scale: Scale | null = data.scale ? { sx: data.scale.ft_per_unit, sy: data.scale.ft_per_unit_y ?? data.scale.ft_per_unit } : null;
      const vps = data.viewports.map((v) => ({ rect: v.rect as Rect, scale: { sx: v.ft_per_unit, sy: v.ft_per_unit_y ?? v.ft_per_unit } }));
      // Highlights go under everything else so they never cover a mark.
      for (const a of data.annotations) if (a.kind === 'highlight') drawAnnotation(pt, a, scale, vps);
      for (const kind of ['area', 'linear', 'count'] as const) for (const m of marks) if (conds.get(m.condition_id)!.kind === kind) drawMark(pt, m, conds.get(m.condition_id)!, o.labelQuantities, labelSize);
      for (const a of data.annotations) if (a.kind !== 'highlight') drawAnnotation(pt, a, scale, vps);
    } else {
      for (const kind of ['area', 'linear', 'count'] as const) for (const m of marks) if (conds.get(m.condition_id)!.kind === kind) drawMark(pt, m, conds.get(m.condition_id)!, o.labelQuantities, labelSize);
    }
    if (o.legend && marks.length) drawLegend(pt, marks, conds, view, Math.max(7, Math.min(12, base / 110)));

    o.onProgress?.(i + 1, pageNos.length);
    // Let the browser repaint the progress bar between pages.
    await new Promise((resolve) => setTimeout(resolve, 0));
  }
  check();
  addOutline(out, outline);
  const stemTitle = o.drawing.filename.replace(/\.[^./\\]+$/, '') || 'drawing';
  out.setTitle(`${stemTitle} - marked`);
  if (o.author?.trim()) out.setAuthor(o.author.trim());
  out.setCreator('Nexus Estimate'); out.setProducer('Nexus Estimate');
  out.setCreationDate(new Date()); out.setModificationDate(new Date());
  const saved = await out.save();
  const blob = new Blob([saved], { type: 'application/pdf' });
  const stem = o.drawing.filename.replace(/\.[^./\\]+$/, '') || 'drawing';
  return { blob, filename: `${stem}-marked.pdf`, pageCount: pageNos.length };
}

export function downloadBlob(blob: Blob, filename: string) {
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url; a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 30_000);
}
