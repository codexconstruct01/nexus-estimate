/**
 * Studio workspace: saved display preferences, the colour system (subject families, colour-by modes),
 * number formats and mark filters. Display-only settings live in this browser; label colours and styles
 * that are "applied" are saved on the label through the API like any other label edit.
 */
import { useCallback, useEffect, useState } from 'react';
import type { Condition, MarkStatus, Measurement, Tag } from '../api';
import type { Tool } from './Canvas';
import type { IconName } from './icons';

// ---------- colour system ----------
export type FamilyId = 'brick' | 'harbor' | 'moss' | 'plum' | 'gold' | 'lagoon' | 'rose' | 'slate';
export const FAMILIES: Record<FamilyId, { name: string; colors: string[] }> = {
  brick: { name: 'Brick', colors: ['#991b1b', '#dc2626', '#ea580c', '#b45309', '#f97316', '#be123c', '#7c2d12', '#f87171'] },
  harbor: { name: 'Harbor', colors: ['#1e3a8a', '#2563eb', '#0891b2', '#4f46e5', '#0ea5e9', '#1d4ed8', '#0e7490', '#60a5fa'] },
  moss: { name: 'Moss', colors: ['#3f6212', '#16a34a', '#65a30d', '#047857', '#84cc16', '#15803d'] },
  plum: { name: 'Plum', colors: ['#6b21a8', '#a21caf', '#9333ea', '#c026d3', '#7e22ce', '#d946ef'] },
  gold: { name: 'Gold', colors: ['#854d0e', '#ca8a04', '#a16207', '#eab308', '#b45309', '#facc15'] },
  lagoon: { name: 'Lagoon', colors: ['#115e59', '#0d9488', '#0f766e', '#14b8a6', '#134e4a', '#2dd4bf'] },
  rose: { name: 'Rose', colors: ['#9f1239', '#e11d48', '#be185d', '#f43f5e', '#db2777', '#fb7185'] },
  slate: { name: 'Slate', colors: ['#334155', '#64748b', '#475569', '#94a3b8'] },
};
export const FAMILY_IDS = Object.keys(FAMILIES) as FamilyId[];
/** High-contrast set: neighbouring labels never share a hue. */
export const CONTRAST = ['#d92d20', '#1d4ed8', '#15803d', '#9333ea', '#ca8a04', '#0e7490', '#be123c', '#4d7c0f', '#c2410c', '#4338ca',
  '#a16207', '#0f766e', '#7e22ce', '#b45309', '#1e40af', '#047857', '#9f1239', '#475569', '#65a30d', '#0369a1'];
export const REVIEW_COLOR: Record<MarkStatus | 'none', string> = { '': '#94a3b8', none: '#94a3b8', checked: '#15803d', question: '#b45309', fix: '#b91c1c' };
export const NO_GROUP_COLOR = '#94a3b8';
export const TAG_COLORS = ['#0f766e', '#7c3aed', '#c2410c', '#2563eb', '#be123c', '#4d7c0f', '#0891b2', '#a16207'];
export const SPACE_COLORS = ['#6d28d9', '#a855f7', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#84cc16', '#ef4444'];

/** Family a subject uses: chosen by the user, else guessed from its name, else spread by position. */
export function famOf(subject: string, subjects: string[], overrides: Record<string, FamilyId>): FamilyId {
  if (overrides[subject]) return overrides[subject];
  if (/exterior|envelope|outside/i.test(subject)) return 'brick';
  if (/interior|partition|demising/i.test(subject)) return 'harbor';
  if (/roof|attic|ceiling/i.test(subject)) return 'moss';
  if (/qa|qc|check|estimator|scale/i.test(subject)) return 'slate';
  if (/floor|slab|foundation|below/i.test(subject)) return 'gold';
  if (/sound|acoustic|fire/i.test(subject)) return 'rose';
  const order: FamilyId[] = ['plum', 'lagoon', 'gold', 'rose', 'harbor', 'brick', 'moss'];
  const i = Math.max(0, subjects.indexOf(subject));
  return order[i % order.length];
}

export type ColorBy = 'label' | 'subject' | 'review' | 'space' | 'tag';
export type Scheme = 'original' | 'family' | 'contrast';
export const COLOR_BY: { id: ColorBy; name: string; hint: string }[] = [
  { id: 'label', name: 'Label', hint: 'Each label in its own colour' },
  { id: 'subject', name: 'Subject', hint: 'One colour per subject family' },
  { id: 'review', name: 'Review', hint: 'Checked green, question amber, needs fix red, not reviewed grey' },
  { id: 'space', name: 'Space', hint: 'The colour of the space each mark sits in' },
  { id: 'tag', name: 'Tag', hint: 'The colour of the tag on each mark' },
];
export const SCHEMES: { id: Scheme; name: string; hint: string }[] = [
  { id: 'original', name: 'Saved label colours', hint: 'The colour stored on each label (what exports use)' },
  { id: 'family', name: 'Subject families', hint: 'Labels take shades of their subject family' },
  { id: 'contrast', name: 'High contrast', hint: 'Strong, well separated hues' },
];

/** Builds the colour lookup for labels under the current scheme. */
export function labelColors(conditions: Condition[], scheme: Scheme, subjFam: Record<string, FamilyId>) {
  const subjects = [...new Set(conditions.map((c) => c.subject || ''))];
  const bySubject = new Map<string, Condition[]>();
  for (const c of conditions) { const k = c.subject || ''; const l = bySubject.get(k); if (l) l.push(c); else bySubject.set(k, [c]); }
  const out = new Map<number, string>();
  conditions.forEach((c, i) => {
    if (scheme === 'original') { out.set(c.id, c.color); return; }
    if (scheme === 'contrast') { out.set(c.id, CONTRAST[i % CONTRAST.length]); return; }
    const fam = FAMILIES[famOf(c.subject || '', subjects, subjFam)];
    const sibs = bySubject.get(c.subject || '') ?? [c];
    out.set(c.id, fam.colors[Math.max(0, sibs.indexOf(c)) % fam.colors.length]);
  });
  return out;
}
export function subjectColor(subject: string, subjects: string[], subjFam: Record<string, FamilyId>) {
  return FAMILIES[famOf(subject, subjects, subjFam)].colors[1];
}

// ---------- number formats ----------
export type LenUnit = 'ftin' | 'ft' | 'm';
export type AreaUnit = 'SF' | 'SY' | 'm2';
export interface Fmt { len: LenUnit; prec: 1 | 2 | 4 | 8 | 16; dec: 0 | 1 | 2 | 3; area: AreaUnit; sep: boolean; pillName: boolean }
export const DEFAULT_FMT: Fmt = { len: 'ftin', prec: 1, dec: 2, area: 'SF', sep: true, pillName: true };

export function makeFormat(f: Fmt) {
  const nf = (v: number, d = 0) => Number(v).toLocaleString('en-US', { minimumFractionDigits: d, maximumFractionDigits: d, useGrouping: f.sep });
  /** Minus sign only when the value is still non-zero after rounding to `d` decimals (no "−0'-0""). */
  const sign = (v: number, d: number) => (v < 0 && Math.round(Math.abs(v) * 10 ** d) > 0 ? '−' : '');
  const len = (ft: number) => {
    const a = Math.abs(ft);
    if (f.len === 'ft') return `${sign(ft, f.dec)}${nf(a, f.dec)}'`;
    if (f.len === 'm') return `${sign(ft * 0.3048, f.dec)}${nf(a * 0.3048, f.dec)} m`;
    const den = f.prec; const inch = Math.round(a * 12 * den) / den;
    const s = ft < 0 && inch > 0 ? '−' : '';
    const fe = Math.floor(inch / 12 + 1e-9); const r = inch - fe * 12; const w = Math.floor(r + 1e-9); let fr = Math.round((r - w) * den);
    let out = `${s}${nf(fe)}'-${w}`;
    if (fr) { let d = den; while (fr % 2 === 0 && d > 1) { fr /= 2; d /= 2; } out += ` ${fr}/${d}`; }
    return `${out}"`;
  };
  const signed = (v: number, d: number, u: string) => `${sign(v, d)}${nf(Math.abs(v), d)} ${u}`;
  const area = (sf: number) => (f.area === 'SY' ? signed(sf / 9, 1, 'SY') : f.area === 'm2' ? signed(sf * 0.092903, 1, 'm²') : signed(sf, sf !== 0 && Math.abs(sf) < 10 ? 1 : 0, 'SF'));
  /** A total length as a plain number with a unit (LF / m): reads better than ft-in in tables of totals. */
  const lf = (ft: number) => (f.len === 'm' ? signed(ft * 0.3048, 1, 'm') : signed(ft, 1, 'LF'));
  const count = (n: number) => signed(n, Number.isInteger(n) ? 0 : 2, 'EA');
  const qty = (kind: Condition['kind'], v: number, total = false) => (kind === 'linear' ? (total ? lf(v) : len(v)) : kind === 'area' ? area(v) : count(v));
  const unit = (u: string) => (u === 'SF' ? (f.area === 'm2' ? 'm²' : f.area) : u === 'LF' ? (f.len === 'm' ? 'm' : 'LF') : u);
  return { nf, len, area, lf, count, qty, unit };
}
export type Format = ReturnType<typeof makeFormat>;
export const precText = (f: Fmt) => (f.len === 'ftin' ? (f.prec === 1 ? 'nearest 1"' : `nearest 1/${f.prec}"`) : `${f.dec} decimal${f.dec === 1 ? '' : 's'}`);

// ---------- filters ----------
export type ReviewKey = 'none' | 'checked' | 'question' | 'fix';
export interface Filters {
  kind: Condition['kind'][]; review: ReviewKey[]; tag: (number | 'none')[]; space: string[]; subject: string[];
  /** 'add' = only marks that add, 'ded' = only deducts. */
  side: 'all' | 'add' | 'ded';
}
export const emptyFilters = (): Filters => ({ kind: [], review: [], tag: [], space: [], subject: [], side: 'all' });
export const filterCount = (f: Filters) => (['kind', 'review', 'tag', 'space', 'subject'] as const).filter((k) => f[k].length).length + (f.side !== 'all' ? 1 : 0);
export const reviewKey = (m: Measurement): ReviewKey => (m.status || 'none') as ReviewKey;

/** Does a mark pass the filters? spaceOf gives the mark's space path ('' when none). */
export function passes(m: Measurement, c: Condition | undefined, f: Filters, spaceOf: (m: Measurement) => string) {
  if (!c) return false;
  if (f.kind.length && !f.kind.includes(c.kind)) return false;
  if (f.review.length && !f.review.includes(reviewKey(m))) return false;
  if (f.tag.length && !f.tag.includes(m.tag_id ?? 'none')) return false;
  if (f.subject.length && !f.subject.includes(c.subject || '')) return false;
  if (f.side === 'add' && m.deduct) return false;
  if (f.side === 'ded' && !m.deduct) return false;
  if (f.space.length) {
    const path = spaceOf(m);
    const parts = path ? path.split(' › ') : [];
    if (!f.space.some((s) => (s === '' ? !path : parts.includes(s) || path === s))) return false;
  }
  return true;
}

// ---------- tools in the dock ----------
export interface DockTool { id: Tool; name: string; icon: IconName; group: 'Navigate' | 'Measure' | 'Edit' | 'Mark up' | 'Organize' }
export const DOCK_TOOLS: DockTool[] = [
  { id: 'select', name: 'Select', icon: 'select', group: 'Navigate' },
  { id: 'pan', name: 'Pan', icon: 'pan', group: 'Navigate' },
  { id: 'zoomArea', name: 'Zoom to area', icon: 'zoomArea', group: 'Navigate' },
  { id: 'linear', name: 'Linear', icon: 'linear', group: 'Measure' },
  { id: 'area', name: 'Area', icon: 'area', group: 'Measure' },
  { id: 'rectangle', name: 'Rectangle', icon: 'rect', group: 'Measure' },
  { id: 'count', name: 'Count', icon: 'count', group: 'Measure' },
  { id: 'dimension', name: 'Dimension', icon: 'dimension', group: 'Measure' },
  { id: 'cutout', name: 'Cutout', icon: 'cutout', group: 'Edit' },
  { id: 'split', name: 'Split line', icon: 'scissors', group: 'Edit' },
  { id: 'text', name: 'Text', icon: 'text', group: 'Mark up' },
  { id: 'callout', name: 'Callout', icon: 'callout', group: 'Mark up' },
  { id: 'note', name: 'Note', icon: 'note', group: 'Mark up' },
  { id: 'highlighter', name: 'Highlighter', icon: 'highlight', group: 'Mark up' },
  { id: 'cloud', name: 'Cloud', icon: 'cloud', group: 'Mark up' },
  { id: 'arrow', name: 'Arrow', icon: 'arrow', group: 'Mark up' },
  { id: 'box', name: 'Box', icon: 'box', group: 'Mark up' },
  { id: 'ellipse', name: 'Ellipse', icon: 'ellipse', group: 'Mark up' },
  { id: 'space', name: 'Space', icon: 'spaces', group: 'Organize' },
  { id: 'viewport', name: 'Viewport', icon: 'viewport', group: 'Organize' },
];

// ---------- saved preferences ----------
export type LeftPanel = 'pages' | 'labels' | 'spaces' | 'tags' | 'views';
export interface SavedView {
  id: string; name: string; colorBy: ColorBy; filters: Filters; hiddenLabels: number[]; hiddenTags: (number | 'none')[];
  /** Project the view was saved in: label / tag ids only mean something there. Views saved before this field existed show everywhere. */
  pid?: number; filterMode?: 'dim' | 'hide'; scheme?: Scheme;
}
export interface Prefs {
  /** Layout version: older saved layouts get the new panel widths once. */
  v: number;
  density: 'comfortable' | 'compact';
  /** Side of the pages / labels panel (the properties panel takes the other side). */
  panelSide: 'left' | 'right';
  showProps: boolean;
  dockPos: 'bottom' | 'left'; dockNames: boolean;
  legendMin: boolean; legendCorner: 'tr' | 'tl' | 'br' | 'bl';
  colorBy: ColorBy; scheme: Scheme; filterMode: 'dim' | 'hide';
  /** Dim marks of other labels while labels are ticked in the labels panel. */
  focusSelected: boolean;
  selColor: string; weight: number; fillOp: number | null; markerSize: number;
  fmt: Fmt;
  tools: { id: Tool; on: boolean }[];
  subjFam: Record<string, FamilyId>;
  views: SavedView[];
  lw: number; rw: number;
  panel: LeftPanel; rtab: 'props' | 'sheet';
  lsort: 'order' | 'name' | 'qty'; lscope: 'all' | 'sheet';
}
/** The properties panel starts open only where it leaves the drawing enough room. */
const roomy = () => typeof window === 'undefined' || window.innerWidth >= 1600;
export const DEFAULT_PREFS: Prefs = {
  v: 2, density: 'comfortable', panelSide: 'left', showProps: roomy(), dockPos: 'bottom', dockNames: false,
  legendMin: false, legendCorner: 'tr',
  colorBy: 'label', scheme: 'original', filterMode: 'dim', focusSelected: true,
  selColor: '#0d9488', weight: 1, fillOp: null, markerSize: 1,
  fmt: DEFAULT_FMT,
  tools: DOCK_TOOLS.map((t) => ({ id: t.id, on: t.id !== 'viewport' })),
  subjFam: {}, views: [], lw: 256, rw: 256, panel: 'labels', rtab: 'props', lsort: 'order', lscope: 'all',
};
const PREFS_KEY = 'ne.studio.prefs';

function loadPrefs(): Prefs {
  try {
    const s = JSON.parse(localStorage.getItem(PREFS_KEY) ?? 'null') as Partial<Prefs> | null;
    if (!s) return DEFAULT_PREFS;
    const known = new Set(DOCK_TOOLS.map((t) => t.id));
    const tools = (s.tools ?? []).filter((t) => known.has(t.id));
    for (const t of DOCK_TOOLS) if (!tools.some((x) => x.id === t.id)) tools.push({ id: t.id, on: true });
    if (s.v !== 2) {
      s.v = 2; s.showProps = roomy();
      if (s.lw === 320) s.lw = DEFAULT_PREFS.lw;
      if (s.rw === 316) s.rw = DEFAULT_PREFS.rw;
    }
    return { ...DEFAULT_PREFS, ...s, fmt: { ...DEFAULT_FMT, ...(s.fmt ?? {}) }, tools };
  } catch { return DEFAULT_PREFS; }
}

export function usePrefs() {
  const [prefs, setPrefs] = useState<Prefs>(loadPrefs);
  useEffect(() => { try { localStorage.setItem(PREFS_KEY, JSON.stringify(prefs)); } catch { /* storage unavailable */ } }, [prefs]);
  const set = useCallback(<K extends keyof Prefs>(k: K, v: Prefs[K] | ((old: Prefs[K]) => Prefs[K])) => {
    setPrefs((p) => ({ ...p, [k]: typeof v === 'function' ? (v as (o: Prefs[K]) => Prefs[K])(p[k]) : v }));
  }, []);
  /** Back to the default look; saved views and subject colour families are the user's data, so they stay. */
  const reset = useCallback(() => setPrefs((p) => ({ ...DEFAULT_PREFS, views: p.views, subjFam: p.subjFam })), []);
  return { prefs, set, setPrefs, reset };
}

// ---------- small helpers ----------
/**
 * A label's quantity the way the estimate reports it (same rules as the server's project totals): net of deducts,
 * never below zero, plus waste, then converted by "measure by" (wall area, sloped area, volume, count × height).
 */
export function reportedQty(c: Condition, net: number): { qty: number; unit: string } {
  const withWaste = Math.max(0, net) * (1 + (c.waste_pct || 0) / 100);
  const f = c.measure_by === 'wall_area' ? c.height_ft || 0
    : c.measure_by === 'sloped' ? Math.sqrt(1 + ((c.pitch_rise || 0) / 12) ** 2)
    : c.measure_by === 'volume' ? (c.depth_in || 0) / 12 / 27
    : c.measure_by === 'length' && c.kind === 'count' ? c.height_ft || 0
    : 1;
  return { qty: withWaste * f, unit: c.report_unit || c.unit };
}
/** Formats a quantity in a reported unit (SF, LF, EA, CY, …). */
export const unitQty = (fmt: Format, v: number, u: string) => (u === 'SF' ? fmt.area(v) : u === 'LF' ? fmt.lf(v) : u === 'EA' ? fmt.count(v) : `${fmt.nf(v, 2)} ${u}`);
export const plural = (n: number, w: string) => `${n.toLocaleString('en-US')} ${w}${n === 1 ? '' : 's'}`;
export const KIND_NAME: Record<Condition['kind'], string> = { linear: 'Linear', area: 'Area', count: 'Count' };
export const tagName = (tags: Tag[], id: number | 'none' | null | undefined) => (id == null || id === 'none' ? 'No tag' : tags.find((t) => t.id === id)?.name ?? 'Tag');
/** Second line under a label name: what it measures and how. */
export function labelSpec(c: Condition, fmt: Format) {
  const parts: string[] = [];
  if (c.kind === 'linear') parts.push(c.height_ft > 0 ? `Wall @ ${fmt.len(c.height_ft)}` : 'Linear');
  else parts.push(KIND_NAME[c.kind]);
  if (c.trade && c.trade !== 'General') parts.push(c.trade);
  if (c.waste_pct) parts.push(`+${c.waste_pct}% waste`);
  return parts.join(' · ');
}
