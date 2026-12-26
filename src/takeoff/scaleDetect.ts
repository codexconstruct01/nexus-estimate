/**
 * Drawing-scale parsing and detection from a sheet's text layer.
 *
 * A scale is stored as `ftPerUnit`: real feet per page unit, where a page unit is one PDF point (1/72 in of paper).
 *   paper inches → real feet :  ftPerUnit = realFeet / (paperInches * 72)
 *     1/8" = 1'-0"  → 1 / (0.125 * 72) = 8/72  = 0.11111   (1 in of paper = 8 ft)
 *     1"   = 20'    → 20 / (1 * 72)    = 20/72 = 0.27778
 *   ratio 1:N (same unit both sides) : one point = N/72 real inches = N/864 real feet
 *     1:96  → 96/864  = 0.11111  (identical to 1/8" = 1'-0", as it must be)
 *     1:100 → 100/864 = 0.11574
 */
import type { Drawing } from '../api';
import type { Pt } from '../../shared/geometry';
import { openPage } from './pdfSource';
import type { TextItem } from './pdfSource';

export interface DetectedScale { label: string; ftPerUnit: number; at: Pt | null; source: 'text' }
export interface ParsedScale { label: string; ftPerUnit: number }

const POINTS_PER_INCH = 72;
export const ftPerUnitFromPaper = (paperInches: number, realFeet: number) => realFeet / (paperInches * POINTS_PER_INCH);
export const ftPerUnitFromRatio = (ratio: number) => ratio / (POINTS_PER_INCH * 12);

const VULGAR: Record<string, string> = { '¼': ' 1/4', '½': ' 1/2', '¾': ' 3/4', '⅛': ' 1/8', '⅜': ' 3/8', '⅝': ' 5/8', '⅞': ' 7/8' };

/** Character-level clean-up: straight quotes, plain hyphens, spelled-out fractions, upper case, single spaces. */
export function normalizeScaleText(s: string) {
  return s
    .replace(/[″“”„〃ʺ]/g, '"')
    .replace(/[′‘’ʹ´`]/g, "'")
    .replace(/[‐-―−]/g, '-')
    .replace(/[¼-¾⅛-⅞]/g, (c) => VULGAR[c] ?? c)
    .replace(/⁄/g, '/')
    .toUpperCase()
    .replace(/\s+/g, ' ');
}

const IN = `(?:"|''|INCH(?:ES)?\\b|IN\\b\\.?)`;
const FT = `(?:'|FEET\\b|FOOT\\b|FT\\b\\.?)`;
const NUM = `\\d+(?:\\.\\d+)?`;
const PAPER = `(\\d+[\\s-]+\\d+\\s*/\\s*\\d+|\\d+\\s*/\\s*\\d+|\\d+(?:\\.\\d+)?|\\.\\d+)`;
/** 1/8" = 1'-0"   1" = 20'   1 INCH = 30 FEET   1 1/2"=1'-0" */
const PAPER_RE = new RegExp(
  `(?<![\\dA-Z/.])${PAPER}\\s*(${IN})?\\s*(?:=|EQUALS)\\s*(${NUM})\\s*${FT}(?:\\s*-\\s*(${NUM})\\s*${IN}?|\\s*(${NUM})\\s*${IN})?(?![\\d/])`, 'g');
/** 1:50   1 : 100 */
const RATIO_RE = /(?<![\d:.])1\s*:\s*(\d{1,5}(?:\.\d+)?)(?![\d:.])/g;
/** A bare paper length such as `1/8` or `1/4"`, read as "= 1'-0"". */
const BARE_RE = new RegExp(`^${PAPER}\\s*${IN}?$`);

function paperInches(text: string): number | null {
  const mixed = text.match(/^(?:(\d+)[\s-]+)?(\d+)\s*\/\s*(\d+)$/);
  if (mixed) {
    const den = Number(mixed[3]);
    return den > 0 ? Number(mixed[1] ?? 0) + Number(mixed[2]) / den : null;
  }
  const v = Number(text);
  return Number.isFinite(v) ? v : null;
}
const tidyPaper = (text: string) => text.replace(/\s*\/\s*/g, '/').replace(/[\s-]+/g, ' ').trim();
const trimNum = (n: number) => String(Math.round(n * 1000) / 1000);

function paperLabel(paper: string, feet: number, inches: number) {
  const p = tidyPaper(paper);
  if (inches === 0 && feet === 1) return `${p}" = 1'-0"`;
  if (inches === 0) return `${p}" = ${trimNum(feet)}'`;
  return `${p}" = ${trimNum(feet)}'-${trimNum(inches)}"`;
}

interface Hit extends ParsedScale { index: number; length: number; ratio: boolean }

/** Every scale notation in an already normalised string. */
function scan(norm: string): Hit[] {
  const out: Hit[] = [];
  for (const m of norm.matchAll(PAPER_RE)) {
    const paper = paperInches(m[1].trim());
    const isFraction = m[1].includes('/');
    if (!paper || paper <= 0 || (!m[2] && !isFraction)) continue;
    const feet = Number(m[3]); const inches = Number(m[4] ?? m[5] ?? 0);
    const real = feet + inches / 12;
    if (!(real > 0)) continue;
    out.push({ label: paperLabel(m[1], feet, inches), ftPerUnit: ftPerUnitFromPaper(paper, real), index: m.index, length: m[0].length, ratio: false });
  }
  for (const m of norm.matchAll(RATIO_RE)) {
    const n = Number(m[1]);
    if (!(n > 0)) continue;
    out.push({ label: `1:${trimNum(n)}`, ftPerUnit: ftPerUnitFromRatio(n), index: m.index, length: m[0].length, ratio: true });
  }
  return out.sort((a, b) => a.index - b.index);
}

/** Reads one scale from free text: `1/8" = 1'-0"`, `1 in = 20 ft`, `1:100`, or just `1/4` (taken as per foot). */
export function parseScaleText(s: string): ParsedScale | null {
  const norm = normalizeScaleText(s).trim();
  if (!norm) return null;
  const hits = scan(norm);
  const hit = hits.find((h) => !h.ratio) ?? hits[0];
  if (hit) return { label: hit.label, ftPerUnit: hit.ftPerUnit };
  const bare = norm.match(BARE_RE);
  if (bare && bare[1].includes('/')) {
    const paper = paperInches(bare[1].trim());
    if (paper && paper > 0) return { label: paperLabel(bare[1], 1, 0), ftPerUnit: ftPerUnitFromPaper(paper, 1) };
  }
  return null;
}

// ---------------------------------------------------------------------------------------------------------------
// Text lines

export interface TextLine {
  text: string;
  runs: TextItem[];
  /** Offset of each run's text inside `text`. */
  starts: number[];
  x: number; y: number; w: number; h: number;
  /** Largest glyph height in the line, page units. */
  size: number;
  vertical: boolean;
}

interface Placed { run: TextItem; str: string; along: number; across: number; len: number; size: number }

function assemble(placed: Placed[], vertical: boolean): TextLine[] {
  const lines: TextLine[] = [];
  placed.sort((a, b) => a.across - b.across);
  let i = 0;
  while (i < placed.length) {
    // Rows: runs whose centre line sits within half a glyph of the row's first run.
    const row = [placed[i]]; let j = i + 1;
    while (j < placed.length && Math.abs(placed[j].across - row[0].across) <= 0.5 * Math.min(placed[j].size, row[0].size)) row.push(placed[j++]);
    i = j;
    row.sort((a, b) => a.along - b.along);
    let seg: Placed[] = [];
    const flush = () => {
      if (!seg.length) return;
      let text = ''; const starts: number[] = [];
      seg.forEach((p, k) => {
        if (k > 0) {
          const gap = p.along - (seg[k - 1].along + seg[k - 1].len);
          if (gap > 0.2 * Math.min(p.size, seg[k - 1].size) && !text.endsWith(' ') && !p.str.startsWith(' ')) text += ' ';
        }
        starts.push(text.length); text += p.str;
      });
      const x0 = Math.min(...seg.map((p) => p.run.x)); const y0 = Math.min(...seg.map((p) => p.run.y));
      const x1 = Math.max(...seg.map((p) => p.run.x + p.run.w)); const y1 = Math.max(...seg.map((p) => p.run.y + p.run.h));
      lines.push({ text, runs: seg.map((p) => p.run), starts, x: x0, y: y0, w: x1 - x0, h: y1 - y0, size: Math.max(...seg.map((p) => p.size)), vertical });
      seg = [];
    };
    for (const p of row) {
      const prev = seg[seg.length - 1];
      if (prev && p.along - (prev.along + prev.len) > 2.5 * Math.max(p.size, prev.size)) flush();
      seg.push(p);
    }
    flush();
  }
  return lines;
}

/**
 * Joins text runs into reading-order lines. Runs on one baseline are merged unless separated by a wide gap,
 * so `1/8"`, `=` and `1'-0"` drawn as three runs come back as one string.
 */
export function buildLines(items: TextItem[], clean: (s: string) => string = (s) => s): TextLine[] {
  const horiz: Placed[] = []; const vert: Placed[] = [];
  for (const run of items) {
    const str = clean(run.str);
    if (!str.trim()) continue;
    if (run.h > run.w * 1.5 && str.trim().length >= 3) {
      // Rotated text, assumed to read bottom-to-top.
      vert.push({ run, str, along: -(run.y + run.h), across: run.x + run.w / 2, len: run.h, size: run.w });
    } else {
      horiz.push({ run, str, along: run.x, across: run.y + run.h / 2, len: run.w, size: run.h });
    }
  }
  return [...assemble(horiz, false), ...assemble(vert, true)];
}

/** Centre of the runs covering text[index, index + length). */
function spanCentre(line: TextLine, index: number, length: number): Pt {
  let x0 = Infinity; let y0 = Infinity; let x1 = -Infinity; let y1 = -Infinity;
  line.runs.forEach((r, k) => {
    const start = line.starts[k]; const end = k + 1 < line.starts.length ? line.starts[k + 1] : line.text.length;
    if (end <= index || start >= index + length) return;
    x0 = Math.min(x0, r.x); y0 = Math.min(y0, r.y); x1 = Math.max(x1, r.x + r.w); y1 = Math.max(y1, r.y + r.h);
  });
  if (!Number.isFinite(x0)) return { x: line.x + line.w / 2, y: line.y + line.h / 2 };
  return { x: (x0 + x1) / 2, y: (y0 + y1) / 2 };
}

/**
 * Finds the scales written on a sheet. Most frequent first, then the one drawn in the largest text.
 * Bare ratios (1:12) are only accepted next to the word SCALE, because slopes are written the same way.
 */
export async function detectScales(drawing: Pick<Drawing, 'id' | 'mime'>, page: number): Promise<DetectedScale[]> {
  const handle = await openPage(drawing, page);
  const items = await handle.text();
  if (!items.length) return [];
  const lines = buildLines(items, normalizeScaleText);
  const scaleWords = lines.filter((l) => /\bSCALE\b/.test(l.text)).map((l) => ({ x: l.x + l.w / 2, y: l.y + l.h / 2 }));
  const found = new Map<string, { label: string; ftPerUnit: number; count: number; size: number; at: Pt }>();
  for (const line of lines) {
    for (const hit of scan(line.text)) {
      const at = spanCentre(line, hit.index, hit.length);
      if (hit.ratio) {
        const before = /\bSCALE\b/.test(line.text.slice(0, hit.index));
        const alone = line.text.trim().length === hit.length;
        const near = alone && scaleWords.some((w) => Math.hypot(w.x - at.x, w.y - at.y) < 10 * line.size);
        if (!before && !near) continue;
      }
      const key = hit.ftPerUnit.toPrecision(6);
      const cur = found.get(key);
      if (!cur) found.set(key, { label: hit.label, ftPerUnit: hit.ftPerUnit, count: 1, size: line.size, at });
      else {
        cur.count += 1;
        if (line.size > cur.size) { cur.size = line.size; cur.at = at; cur.label = hit.label; }
      }
    }
  }
  return [...found.values()]
    .sort((a, b) => b.count - a.count || b.size - a.size)
    .map((f) => ({ label: f.label, ftPerUnit: f.ftPerUnit, at: f.at, source: 'text' as const }));
}

// ---------------------------------------------------------------------------------------------------------------
// Presets

export interface ScalePreset { group: 'Architectural' | 'Engineering' | 'Metric'; label: string; ftPerUnit: number }

const ARCH: [string, number][] = [
  ['1/32', 1 / 32], ['1/16', 1 / 16], ['3/32', 3 / 32], ['1/8', 1 / 8], ['3/16', 3 / 16], ['1/4', 1 / 4], ['3/8', 3 / 8],
  ['1/2', 1 / 2], ['3/4', 3 / 4], ['1', 1], ['1 1/2', 1.5], ['3', 3],
];
const ENG = [10, 20, 30, 40, 50, 60, 80, 100, 200];
const METRIC = [1, 2, 5, 10, 20, 25, 50, 75, 100, 125, 200, 250, 500, 1000];

export const SCALE_PRESETS: ScalePreset[] = [
  ...ARCH.map(([text, inches]) => ({ group: 'Architectural' as const, label: `${text}" = 1'-0"`, ftPerUnit: ftPerUnitFromPaper(inches, 1) })),
  ...ENG.map((feet) => ({ group: 'Engineering' as const, label: `1" = ${feet}'`, ftPerUnit: ftPerUnitFromPaper(1, feet) })),
  ...METRIC.map((n) => ({ group: 'Metric' as const, label: `1:${n}`, ftPerUnit: ftPerUnitFromRatio(n) })),
];

/** A readable name for a stored scale: the matching preset, else feet per paper inch. */
export function describeScale(ftPerUnit: number) {
  const preset = SCALE_PRESETS.find((p) => Math.abs(p.ftPerUnit - ftPerUnit) <= 1e-6 * ftPerUnit);
  if (preset) return preset.label;
  return `1" = ${trimNum(ftPerUnit * POINTS_PER_INCH)}'`;
}
