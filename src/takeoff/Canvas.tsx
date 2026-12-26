import { forwardRef, memo, useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { api, num, type MarkStatus, type Annotation, type BulkRequest, type BulkResult, type Condition, type Drawing, type Measurement, type PageData, type Pt, type Space, type Tag } from '../api';
import { markAnchor, spaceResolver, spacesAt, spacePathOf } from '../../shared/spaces';
import { openPage, type PageHandle } from './pdfSource';
import {
  arcThrough, centroid, dist, fmtFeet, inPoly, inRect, markValue, nearestOnPath, normRect, orthoLock, polyArea, polyLen, projectOnSegment,
  rectPts, scaleAt, scaledDist, scaledLen, segDist, splitPolyline, translate, type Rect, type Scale,
} from '../../shared/geometry';
import { markerPath } from './MarkerIcon';
import { REVIEW } from './review';
import { MARKUP_COLORS, arrowHead, cloudBump, cloudOutline, ellipseHit, ellipseOutline, isMarkupKind, markupLabelAt, type MarkupKind } from '../../shared/markup';
import './canvas.css';

export type Tool = 'select' | 'pan' | 'area' | 'rectangle' | 'linear' | 'count' | 'dimension' | 'text' | 'callout' | 'note' | 'highlighter'
  | 'cutout' | 'split' | 'viewport' | 'zoomArea' | 'scale' | 'space' | 'cloud' | 'arrow' | 'box' | 'ellipse';
export interface Clip { marks: Measurement[]; annotations: Annotation[] }
export interface CanvasHandle {
  /** Runs a keyboard command; returns true when the canvas handled it. */
  command(action: string): boolean;
  select(ids: number[]): void;
  reload(): Promise<void>;
  copy(): Clip | null;
  cut(): Promise<Clip | null>;
  paste(clip: Clip, inPlace: boolean, at?: Pt | null): Promise<void>;
  fit(): void;
  zoomBy(f: number): void;
  zoomTo(z: number): void;
  data(): PageData | null;
  /** Applies field changes to marks on this sheet (logged like any canvas edit) and updates the view in place. */
  updateMarks(ids: number[], fields: Partial<Measurement>, action: string, summary: string): Promise<void>;
}
/** How marks are painted: colour-by, dimming, line / fill / marker scale and number formats chosen in the workspace. */
export interface Paint {
  color(m: Measurement, c: Condition): string;
  /** Marks drawn faded (filtered out in "dim" mode, or not in the focused labels). */
  dim(m: Measurement): boolean;
  weight: number; fillOp: number | null; markerSize: number;
  len(ft: number): string; area(sf: number): string;
  /** Show the label name under quantity pills. */
  pillName: boolean;
}
export interface SearchHit { x: number; y: number; w: number; h: number }
export interface CompareSpec { drawing: Drawing; page: number; dx: number; dy: number }

export interface CanvasProps {
  pid: number;
  drawing: Drawing; page: number;
  conditions: Condition[];
  tags: Tag[];
  activeLabel: Condition | null; activeTagId: number | null;
  tool: Tool; onTool(t: Tool): void;
  deduct: boolean; snap: boolean; ortho: boolean; labels: boolean; legend: boolean;
  /** Draw spaces (named regions) under the marks. */
  showSpaces: boolean;
  hiddenLabels: Set<number>; hiddenTags: Set<number | 'none'>;
  /** Extra visibility rule (filters in "hide" mode). */
  markFilter?: (m: Measurement) => boolean;
  paint?: Paint;
  bulk(req: Omit<BulkRequest, 'author'>): Promise<BulkResult>;
  onError(msg: string): void;
  /** Short confirmation toast (e.g. after a move, so a stray drag is noticed and undone). */
  onNotice?(msg: string): void;
  onCalibrate(a: Pt, b: Pt): void;
  onViewportDrawn(r: Rect): void;
  onSelection(ids: number[]): void;
  onView(zoom: number): void;
  onPageData(d: PageData): void;
  hits: SearchHit[]; activeHit: number;
  compare: CompareSpec | null;
  active: boolean; onActivate(): void;
  /** Bumped by the parent to force a data reload (undo / redo from elsewhere). */
  reloadKey: number;
  /** Bumped when someone else (Tracer, the AI assistant) changed marks: reloads quietly, keeping the sheet on screen. */
  liveTick?: number;
}

type Drag =
  | { t: 'pan'; sx: number; sy: number; vx: number; vy: number; button: number; moved: boolean }
  | { t: 'move'; start: Pt; sx: number; sy: number; marks: Set<number>; anns: Set<number>; locked: string | null; cycle?: Pick }
  | { t: 'smove'; id: number; start: Pt; sx: number; sy: number; cycle?: Pick }
  | { t: 'svertex'; id: number; idx: number }
  | { t: 'vertex'; id: number; ring: number; idx: number }
  | { t: 'annpt'; id: number; idx: number }
  | { t: 'marquee'; start: Pt; add: boolean }
  | { t: 'shape'; start: Pt; sx: number; sy: number; line: boolean };
interface View { zoom: number; x: number; y: number }
/** One item under the pointer: a mark, an annotation or a space. */
interface Pick { mark?: number; ann?: number; space?: number }
interface SpaceEdit { id: number | null; points: Pt[]; name: string }
interface Edit { id: number | null; kind: 'text' | 'callout' | 'note' | MarkupKind; points: Pt[]; text: string }
interface Menu { x: number; y: number; at: Pt }

const BASE_MAX = 4096;          // max base-render canvas dimension (px)
const DETAIL_MAX_PX = 14e6;     // max detail-render pixel count
const PASTE_OFFSET = 24;
const SPACE_COLORS = ['#6366f1', '#0ea5e9', '#14b8a6', '#f59e0b', '#ec4899', '#8b5cf6', '#84cc16', '#ef4444'];
const SPACE_DRAFT = '#6366f1';
/** Name chip of a space, in screen pixels (drawn at the top-left corner of its outline). */
const chipW = (name: string) => Math.min(Math.max(name.length, 4), 48) * 6.4 + 14;
const CHIP_H = 18;
const ANN_COLOR: Record<string, string> = { text: '#dc2626', callout: '#dc2626', note: '#ca8a04', highlight: '#facc15', dimension: '#2563eb', cloud: '#dc2626', arrow: '#dc2626', box: '#2563eb', ellipse: '#2563eb' };
/** Markup tools drawn as a box between two corners (drag, or click two corners). */
const BOX_TOOLS = new Set<Tool>(['box', 'ellipse']);
const SHAPE_TOOLS = new Set<Tool>(['area', 'linear', 'cutout', 'space', 'cloud']);
const DRAW_TOOLS = new Set<Tool>(['area', 'linear', 'cutout', 'space', 'rectangle', 'count', 'dimension', 'text', 'callout', 'note', 'highlighter', 'split', 'viewport', 'zoomArea', 'scale', 'cloud', 'arrow', 'box', 'ellipse']);

const pageScaleOf = (d: PageData | null): Scale | null =>
  d?.scale ? { sx: d.scale.ft_per_unit, sy: d.scale.ft_per_unit_y ?? d.scale.ft_per_unit } : null;
const vpScalesOf = (d: PageData | null) =>
  (d?.viewports ?? []).map((v) => ({ rect: v.rect, scale: { sx: v.ft_per_unit, sy: v.ft_per_unit_y ?? v.ft_per_unit } }));
const signedQty = (m: Measurement) => (m.deduct ? -1 : 1) * m.value * (m.multiplier || 1);
const pathD = (pts: Pt[], close = true) => (pts.length ? `M${pts.map((p) => `${p.x} ${p.y}`).join('L')}${close ? 'Z' : ''}` : '');
const bbox = (pts: Pt[]) => pts.reduce((b, p) => ({ x0: Math.min(b.x0, p.x), y0: Math.min(b.y0, p.y), x1: Math.max(b.x1, p.x), y1: Math.max(b.y1, p.y) }),
  { x0: Infinity, y0: Infinity, x1: -Infinity, y1: -Infinity });

/** Tints a rendered page for overlay comparison: dark ink becomes `rgb` (white stays white). */
function tint(src: HTMLCanvasElement, rgb: [number, number, number]) {
  const c = document.createElement('canvas'); c.width = src.width; c.height = src.height;
  const ctx = c.getContext('2d', { willReadFrequently: true })!;
  ctx.drawImage(src, 0, 0);
  const img = ctx.getImageData(0, 0, c.width, c.height); const d = img.data;
  for (let i = 0; i < d.length; i += 4) {
    const ink = 1 - (d[i] + d[i + 1] + d[i + 2]) / 765;
    d[i] = 255 - (255 - rgb[0]) * ink; d[i + 1] = 255 - (255 - rgb[1]) * ink; d[i + 2] = 255 - (255 - rgb[2]) * ink;
  }
  ctx.putImageData(img, 0, 0);
  return c;
}

const Canvas = forwardRef<CanvasHandle, CanvasProps>(function Canvas(props, ref) {
  const { pid, drawing, page, conditions, activeLabel, activeTagId, tool, deduct, snap, ortho, labels, legend, hiddenLabels, hiddenTags } = props;
  const condById = useMemo(() => new Map(conditions.map((c) => [c.id, c])), [conditions]);
  const stageRef = useRef<HTMLDivElement>(null);
  const baseRef = useRef<HTMLCanvasElement>(null);
  const [handle, setHandle] = useState<PageHandle | null>(null);
  const [baseScale, setBaseScale] = useState(1);
  const [detail, setDetail] = useState<{ url: HTMLCanvasElement; r: { x: number; y: number; w: number; h: number } } | null>(null);
  const [view, setView] = useState<View>({ zoom: 0.25, x: 0, y: 0 });
  const viewRef = useRef(view); viewRef.current = view;
  const [data, setData] = useState<PageData | null>(null);
  const dataRef = useRef(data); dataRef.current = data;
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [selAnn, setSelAnn] = useState<Set<number>>(new Set());
  const [draft, setDraft] = useState<Pt[]>([]);
  const [arcMid, setArcMid] = useState<Pt | null>(null);
  const [hover, setHover] = useState<{ p: Pt; snapped: 'vertex' | 'mid' | 'edge' | null } | null>(null);
  const [moveDelta, setMoveDelta] = useState<Pt | null>(null);
  const [vertexDrag, setVertexDrag] = useState<{ id: number; ring: number; idx: number; p: Pt } | null>(null);
  const [annDrag, setAnnDrag] = useState<{ id: number; idx: number; p: Pt } | null>(null);
  const [box, setBox] = useState<{ a: Pt; b: Pt; kind: 'marquee' | 'shape'; line: boolean } | null>(null);
  const [edit, setEdit] = useState<Edit | null>(null);
  const [menu, setMenu] = useState<Menu | null>(null);
  const [selSpace, setSelSpace] = useState<number | null>(null);
  const [spaceEdit, setSpaceEditState] = useState<SpaceEdit | null>(null);
  // The ref is what commits: Enter/Esc unmount the input and its blur fires with the old state (a double save, or a save after Esc).
  const spaceEditRef = useRef<SpaceEdit | null>(null);
  const setSpaceEdit = (v: SpaceEdit | null) => { spaceEditRef.current = v; setSpaceEditState(v); };
  const [spaceDrag, setSpaceDrag] = useState<{ id: number; pts: Pt[] } | null>(null);
  const [compareImg, setCompareImg] = useState<{ a: string; b: string; bw: number; bh: number } | null>(null);
  const dragRef = useRef<Drag | null>(null);
  const keys = useRef({ space: false, a: false });
  const busy = useRef(false);
  const fitted = useRef<string>('');
  /** True while the sheet is shown fitted; zooming or panning by hand turns it off. */
  const autoFit = useRef(true);
  const lastPointer = useRef<Pt | null>(null);

  const pageScale = pageScaleOf(data);
  const vpScales = useMemo(() => vpScalesOf(data), [data]);
  const scaleFor = useCallback((p: Pt | undefined) => scaleAt(p, pageScaleOf(dataRef.current), vpScalesOf(dataRef.current)), []);

  const visibleMarks = useMemo(() => (data?.measurements ?? []).filter((m) => condById.has(m.condition_id)
    && !hiddenLabels.has(m.condition_id) && !hiddenTags.has(m.tag_id ?? 'none') && (!props.markFilter || props.markFilter(m))),
  [data, condById, hiddenLabels, hiddenTags, props.markFilter]);
  const anns = data?.annotations ?? [];
  const spaces: Space[] = useMemo(() => data?.spaces ?? [], [data]);
  const shownSpaces = props.showSpaces || tool === 'space' ? spaces : [];
  const spaceOf = useMemo(() => spaceResolver(spaces), [spaces]);
  const selRows = useMemo(() => (data?.measurements ?? []).filter((m) => selected.has(m.id)), [data, selected]);
  const selAnnRows = useMemo(() => (data?.annotations ?? []).filter((a) => selAnn.has(a.id)), [data, selAnn]);
  const selMarkups = selAnnRows.filter((a) => isMarkupKind(a.kind));

  // ---------- page loading + rendering ----------
  useEffect(() => {
    let cancelled = false;
    setHandle(null); setDetail(null); setDraft([]); setArcMid(null); setSelected(new Set()); setSelAnn(new Set()); setEdit(null); setSelSpace(null); setSpaceEdit(null);
    openPage(drawing, page).then((h) => { if (!cancelled) setHandle(h); }).catch((e) => props.onError(`Could not open the sheet: ${(e as Error).message}`));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawing.id, drawing.mime, page]);

  useEffect(() => {
    const c = baseRef.current;
    if (!handle || !c) return;
    const s = Math.min(2, BASE_MAX / Math.max(handle.width, handle.height));
    setBaseScale(s);
    void handle.render(c, s).catch((e) => props.onError((e as Error).message));
    const key = `${drawing.id}:${page}`;
    if (fitted.current !== key) { fitted.current = key; fitTo(handle.width, handle.height); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [handle]);

  // Sharp re-render of the visible region once zooming / panning settles.
  useEffect(() => {
    if (!handle || compareImg) return;
    const stage = stageRef.current; if (!stage) return;
    const dpr = window.devicePixelRatio || 1;
    let s = view.zoom * dpr;
    if (s <= baseScale * 1.15) { setDetail(null); return; }
    const t = setTimeout(() => {
      const W = stage.clientWidth; const H = stage.clientHeight;
      const x0 = Math.max(0, -view.x / view.zoom); const y0 = Math.max(0, -view.y / view.zoom);
      const x1 = Math.min(handle.width, (W - view.x) / view.zoom); const y1 = Math.min(handle.height, (H - view.y) / view.zoom);
      if (x1 <= x0 || y1 <= y0) return;
      const r = { x: x0, y: y0, w: x1 - x0, h: y1 - y0 };
      if (r.w * r.h * s * s > DETAIL_MAX_PX) s = Math.sqrt(DETAIL_MAX_PX / (r.w * r.h));
      const c = document.createElement('canvas');
      void handle.render(c, s, r).then((ok) => { if (ok) setDetail({ url: c, r }); }).catch(() => undefined);
    }, 160);
    return () => clearTimeout(t);
  }, [view, handle, baseScale, compareImg]);

  // Overlay comparison: this sheet tinted red, the other sheet tinted blue, multiplied.
  useEffect(() => {
    const cmp = props.compare;
    if (!cmp || !handle || !baseRef.current) { setCompareImg(null); return; }
    let cancelled = false;
    (async () => {
      const other = await openPage(cmp.drawing, cmp.page);
      const s = baseScale;
      const cb = document.createElement('canvas');
      await other.render(cb, s);
      const ca = document.createElement('canvas');
      await handle.render(ca, s);
      if (cancelled) return;
      setCompareImg({ a: tint(ca, [220, 38, 38]).toDataURL(), b: tint(cb, [37, 99, 235]).toDataURL(), bw: other.width, bh: other.height });
    })().catch((e) => props.onError(`Compare failed: ${(e as Error).message}`));
    return () => { cancelled = true; };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.compare?.drawing.id, props.compare?.page, handle, baseScale]);

  // ---------- data ----------
  const reload = useCallback(async () => {
    const d = await api<PageData>(`/projects/${pid}/page-data?drawing_id=${drawing.id}&page=${page}`);
    setData(d);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [pid, drawing.id, page]);
  useEffect(() => { setData(null); void reload().catch((e) => props.onError((e as Error).message)); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [reload, props.reloadKey]);
  // Teammates' changes: poll while the tab is visible and nothing is being dragged or drawn.
  useEffect(() => {
    const t = setInterval(() => {
      if (document.hidden || dragRef.current || busy.current) return;
      void reload().catch(() => undefined);
    }, 5000);
    return () => clearInterval(t);
  }, [reload]);
  useEffect(() => {
    if (!props.liveTick || dragRef.current || busy.current) return;
    void reload().catch(() => undefined);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [props.liveTick]);

  // Report every change (load, poll, local edit) so the workspace's legend, filters, totals and inspector stay live.
  useEffect(() => { if (data) props.onPageData(data); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [data]);
  // Hiding a label / tag or filtering with Hide drops those marks from the selection.
  useEffect(() => {
    if (!data) return;
    const vis = new Set(visibleMarks.map((m) => m.id));
    setSelected((s) => { if ([...s].every((id) => vis.has(id))) return s; return new Set([...s].filter((id) => vis.has(id))); });
  }, [visibleMarks, data]);
  useEffect(() => { props.onSelection([...selected]); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [selected]);
  useEffect(() => { props.onView(view.zoom); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [view.zoom]);

  /** Sends an edit and applies the result locally so the canvas updates without a round trip. */
  const send = async (req: Omit<BulkRequest, 'author' | 'drawing_id' | 'page'>) => {
    busy.current = true;
    try {
      const res = await props.bulk({ ...req, drawing_id: drawing.id, page });
      const rmM = new Set(req.measurements?.remove ?? []); const rmA = new Set(req.annotations?.remove ?? []);
      const upM = new Map(res.measurements.updated.map((m) => [m.id, m])); const upA = new Map(res.annotations.updated.map((a) => [a.id, a]));
      const here = (x: { drawing_id: number; page: number }) => x.drawing_id === drawing.id && x.page === page;
      const rmS = new Set(req.spaces?.remove ?? []); const upS = new Map((res.spaces?.updated ?? []).map((x) => [x.id, x]));
      setData((d) => d && ({
        ...d,
        spaces: [...(d.spaces ?? []).filter((x) => !rmS.has(x.id)).map((x) => upS.get(x.id) ?? x), ...(res.spaces?.created ?? []).filter(here)],
        measurements: [...d.measurements.filter((m) => !rmM.has(m.id)).map((m) => upM.get(m.id) ?? m), ...res.measurements.created.filter(here)],
        annotations: [...d.annotations.filter((a) => !rmA.has(a.id)).map((a) => upA.get(a.id) ?? a), ...res.annotations.created.filter(here)],
      }));
      if (req.measurements?.restore?.length || req.annotations?.restore?.length || req.spaces?.restore?.length) await reload();
      return res;
    } catch (e) { props.onError((e as Error).message); return null; } finally { busy.current = false; }
  };

  // ---------- view ----------
  /** Fits the sheet into the part of the stage the floating toolbars leave free. */
  const fitTo = (w: number, h: number) => {
    const st = stageRef.current; if (!st || !st.clientWidth || !st.clientHeight) return;
    const box = st.getBoundingClientRect(); const gap = 8;
    let [l, t, b] = [gap, gap, gap];
    const around = st.closest('.st-center');
    const bar = around?.querySelector('.st-aids')?.getBoundingClientRect();
    const dock = around?.querySelector('.st-dock');
    if (bar) t = Math.max(t, bar.bottom - box.top + gap);
    if (dock) {
      const d = dock.getBoundingClientRect();
      if (dock.classList.contains('vertical')) l = Math.max(l, d.right - box.left + gap); else b = Math.max(b, box.bottom - d.top + gap);
    }
    const W = Math.max(60, st.clientWidth - l - gap); const H = Math.max(60, st.clientHeight - t - b);
    const zoom = Math.min(W / w, H / h);
    autoFit.current = true;
    setView({ zoom, x: l + (W - w * zoom) / 2, y: t + (H - h * zoom) / 2 });
  };
  // Opening, closing or resizing a panel changes the stage: fit again, unless the estimator has zoomed or panned.
  const refit = useRef(() => {});
  refit.current = () => { if (autoFit.current && handle) fitTo(handle.width, handle.height); };
  useEffect(() => {
    const st = stageRef.current; if (!st) return;
    const ro = new ResizeObserver(() => refit.current());
    ro.observe(st);
    return () => ro.disconnect();
  }, []);
  const fit = () => { if (handle) fitTo(handle.width, handle.height); };
  const zoomAround = (f: number, sx?: number, sy?: number) => {
    const st = stageRef.current; if (!st) return;
    autoFit.current = false;
    const mx = sx ?? st.clientWidth / 2; const my = sy ?? st.clientHeight / 2;
    setView((v) => {
      const zoom = Math.min(40, Math.max(0.02, v.zoom * f));
      return { zoom, x: mx - ((mx - v.x) * zoom) / v.zoom, y: my - ((my - v.y) * zoom) / v.zoom };
    });
  };
  const zoomToRect = (r: Rect) => {
    const st = stageRef.current; if (!st) return;
    const w = Math.max(4, r[2] - r[0]); const h = Math.max(4, r[3] - r[1]);
    autoFit.current = false;
    const zoom = Math.min(40, Math.min((st.clientWidth - 40) / w, (st.clientHeight - 40) / h));
    setView({ zoom, x: st.clientWidth / 2 - ((r[0] + r[2]) / 2) * zoom, y: st.clientHeight / 2 - ((r[1] + r[3]) / 2) * zoom });
  };
  // Keep the active search hit in view.
  useEffect(() => {
    const h = props.hits[props.activeHit]; const st = stageRef.current;
    if (!h || !st) return;
    const v = viewRef.current;
    const sx = h.x * v.zoom + v.x; const sy = h.y * v.zoom + v.y;
    if (sx < 40 || sy < 40 || sx > st.clientWidth - 40 || sy > st.clientHeight - 40 || v.zoom < 1) {
      autoFit.current = false;
      const zoom = Math.max(v.zoom, 1.5);
      setView({ zoom, x: st.clientWidth / 2 - (h.x + h.w / 2) * zoom, y: st.clientHeight / 2 - (h.y + h.h / 2) * zoom });
    }
  }, [props.hits, props.activeHit]);

  // Wheel zoom must be a non-passive listener to stop page scrolling.
  useEffect(() => {
    const st = stageRef.current; if (!st) return;
    const onWheel = (e: WheelEvent) => {
      e.preventDefault();
      const r = st.getBoundingClientRect();
      if (e.ctrlKey || Math.abs(e.deltaY) >= Math.abs(e.deltaX)) {
        const f = Math.exp(-e.deltaY * (e.deltaMode === 1 ? 0.05 : 0.0018));
        zoomAround(f, e.clientX - r.left, e.clientY - r.top);
      } else { autoFit.current = false; setView((v) => ({ ...v, x: v.x - e.deltaX })); }
    };
    st.addEventListener('wheel', onWheel, { passive: false });
    return () => st.removeEventListener('wheel', onWheel);
  }, []);

  // Track held keys used as drawing modifiers (Space = pan, A = arc point).
  useEffect(() => {
    const down = (e: KeyboardEvent) => {
      if ((e.target as HTMLElement)?.closest?.('input, textarea, select, [contenteditable="true"]')) return;
      if (e.key === ' ') { keys.current.space = true; if (props.active) e.preventDefault(); }
      if (e.key.toLowerCase() === 'a' && !e.ctrlKey && !e.metaKey) keys.current.a = true;
    };
    const up = (e: KeyboardEvent) => {
      if (e.key === ' ') keys.current.space = false;
      if (e.key.toLowerCase() === 'a') keys.current.a = false;
    };
    const blur = () => { keys.current = { space: false, a: false }; };
    window.addEventListener('keydown', down); window.addEventListener('keyup', up); window.addEventListener('blur', blur);
    return () => { window.removeEventListener('keydown', down); window.removeEventListener('keyup', up); window.removeEventListener('blur', blur); };
  }, [props.active]);

  // Leaving a tool clears its draft.
  useEffect(() => { setDraft([]); setArcMid(null); setBox(null); }, [tool]);

  // ---------- geometry helpers ----------
  const toPage = (e: { clientX: number; clientY: number }): Pt => {
    const r = stageRef.current!.getBoundingClientRect(); const v = viewRef.current;
    return { x: (e.clientX - r.left - v.x) / v.zoom, y: (e.clientY - r.top - v.y) / v.zoom };
  };
  const snapPoints = useMemo(() => {
    const verts: Pt[] = []; const mids: Pt[] = []; const segs: [Pt, Pt][] = [];
    for (const m of visibleMarks) {
      const kind = condById.get(m.condition_id)!.kind;
      const rings = kind === 'area' ? [[...m.points, m.points[0]], ...(m.holes ?? []).map((h) => [...h, h[0]])] : [m.points];
      for (const ring of rings) {
        ring.forEach((p, i) => {
          if (!(kind === 'area' && i === ring.length - 1)) verts.push(p);
          if (i > 0) { mids.push({ x: (ring[i - 1].x + p.x) / 2, y: (ring[i - 1].y + p.y) / 2 }); segs.push([ring[i - 1], p]); }
        });
      }
    }
    for (const a of anns) if (a.kind === 'dimension') verts.push(...a.points);
    return { verts, mids, segs };
  }, [visibleMarks, anns, condById]);

  /** Applies ortho lock (Shift or the Ortho toggle) and snapping (unless Alt) to a raw page point. */
  const adjust = (raw: Pt, e: { shiftKey: boolean; altKey: boolean }, from: Pt | null) => {
    if (from && (e.shiftKey || ortho)) return { p: orthoLock(raw, from), snapped: null };
    if (snap && !e.altKey) {
      const tol = 9 / viewRef.current.zoom;
      const near = (list: Pt[]) => { let best: Pt | null = null; let bd = tol; for (const v of list) { const d = dist(v, raw); if (d < bd) { bd = d; best = v; } } return best; };
      const v = near(draft.length > 2 ? [...snapPoints.verts, draft[0]] : snapPoints.verts);
      if (v) return { p: v, snapped: 'vertex' as const };
      const m = near(snapPoints.mids);
      if (m) return { p: m, snapped: 'mid' as const };
      let best: Pt | null = null; let bd = tol * 0.7;
      for (const [a, b] of snapPoints.segs) { const r = projectOnSegment(raw, a, b); if (r.d < bd) { bd = r.d; best = r.q; } }
      if (best) return { p: best, snapped: 'edge' as const };
    }
    return { p: raw, snapped: null };
  };

  /** Every mark under the pointer, most likely meant first. Pass 1: count markers, lines and area edges
   *  (topmost first). Pass 2: area interiors, smallest first. Without the two passes a large area (a roof)
   *  swallowed every click inside it, so counts and lines on top of it could not be picked or moved. */
  const hitMarks = (p: Pt): Measurement[] => {
    const tol = 6 / viewRef.current.zoom;
    const out: Measurement[] = []; const seen = new Set<number>();
    for (let i = visibleMarks.length - 1; i >= 0; i--) {
      const m = visibleMarks[i]; const c = condById.get(m.condition_id)!;
      const hit = c.kind === 'count'
        ? dist(p, m.points[0]) <= tol + (7 * (c.marker_size || 1)) / viewRef.current.zoom
        : nearestOnPath(p, m.points, c.kind === 'area').d <= tol;
      if (hit) { out.push(m); seen.add(m.id); }
    }
    const inside: { m: Measurement; a: number }[] = [];
    for (const m of visibleMarks) {
      const c = condById.get(m.condition_id)!;
      if (seen.has(m.id) || c.kind !== 'area' || !inPoly(p, m.points) || (m.holes ?? []).some((h) => inPoly(p, h))) continue;
      const a = Math.abs(m.points.reduce((s, q, j) => { const r = m.points[(j + 1) % m.points.length]; return s + q.x * r.y - r.x * q.y; }, 0));
      inside.push({ m, a });
    }
    inside.sort((x, y) => x.a - y.a);
    return [...out, ...inside.map((x) => x.m)];
  };
  const hitMark = (p: Pt): Measurement | null => hitMarks(p)[0] ?? null;
  const hitAnn = (p: Pt): Annotation | null => {
    const z = viewRef.current.zoom; const tol = 6 / z;
    for (let i = anns.length - 1; i >= 0; i--) {
      const a = anns[i];
      if (a.kind === 'highlight') {
        if (a.style.line ? segDist(p, a.points[0], a.points[1]) <= tol + 6 / z : inRect(p, [a.points[0].x, a.points[0].y, a.points[1].x, a.points[1].y])) return a;
      } else if (a.kind === 'dimension') { if (segDist(p, a.points[0], a.points[1]) <= tol) return a; }
      else if (isMarkupKind(a.kind)) { if (hitMarkup(a, p, tol)) return a; }
      else {
        const anchor = a.kind === 'callout' ? a.points[1] : a.points[0];
        const b = annBox(a);
        if (inRect(p, [b.x, b.y, b.x + b.w, b.y + b.h])) return a;
        if (a.kind === 'callout' && segDist(p, a.points[0], anchor) <= tol) return a;
      }
    }
    return null;
  };
  /** Markups are picked on their outline (or anywhere inside when filled) and on their text label, so marks inside stay clickable. */
  const hitMarkup = (a: Annotation, p: Pt, tol: number) => {
    const pts = a.points; const w = (a.style.width ?? 2) / viewRef.current.zoom;
    if (a.text) {
      const fs = Math.max(a.style.fontSize ?? 12, 11 / viewRef.current.zoom); const at = markupLabelAt(a.kind as MarkupKind, pts); const lw = a.text.length * fs * 0.62 + fs;
      if (inRect(p, [at.x, at.y - fs * 1.5, at.x + lw, at.y])) return true;
    }
    if (pts.length < 2) return false;
    switch (a.kind) {
      case 'arrow': return segDist(p, pts[0], pts[1]) <= tol + w;
      case 'box': { const r = rectPts(pts[0], pts[1]); return (a.style.fill && inPoly(p, r)) || nearestOnPath(p, r, true).d <= tol + w; }
      case 'ellipse': { const h = ellipseHit(p, pts[0], pts[1]); return (a.style.fill && h.inside) || h.d <= tol + w; }
      case 'cloud': return (a.style.fill && inPoly(p, pts)) || nearestOnPath(p, pts, true).d <= tol + w + cloudBump(pts) * 0.5;
      default: return false;
    }
  };
  /** A space is picked by its name chip or its outline (its inside stays free for box-selecting the marks in it). */
  const hitSpaceChip = (p: Pt): Space | null => {
    const z = viewRef.current.zoom;
    for (let i = shownSpaces.length - 1; i >= 0; i--) {
      const sp = shownSpaces[i]; const b = bbox(sp.points);
      const x = b.x0 + 4 / z; const y = b.y0 + 4 / z;
      if (inRect(p, [x, y, x + chipW(sp.name || 'Unnamed space') / z, y + CHIP_H / z])) return sp;
    }
    return null;
  };
  const hitSpace = (p: Pt): Space | null => {
    const z = viewRef.current.zoom; const tol = 6 / z;
    const chip = hitSpaceChip(p); if (chip) return chip;
    for (let i = shownSpaces.length - 1; i >= 0; i--) if (nearestOnPath(p, shownSpaces[i].points, true).d <= tol) return shownSpaces[i];
    return null;
  };
  /** Approximate text box of a text / callout / note annotation in page units. */
  const annBox = (a: Annotation) => {
    const fs = a.style.fontSize ?? 12;
    const lines = (a.text || ' ').split('\n');
    const w = Math.max(...lines.map((l) => l.length)) * fs * 0.62 + fs;
    const h = lines.length * fs * 1.25 + fs * 0.5;
    const at = a.kind === 'callout' ? a.points[1] : a.points[0];
    if (a.kind === 'note') {
      const s = 18 / viewRef.current.zoom;
      return a.style.expanded ? { x: at.x, y: at.y, w: Math.max(w, s), h: h + s } : { x: at.x, y: at.y, w: s, h: s };
    }
    return { x: at.x, y: at.y - fs * 0.25, w, h };
  };

  // ---------- creating marks ----------
  const needLabel = (kinds: Condition['kind'][]): Condition | null => {
    if (!activeLabel) { props.onError('Pick a label in Subjects & labels first (or create one).'); return null; }
    if (!kinds.includes(activeLabel.kind)) {
      const an = (k: string) => (/^[aeiou]/.test(k) ? `an ${k}` : `a ${k}`);
      props.onError(`"${activeLabel.name}" is ${an(activeLabel.kind)} label. Pick ${an(kinds.join(' or '))} label for this tool.`);
      return null;
    }
    return activeLabel;
  };
  const createMark = async (points: Pt[], holes: Pt[][] = []) => {
    const c = needLabel(tool === 'count' ? ['count'] : tool === 'rectangle' ? ['area', 'linear'] : [activeLabel?.kind ?? 'area']);
    if (!c) return;
    if (c.kind !== 'count' && !scaleFor(points[0])) { props.onError('This sheet has no scale yet. Set the scale first (scale button in the top bar).'); return; }
    await send({
      measurements: { create: [{ drawing_id: drawing.id, page, condition_id: c.id, points, holes, multiplier: 1, deduct: deduct && c.kind !== 'count' ? 1 : 0, tag_id: activeTagId }] },
      action: 'draw', summary: `${deduct && c.kind !== 'count' ? 'Deduct' : 'Drew'} ${c.subject ? `${c.subject} / ` : ''}${c.name}`,
    });
  };
  const applyCutout = async (pts: Pt[]) => {
    const c = centroid(pts);
    const areas = visibleMarks.filter((m) => condById.get(m.condition_id)!.kind === 'area' && !m.deduct && inPoly(c, m.points));
    const target = areas.find((m) => selected.has(m.id)) ?? areas[areas.length - 1];
    if (!target) { props.onError('Draw the cutout inside an area mark.'); return; }
    await send({ measurements: { update: [{ id: target.id, holes: [...(target.holes ?? []), pts] }] }, action: 'cutout', summary: `Cut a hole out of ${condById.get(target.condition_id)!.name}` });
    setSelected(new Set([target.id]));
  };
  const createAnn = async (a: Partial<Annotation>) => {
    const res = await send({ annotations: { create: [{ drawing_id: drawing.id, page, color: ANN_COLOR[a.kind!], style: {}, text: '', ...a }] }, action: 'annotate', summary: `Added ${a.kind}` });
    return res?.annotations.created[0] ?? null;
  };

  const finishShape = async (pts: Pt[]) => {
    if (tool === 'space') { setSpaceEdit({ id: null, points: pts, name: '' }); return; }
    if (tool === 'cloud') { await createAnn({ kind: 'cloud', points: pts }); return; }
    if (tool === 'cutout') await applyCutout(pts);
    else await createMark(pts);
  };
  const finishDraft = async () => {
    if (!SHAPE_TOOLS.has(tool)) return;
    const need = tool === 'linear' ? 2 : 3;
    const pts = draft.filter((p, i) => i === 0 || dist(p, draft[i - 1]) > 2 / viewRef.current.zoom);
    setDraft([]); setArcMid(null);
    if (pts.length >= need) await finishShape(pts);
    else if (pts.length > 0) props.onError(tool === 'linear' ? 'A line needs at least two points.' : tool === 'space' ? 'A space needs at least three corners.' : 'An area needs at least three points.');
  };

  const splitAt = async (p: Pt) => {
    const m = hitMark(p);
    if (!m) { props.onError('Click on a linear mark to split it.'); return; }
    const c = condById.get(m.condition_id)!;
    if (c.kind !== 'linear') { props.onError('Split works on linear marks. Use Cutout to remove part of an area.'); return; }
    const parts = splitPolyline(m.points, p);
    if (!parts) { props.onError('Click away from the ends of the line to split it.'); return; }
    await send({
      measurements: {
        update: [{ id: m.id, points: parts[0] }],
        create: [{ drawing_id: drawing.id, page, condition_id: m.condition_id, points: parts[1], holes: [], multiplier: m.multiplier, deduct: m.deduct, tag_id: m.tag_id, name: m.name, notes: m.notes, space: m.space, fields: m.fields }],
      },
      action: 'split', summary: `Split ${c.name}`,
    });
  };

  // ---------- spaces ----------
  const commitSpace = async () => {
    const ed = spaceEditRef.current; setSpaceEdit(null);
    if (!ed) return;
    const name = ed.name.trim();
    if (ed.id === null) {
      const res = await send({
        spaces: { create: [{ drawing_id: drawing.id, page, name: name || `Space ${spaces.length + 1}`, color: SPACE_COLORS[spaces.length % SPACE_COLORS.length], points: ed.points }] },
        action: 'space', summary: `Added space "${name || `Space ${spaces.length + 1}`}"`,
      });
      const made = res?.spaces?.created[0];
      if (made) { setSelSpace(made.id); setSelected(new Set()); setSelAnn(new Set()); }
      return;
    }
    const sp = spaces.find((x) => x.id === ed.id);
    if (!sp || !name || sp.name === name) return;
    await send({ spaces: { update: [{ id: sp.id, name }] }, action: 'space', summary: `Renamed space "${sp.name}" to "${name}"` });
  };
  const renameSpace = (id: number) => { const sp = spaces.find((x) => x.id === id); if (sp) setSpaceEdit({ id, points: sp.points, name: sp.name }); };

  // ---------- selection edits ----------
  const deleteSelection = async () => {
    const m = [...selected]; const a = [...selAnn]; const sp = selSpace != null ? spaces.find((x) => x.id === selSpace) : undefined;
    if (!m.length && !a.length && !sp) return;
    const n = m.length + a.length;
    await send({
      measurements: { remove: m }, annotations: { remove: a }, spaces: { remove: sp ? [sp.id] : [] }, action: 'delete',
      summary: sp && !n ? `Deleted space "${sp.name}"` : `Deleted ${n + (sp ? 1 : 0)} item${n + (sp ? 1 : 0) === 1 ? '' : 's'}`,
    });
    setSelected(new Set()); setSelAnn(new Set()); setSelSpace(null);
  };
  const updateSelected = async (fields: Partial<Measurement>, action: string, summary: string) => {
    if (!selRows.length) return;
    await send({ measurements: { update: selRows.map((m) => ({ id: m.id, ...fields })) }, action, summary });
  };
  const copy = (): Clip | null => {
    const d = dataRef.current; if (!d) return null;
    const marks = d.measurements.filter((m) => selected.has(m.id)); const annotations = d.annotations.filter((a) => selAnn.has(a.id));
    return marks.length || annotations.length ? { marks, annotations } : null;
  };
  const paste = async (clip: Clip, inPlace: boolean, at?: Pt | null) => {
    const marks = clip.marks.filter((m) => condById.has(m.condition_id));
    if (!marks.length && !clip.annotations.length) { props.onError('Nothing to paste (the copied labels no longer exist).'); return; }
    let dx = inPlace ? 0 : PASTE_OFFSET; let dy = dx;
    const target = at ?? (inPlace ? null : lastPointer.current);
    if (target && !inPlace) {
      const b = bbox([...marks.flatMap((m) => m.points), ...clip.annotations.flatMap((a) => a.points)]);
      dx = target.x - b.x0; dy = target.y - b.y0;
    }
    const res = await send({
      measurements: { create: marks.map((m) => ({ drawing_id: drawing.id, page, condition_id: m.condition_id, points: translate(m.points, dx, dy), holes: (m.holes ?? []).map((h) => translate(h, dx, dy)), multiplier: m.multiplier, deduct: m.deduct, tag_id: activeTagId ?? m.tag_id, name: m.name, notes: m.notes, space: m.space, fields: m.fields })) },
      annotations: { create: clip.annotations.map((a) => ({ drawing_id: drawing.id, page, kind: a.kind, points: translate(a.points, dx, dy), text: a.text, color: a.color, style: a.style })) },
      action: 'paste', summary: `Pasted ${marks.length + clip.annotations.length} item${marks.length + clip.annotations.length === 1 ? '' : 's'}${inPlace ? ' in place' : ''}`,
    });
    if (res) { setSelected(new Set(res.measurements.created.map((m) => m.id))); setSelAnn(new Set(res.annotations.created.map((a) => a.id))); props.onTool('select'); }
  };

  useImperativeHandle(ref, () => ({
    command(action) {
      switch (action) {
        case 'escape':
          if (edit) { setEdit(null); return true; }
          if (spaceEdit) { setSpaceEdit(null); return true; }
          if (menu) { setMenu(null); return true; }
          if (arcMid) { setArcMid(null); return true; }
          if (draft.length) { setDraft([]); return true; }
          if (selected.size || selAnn.size || selSpace != null) { setSelected(new Set()); setSelAnn(new Set()); setSelSpace(null); return true; }
          if (tool !== 'select') { props.onTool('select'); return true; }
          return false;
        case 'finish': void finishDraft(); return true;
        case 'delete':
          if (draft.length) { setDraft((d) => d.slice(0, -1)); setArcMid(null); return true; }
          void deleteSelection(); return true;
        case 'selectAll': props.onTool('select'); setSelected(new Set(visibleMarks.map((m) => m.id))); setSelAnn(new Set(anns.map((a) => a.id))); return true;
        case 'nudgeLeft': return nudge(-1, 0); case 'nudgeRight': return nudge(1, 0);
        case 'nudgeUp': return nudge(0, -1); case 'nudgeDown': return nudge(0, 1);
        case 'nudgeLeftBig': return nudge(-10, 0); case 'nudgeRightBig': return nudge(10, 0);
        case 'nudgeUpBig': return nudge(0, -10); case 'nudgeDownBig': return nudge(0, 10);
        case 'fit': fit(); return true;
        case 'zoom100': zoomTo(1); return true;
        case 'zoomIn': zoomAround(1.25); return true;
        case 'zoomOut': zoomAround(1 / 1.25); return true;
        default: return false;
      }
    },
    // Only marks the user can see (not hidden by label, tag or a Hide filter) can be selected, so Delete never hits hidden marks.
    select(ids) { const vis = new Set(visibleMarks.map((m) => m.id)); setSelected(new Set(ids.filter((id) => vis.has(id)))); setSelAnn(new Set()); setSelSpace(null); },
    async updateMarks(ids, fields, action, summary) {
      const here = new Set((dataRef.current?.measurements ?? []).map((m) => m.id));
      const list = ids.filter((id) => here.has(id));
      if (list.length) await send({ measurements: { update: list.map((id) => ({ id, ...fields })) }, action, summary });
    },
    reload,
    copy,
    async cut() { const c = copy(); if (c) await deleteSelection(); return c; },
    paste: (clip, inPlace, at) => paste(clip, inPlace, at),
    fit,
    zoomBy: (f) => zoomAround(f),
    zoomTo,
    data: () => dataRef.current,
  }));
  function zoomTo(z: number) { zoomAround(z / viewRef.current.zoom); }

  // ---------- arrow-key nudge (screen pixels; a burst of presses is saved as one move) ----------
  const nudgeRef = useRef<{ dx: number; dy: number; t: ReturnType<typeof setTimeout> | null }>({ dx: 0, dy: 0, t: null });
  function nudge(sx: number, sy: number): boolean {
    if (tool !== 'select' || (!selected.size && !selAnn.size && selSpace == null) || dragRef.current) return false;
    if (!selected.size && !selAnn.size && selSpace != null) {
      const sp = spaces.find((x) => x.id === selSpace); if (!sp) return false;
      const z0 = viewRef.current.zoom;
      void send({ spaces: { update: [{ id: sp.id, points: translate(sp.points, sx / z0, sy / z0) }] }, action: 'move', summary: `Nudged space "${sp.name}"` });
      return true;
    }
    const ms = (data?.measurements ?? []).filter((m) => selected.has(m.id));
    const lockedC = ms.map((m) => condById.get(m.condition_id)).find((c) => c?.locked);
    if (lockedC) { props.onError(`"${lockedC.name}" is locked. Unlock it in Label settings to move its marks.`); return true; }
    const n = nudgeRef.current; const z = viewRef.current.zoom;
    n.dx += sx / z; n.dy += sy / z;
    setMoveDelta({ x: n.dx, y: n.dy });
    if (n.t) clearTimeout(n.t);
    const as = anns.filter((a) => selAnn.has(a.id));
    n.t = setTimeout(() => {
      const dx = n.dx; const dy = n.dy; n.dx = 0; n.dy = 0; n.t = null;
      setMoveDelta(null);
      const count = ms.length + as.length;
      void send({
        measurements: { update: ms.map((m) => ({ id: m.id, points: translate(m.points, dx, dy), holes: (m.holes ?? []).map((h) => translate(h, dx, dy)) })) },
        annotations: { update: as.map((a) => ({ id: a.id, points: translate(a.points, dx, dy) })) },
        action: 'move', summary: `Nudged ${count} item${count === 1 ? '' : 's'}`,
      });
    }, 450);
    return true;
  }

  // ---------- pointer handling ----------
  const onPointerDown = (e: React.PointerEvent) => {
    props.onActivate();
    setMenu(null);
    if (edit || spaceEdit) return;
    (e.target as Element).setPointerCapture?.(e.pointerId);
    const v = viewRef.current;
    if (e.button === 1 || e.button === 2 || tool === 'pan' || keys.current.space) {
      dragRef.current = { t: 'pan', sx: e.clientX, sy: e.clientY, vx: v.x, vy: v.y, button: e.button, moved: false };
      return;
    }
    if (e.button !== 0) return;
    const raw = toPage(e);

    if (tool === 'select') {
      // Vertex handles of a single selected mark / annotation / space come first.
      const tol = 7 / v.zoom;
      if (selSpace != null && !selected.size && !selAnn.size) {
        const sp = spaces.find((x) => x.id === selSpace);
        const i = sp ? sp.points.findIndex((q) => dist(q, raw) <= tol) : -1;
        if (sp && i >= 0) {
          if (e.ctrlKey || e.metaKey) {
            if (sp.points.length > 3) void send({ spaces: { update: [{ id: sp.id, points: sp.points.filter((_, j) => j !== i) }] }, action: 'reshape', summary: `Removed a corner from space "${sp.name}"` });
            else props.onError('A space needs at least three corners.');
            return;
          }
          dragRef.current = { t: 'svertex', id: sp.id, idx: i }; return;
        }
      }
      if (selected.size === 1 && selAnn.size === 0) {
        const m = selRows[0]; const c = m && condById.get(m.condition_id);
        if (m && c && c.kind !== 'count' && !c.locked) {
          const rings = [m.points, ...(m.holes ?? [])];
          for (let r = 0; r < rings.length; r++) {
            const i = rings[r].findIndex((p) => dist(p, raw) <= tol);
            if (i >= 0) {
              if (e.ctrlKey || e.metaKey) { void removeVertex(m, r, i); return; }
              dragRef.current = { t: 'vertex', id: m.id, ring: r, idx: i }; return;
            }
          }
        }
      }
      if (selAnn.size === 1 && selected.size === 0) {
        const a = anns.find((x) => selAnn.has(x.id));
        if (a && (a.kind === 'dimension' || a.kind === 'callout' || a.kind === 'highlight' || isMarkupKind(a.kind))) {
          const i = a.points.findIndex((p) => dist(p, raw) <= tol);
          if (i >= 0) { dragRef.current = { t: 'annpt', id: a.id, idx: i }; return; }
        }
      }
      // Annotations sit on top of marks, so they are hit first (a note inside a roof area stays movable).
      // A space's name chip is a deliberate target: it wins over the marks under it (click again to reach them).
      const chip = hitSpaceChip(raw);
      if (chip && !e.shiftKey && chip.id !== selSpace) { setSelected(new Set()); setSelAnn(new Set()); setSelSpace(chip.id); return; }
      const ha0 = hitAnn(raw); const under = hitMarks(raw);
      // An already-selected mark anywhere in the stack under the pointer keeps the press (to drag it or click through).
      const selUnder = under.find((m) => selected.has(m.id)) ?? null;
      const ha = selUnder && !(ha0 && selAnn.has(ha0.id)) ? null : ha0;
      const hm = ha ? null : selUnder ?? under[0] ?? null;
      const hs = hitSpace(raw);
      const stackAll: Pick[] = chip
        ? [{ space: chip.id }, ...(ha0 ? [{ ann: ha0.id }] : []), ...under.map((m) => ({ mark: m.id }))]
        : [...(ha0 ? [{ ann: ha0.id }] : []), ...under.map((m) => ({ mark: m.id })), ...(hs ? [{ space: hs.id }] : [])];
      // Pressing the selected space keeps the press (drag to move it; a plain click steps to the next item under it).
      if (hs && hs.id === selSpace && (chip || (!selUnder && !(ha0 && selAnn.has(ha0.id)))) && !e.shiftKey) {
        const next = stackAll[(stackAll.findIndex((x) => x.space === hs.id) + 1) % stackAll.length];
        dragRef.current = { t: 'smove', id: hs.id, start: raw, sx: e.clientX, sy: e.clientY, cycle: stackAll.length > 1 ? next : undefined };
        return;
      }
      if (hm || ha) {
        if (selSpace != null) setSelSpace(null);
        let ms = selected; let as = selAnn;
        if (e.shiftKey) {
          if (hm) { ms = new Set(selected); if (ms.has(hm.id)) ms.delete(hm.id); else ms.add(hm.id); setSelected(ms); }
          if (ha) { as = new Set(selAnn); if (as.has(ha.id)) as.delete(ha.id); else as.add(ha.id); setSelAnn(as); }
          return;
        }
        if ((hm && !selected.has(hm.id)) || (ha && !selAnn.has(ha.id))) {
          ms = new Set(hm ? [hm.id] : []); as = new Set(ha ? [ha.id] : []);
          setSelected(ms); setSelAnn(as);
          // The first press on a mark only selects it; moving takes a second press on the selected mark
          // (or Alt+drag). One stray drag used to shift a whole 15,000 SF roof mark.
          if (!e.altKey) return;
        }
        const lockedCond = (data?.measurements ?? []).filter((m) => ms.has(m.id)).map((m) => condById.get(m.condition_id)).find((c) => c?.locked);
        // Click-through: a second click (no drag) on the one selected item picks the next item stacked under
        // the pointer, so a wall traced over by another line or inside a roof area can still be reached.
        let cycle: Pick | undefined;
        if (ms.size + as.size === 1 && !e.altKey) {
          const stack = stackAll;
          if (stack.length > 1) {
            const cur = stack.findIndex((s) => (s.mark !== undefined && ms.has(s.mark)) || (s.ann !== undefined && as.has(s.ann)));
            if (cur >= 0) cycle = stack[(cur + 1) % stack.length];
          }
        }
        dragRef.current = { t: 'move', start: raw, sx: e.clientX, sy: e.clientY, marks: ms, anns: as, locked: lockedCond?.name ?? null, cycle };
      } else if (hs && !e.shiftKey) {
        setSelected(new Set()); setSelAnn(new Set()); setSelSpace(hs.id);
      } else {
        if (!e.shiftKey) { setSelected(new Set()); setSelAnn(new Set()); setSelSpace(null); }
        dragRef.current = { t: 'marquee', start: raw, add: e.shiftKey };
      }
      return;
    }

    const from = draft[draft.length - 1] ?? null;
    const { p } = adjust(raw, e, from);

    switch (tool) {
      case 'count': void createMark([p]); return;
      case 'split': void splitAt(raw); return;
      case 'text': case 'note':
        setEdit({ id: null, kind: tool, points: [p], text: '' }); return;
      case 'callout':
        if (!draft.length) { setDraft([p]); return; }
        setEdit({ id: null, kind: 'callout', points: [draft[0], p], text: '' }); setDraft([]); return;
      case 'dimension': case 'scale':
        if (!draft.length) { setDraft([p]); return; }
        if (tool === 'scale') { const a = draft[0]; setDraft([]); if (dist(a, p) < 2) { props.onError('Pick two points further apart.'); return; } props.onCalibrate(a, p); return; }
        void createAnn({ kind: 'dimension', points: [draft[0], p] }); setDraft([]); return;
      case 'rectangle':
        if (draft.length === 1) { const a = draft[0]; setDraft([]); void createMark(rectPts(a, p, activeLabel?.kind === 'linear')); return; }
        dragRef.current = { t: 'shape', start: p, sx: e.clientX, sy: e.clientY, line: false }; return;
      case 'arrow':
        if (!draft.length) { setDraft([p]); return; }
        if (dist(draft[0], p) < 2) return;
        void createAnn({ kind: 'arrow', points: [draft[0], p] }); setDraft([]); return;
      case 'box': case 'ellipse':
        if (draft.length === 1) { const a = draft[0]; setDraft([]); if (Math.abs(a.x - p.x) > 1 && Math.abs(a.y - p.y) > 1) void createAnn({ kind: tool, points: [a, p] }); return; }
        dragRef.current = { t: 'shape', start: p, sx: e.clientX, sy: e.clientY, line: false }; return;
      case 'highlighter': case 'viewport': case 'zoomArea':
        dragRef.current = { t: 'shape', start: tool === 'zoomArea' ? raw : p, sx: e.clientX, sy: e.clientY, line: tool === 'highlighter' && (e.ctrlKey || e.metaKey) }; return;
      default: break;
    }
    if (SHAPE_TOOLS.has(tool)) {
      if (tool !== 'cutout' && tool !== 'space' && tool !== 'cloud' && !needLabel(tool === 'area' ? ['area'] : ['linear'])) return;
      // Clicking the first point again closes an area / cutout.
      if (tool !== 'linear' && draft.length >= 3 && dist(p, draft[0]) <= 9 / v.zoom) { void finishDraft(); return; }
      if (arcMid && from) { setDraft((d) => [...d, ...arcThrough(from, arcMid, p)]); setArcMid(null); return; }
      if (keys.current.a && from) { setArcMid(p); return; }
      if (!draft.length) dragRef.current = { t: 'shape', start: p, sx: e.clientX, sy: e.clientY, line: false };
      else setDraft((d) => [...d, p]);
    }
  };

  const onPointerMove = (e: React.PointerEvent) => {
    const d = dragRef.current;
    if (d?.t === 'pan') {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 3) d.moved = true;
      autoFit.current = false;
      setView((v) => ({ ...v, x: d.vx + e.clientX - d.sx, y: d.vy + e.clientY - d.sy }));
      return;
    }
    const raw = toPage(e);
    lastPointer.current = raw;
    if (d?.t === 'move') {
      // 6 screen px before anything moves, so a click with a slight hand wobble stays a click.
      if (d.locked || Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= 6) return;
      setMoveDelta({ x: raw.x - d.start.x, y: raw.y - d.start.y });
      return;
    }
    if (d?.t === 'smove') {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= 6) return;
      const sp = spaces.find((x) => x.id === d.id);
      if (sp) setSpaceDrag({ id: sp.id, pts: translate(sp.points, raw.x - d.start.x, raw.y - d.start.y) });
      return;
    }
    if (d?.t === 'svertex') {
      const sp = spaces.find((x) => x.id === d.id);
      if (sp) { const q = adjust(raw, e, null).p; setSpaceDrag({ id: sp.id, pts: sp.points.map((p0, i) => (i === d.idx ? q : p0)) }); }
      return;
    }
    if (d?.t === 'vertex') {
      const m = selRows[0]; const ring = d.ring === 0 ? m?.points : m?.holes?.[d.ring - 1];
      const prev = ring ? ring[(d.idx - 1 + ring.length) % ring.length] : null;
      setVertexDrag({ id: d.id, ring: d.ring, idx: d.idx, p: adjust(raw, e, e.shiftKey ? prev : null).p });
      return;
    }
    if (d?.t === 'annpt') { setAnnDrag({ id: d.id, idx: d.idx, p: adjust(raw, e, null).p }); return; }
    if (d?.t === 'marquee') { setBox({ a: d.start, b: raw, kind: 'marquee', line: false }); return; }
    if (d?.t === 'shape') {
      if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 5) {
        const end = d.line ? orthoLock(raw, d.start) : tool === 'zoomArea' ? raw : adjust(raw, { shiftKey: false, altKey: e.altKey }, null).p;
        setBox({ a: d.start, b: end, kind: 'shape', line: d.line });
      }
      return;
    }
    if (DRAW_TOOLS.has(tool)) setHover(adjust(raw, e, draft[draft.length - 1] ?? null));
    else if (hover) setHover(null);
  };

  /** Click-through: selects the next item stacked under the pointer and says which one it is. */
  const pickNext = (c: Pick) => {
    setSelected(new Set(c.mark !== undefined ? [c.mark] : [])); setSelAnn(new Set(c.ann !== undefined ? [c.ann] : [])); setSelSpace(c.space ?? null);
    const m = c.mark !== undefined ? (data?.measurements ?? []).find((x) => x.id === c.mark) : undefined;
    const sp = c.space !== undefined ? spaces.find((x) => x.id === c.space) : undefined;
    const name = m ? condById.get(m.condition_id)?.name ?? 'mark' : sp ? `space "${sp.name}"` : 'annotation';
    props.onNotice?.(`Selected ${name} (stacked under the pointer). Click again for the next one.`);
  };
  const onPointerUp = (e: React.PointerEvent) => {
    const d = dragRef.current;
    dragRef.current = null;
    if (!d) return;
    if (d.t === 'pan') {
      if (d.button === 2 && !d.moved) setMenu({ x: e.clientX, y: e.clientY, at: toPage(e) });
      return;
    }
    if (d.t === 'move') {
      const delta = moveDelta; setMoveDelta(null);
      if (d.locked && !(d.cycle && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= 6)) {
        if (Math.hypot(e.clientX - d.sx, e.clientY - d.sy) > 6) props.onError(`"${d.locked}" is locked. Unlock it in Label settings to move its marks.`);
        return;
      }
      if (!delta) {
        if (d.cycle && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= 6) pickNext(d.cycle);
        return;
      }
      const ms = (data?.measurements ?? []).filter((m) => d.marks.has(m.id));
      const as = anns.filter((a) => d.anns.has(a.id));
      const n = ms.length + as.length;
      const what = ms.length === 1 && !as.length ? condById.get(ms[0].condition_id)?.name ?? 'mark' : `${n} item${n === 1 ? '' : 's'}`;
      void send({
        measurements: { update: ms.map((m) => ({ id: m.id, points: translate(m.points, delta.x, delta.y), holes: (m.holes ?? []).map((h) => translate(h, delta.x, delta.y)) })) },
        annotations: { update: as.map((a) => ({ id: a.id, points: translate(a.points, delta.x, delta.y) })) },
        action: 'move', summary: `Moved ${n} item${n === 1 ? '' : 's'}`,
      }).then((r) => { if (r) props.onNotice?.(`Moved ${what}. Ctrl+Z to undo.`); });
      return;
    }
    if (d.t === 'smove' || d.t === 'svertex') {
      const sd = spaceDrag; setSpaceDrag(null);
      const sp = spaces.find((x) => x.id === d.id);
      if (!sd || !sp) { if (d.t === 'smove' && d.cycle && Math.hypot(e.clientX - d.sx, e.clientY - d.sy) <= 6) pickNext(d.cycle); return; }
      void send({ spaces: { update: [{ id: sp.id, points: sd.pts }] }, action: d.t === 'smove' ? 'move' : 'reshape', summary: `${d.t === 'smove' ? 'Moved' : 'Reshaped'} space "${sp.name}"` })
        .then((r) => { if (r && d.t === 'smove') props.onNotice?.(`Moved space "${sp.name}". Ctrl+Z to undo.`); });
      return;
    }
    if (d.t === 'vertex') {
      const vd = vertexDrag; setVertexDrag(null);
      const m = selRows[0];
      if (!vd || !m) return;
      const points = vd.ring === 0 ? m.points.map((p, i) => (i === vd.idx ? vd.p : p)) : m.points;
      const holes = (m.holes ?? []).map((h, r) => (r + 1 === vd.ring ? h.map((p, i) => (i === vd.idx ? vd.p : p)) : h));
      void send({ measurements: { update: [{ id: m.id, points, holes }] }, action: 'reshape', summary: `Moved a point of ${condById.get(m.condition_id)?.name ?? 'a mark'}` });
      return;
    }
    if (d.t === 'annpt') {
      const ad = annDrag; setAnnDrag(null);
      const a = anns.find((x) => x.id === d.id);
      if (!ad || !a) return;
      void send({ annotations: { update: [{ id: a.id, points: a.points.map((p, i) => (i === ad.idx ? ad.p : p)) }] }, action: 'reshape', summary: `Adjusted ${a.kind}` });
      return;
    }
    const b = box; setBox(null);
    if (d.t === 'marquee') {
      if (!b) return;
      const r = normRect(b.a, b.b);
      // Left-to-right box selects marks fully inside; right-to-left selects anything it touches.
      const crossing = b.b.x < b.a.x;
      const pick = (pts: Pt[]) => (crossing ? pts.some((p) => inRect(p, r)) : pts.every((p) => inRect(p, r)));
      const hm = visibleMarks.filter((m) => pick(m.points)).map((m) => m.id);
      const ha = anns.filter((a) => pick(a.points)).map((a) => a.id);
      setSelected((s) => new Set([...(d.add ? s : []), ...hm]));
      setSelAnn((s) => new Set([...(d.add ? s : []), ...ha]));
      return;
    }
    // Shape drag (rectangle quick-draw, highlighter, viewport, zoom area) or a plain click that starts a polygon.
    if (!b) {
      if (SHAPE_TOOLS.has(tool)) setDraft([d.start]);
      else if (tool === 'rectangle' || BOX_TOOLS.has(tool)) setDraft([d.start]);
      return;
    }
    const r = normRect(b.a, b.b);
    switch (tool) {
      case 'zoomArea': zoomToRect(r); return;
      case 'viewport': props.onViewportDrawn(r); return;
      case 'highlighter': void createAnn({ kind: 'highlight', points: [b.a, b.b], style: { line: b.line } }); return;
      case 'rectangle': void createMark(rectPts(b.a, b.b, activeLabel?.kind === 'linear')); return;
      case 'box': case 'ellipse': void createAnn({ kind: tool, points: [b.a, b.b] }); return;
      default: void finishShape(rectPts(b.a, b.b, tool === 'linear'));
    }
  };

  const onDoubleClick = (e: React.MouseEvent) => {
    if (SHAPE_TOOLS.has(tool)) { void finishDraft(); return; }
    if (tool !== 'select') return;
    const raw = toPage(e);
    const a = hitAnn(raw);
    if (a && (a.kind === 'text' || a.kind === 'callout' || a.kind === 'note')) { setEdit({ id: a.id, kind: a.kind, points: a.points, text: a.text }); return; }
    if (a && isMarkupKind(a.kind)) { setSelAnn(new Set([a.id])); setEdit({ id: a.id, kind: a.kind, points: a.points, text: a.text }); return; }
    const hs = hitSpace(raw);
    if (hs && (hs.id === selSpace || !hitMark(raw))) { setSelSpace(hs.id); renameSpace(hs.id); return; }
    // Double-click on an edge of the selected mark inserts a point there.
    const m = selRows.length === 1 ? selRows[0] : null; const c = m && condById.get(m.condition_id);
    if (m && c && c.kind !== 'count') {
      const n = nearestOnPath(raw, m.points, c.kind === 'area');
      if (n.d <= 7 / viewRef.current.zoom) {
        if (c.locked) { props.onError(`"${c.name}" is locked. Unlock it in Label settings to reshape its marks.`); return; }
        const points = [...m.points.slice(0, n.seg + 1), n.q, ...m.points.slice(n.seg + 1)];
        void send({ measurements: { update: [{ id: m.id, points }] }, action: 'reshape', summary: `Added a point to ${c.name}` });
      }
    }
  };
  const removeVertex = async (m: Measurement, ring: number, idx: number) => {
    const c = condById.get(m.condition_id)!;
    const pts = ring === 0 ? m.points : m.holes[ring - 1];
    if (pts.length <= (c.kind === 'area' || ring > 0 ? 3 : 2)) { props.onError('A mark needs at least ' + (c.kind === 'linear' ? 'two' : 'three') + ' points.'); return; }
    const next = pts.filter((_, i) => i !== idx);
    await send({ measurements: { update: [{ id: m.id, points: ring === 0 ? next : m.points, holes: ring === 0 ? m.holes : m.holes.map((h, r) => (r + 1 === ring ? next : h)) }] }, action: 'reshape', summary: `Removed a point from ${c.name}` });
  };

  /** Colour (any annotation) and line / fill / arrow style (markups) of the selected annotations, as one undoable step. */
  const styleAnns = (p: { color?: string } & Annotation['style'], what: string) => {
    const { color, ...st } = p;
    const list = selAnnRows.filter((a) => color !== undefined || isMarkupKind(a.kind));
    if (!list.length) return;
    void send({
      annotations: { update: list.map((a) => ({ id: a.id, ...(color !== undefined ? { color } : {}), ...(Object.keys(st).length ? { style_merge: st } : {}) })) },
      action: 'style', summary: `${what} ${list.length === 1 ? `${/^[aeiou]/.test(list[0].kind) ? 'an' : 'a'} ${list[0].kind}` : `${list.length} markups`}`,
    });
  };

  const commitEdit = async () => {
    const ed = edit; setEdit(null);
    if (!ed) return;
    const text = ed.text.trim();
    if (ed.id === null) { if (text) await createAnn({ kind: ed.kind, points: ed.points, text, style: ed.kind === 'note' ? { expanded: true } : {} }); return; }
    const a = anns.find((x) => x.id === ed.id);
    if (!a || a.text === ed.text) return;
    if (!text && !isMarkupKind(a.kind)) await send({ annotations: { remove: [a.id] }, action: 'delete', summary: `Deleted ${a.kind}` });
    else if (isMarkupKind(a.kind)) await send({ annotations: { update: [{ id: a.id, text }] }, action: 'edit', summary: text ? `Labelled ${a.kind} "${text}"` : `Removed the label of ${/^[aeiou]/.test(a.kind) ? 'an' : 'a'} ${a.kind}` });
    else await send({ annotations: { update: [{ id: a.id, text: ed.text }] }, action: 'edit', summary: `Edited ${a.kind}` });
  };

  // ---------- rendering ----------
  const z = view.zoom;
  const px = (n: number) => n / z;   // screen pixels → page units
  const draftKind = tool === 'linear' ? 'linear' : tool === 'area' || tool === 'cutout' || tool === 'space' || tool === 'cloud' ? 'area' : null;
  const draftW = tool === 'cutout' || tool === 'scale' || tool === 'dimension' || tool === 'space' || isMarkupKind(tool) ? 2 : activeLabel?.line_width || 3;
  const draftColor = isMarkupKind(tool) ? ANN_COLOR[tool] : tool === 'space' ? SPACE_DRAFT : tool === 'cutout' ? '#dc2626' : tool === 'scale' ? '#f59e0b' : tool === 'dimension' ? ANN_COLOR.dimension : activeLabel?.color ?? '#0f766e';
  const preview: Pt[] = useMemo(() => {
    if (!draft.length) return [];
    const last = draft[draft.length - 1];
    if (!hover) return draft;
    if (arcMid) return [...draft, ...arcThrough(last, arcMid, hover.p)];
    return [...draft, hover.p];
  }, [draft, hover, arcMid]);

  const liveReadout = (() => {
    if (!preview.length || !hover) return null;
    const s = scaleFor(preview[0]);
    if (!s) return 'No scale';
    if (tool === 'scale') return `${num(dist(preview[0], hover.p), 1)} pt`;
    const seg = scaledDist(preview[preview.length - 2] ?? preview[0], hover.p, s);
    const fl = props.paint?.len ?? fmtFeet;
    if (draftKind === 'area' && preview.length >= 3) return `${fl(seg)} · ${props.paint ? props.paint.area(markValue('area', preview, [], s)) : `${num(markValue('area', preview, [], s), 1)} SF`}`;
    return `${fl(seg)} · total ${fl(scaledLen(preview, s))}`;
  })();

  const legendRows = useMemo(() => {
    const by = new Map<number, number>();
    for (const m of visibleMarks) by.set(m.condition_id, (by.get(m.condition_id) ?? 0) + signedQty(m));
    return [...by.entries()].map(([id, q]) => ({ c: condById.get(id)!, q })).sort((a, b) => a.c.name.localeCompare(b.c.name));
  }, [visibleMarks, condById]);

  const selTotal = (() => {
    const units = new Set(selRows.map((m) => condById.get(m.condition_id)?.unit));
    if (units.size !== 1) return null;
    const u = [...units][0]!;
    return `${num(selRows.reduce((t, m) => t + signedQty(m), 0), u === 'EA' ? 0 : 1)} ${u}`;
  })();
  const selKind = (() => { const k = new Set(selRows.map((m) => condById.get(m.condition_id)?.kind)); return k.size === 1 ? [...k][0] : null; })();

  const selSpaceInfo = (() => {
    const sp = selSpace != null ? spaces.find((x) => x.id === selSpace) : undefined;
    if (!sp) return null;
    const chain = spacesAt(markAnchor('area', sp.points) ?? sp.points[0], spaces.filter((x) => x.id === sp.id || polyArea(x.points) > polyArea(sp.points)));
    const path = spacePathOf(chain.some((x) => x.id === sp.id) ? chain : [...chain, sp]);
    const sc = scaleFor(sp.points[0]);
    const n = visibleMarks.filter((m) => { const k = condById.get(m.condition_id)?.kind; const a = k ? markAnchor(k, m.points) : null; return a ? inPoly(a, sp.points) : false; }).length;
    return { sp, path, sf: sc ? markValue('area', sp.points, [], sc) : null, n };
  })();
  const selMarkSpace = (() => {
    if (selRows.length !== 1) return null;
    const m = selRows[0]; const k = condById.get(m.condition_id)?.kind;
    return (m.space || '').trim() || (k ? spaceOf(m, k) : '') || null;
  })();

  const cursor = keys.current.space || dragRef.current?.t === 'pan' ? 'grabbing' : tool === 'pan' ? 'grab' : tool === 'select' ? 'default' : tool === 'zoomArea' ? 'zoom-in' : 'crosshair';
  const editAt = edit ? (isMarkupKind(edit.kind) ? (() => { const q = markupLabelAt(edit.kind as MarkupKind, edit.points); return { x: q.x, y: q.y - 22 / z }; })() : edit.kind === 'callout' ? edit.points[1] : edit.points[0]) : null;

  return (
    <div className={`cv-stage${props.active ? ' active' : ''}`} ref={stageRef} style={{ cursor }}
      onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp}
      onPointerLeave={() => setHover(null)} onDoubleClick={onDoubleClick} onContextMenu={(e) => e.preventDefault()}>
      <div className="cv-world" style={{ transform: `translate(${view.x}px, ${view.y}px) scale(${z})` }}>
        {handle && (
          <div className="cv-paper" style={{ width: handle.width, height: handle.height }}>
            <canvas ref={baseRef} style={{ width: handle.width, height: handle.height, visibility: compareImg ? 'hidden' : 'visible' }} />
            {detail && !compareImg && (
              <DetailCanvas c={detail.url} style={{ left: detail.r.x, top: detail.r.y, width: detail.r.w, height: detail.r.h }} />
            )}
            {compareImg && props.compare && (
              <>
                <img src={compareImg.a} alt="" className="cv-cmp" style={{ width: handle.width, height: handle.height }} />
                <img src={compareImg.b} alt="" className="cv-cmp multiply" style={{ left: props.compare.dx, top: props.compare.dy, width: compareImg.bw, height: compareImg.bh }} />
              </>
            )}
          </div>
        )}
      </div>

      {/* Marks are drawn in screen space (pan/zoom applied as an SVG transform) so the browser redraws the vectors
          at every zoom; inside the CSS-scaled layer they were rasterised once and stretched, which looked blurry. */}
      {handle && (
        <svg className="cv-svg" width="100%" height="100%" shapeRendering="geometricPrecision">
          <g transform={`translate(${view.x} ${view.y}) scale(${z})`}>
              {(data?.viewports ?? []).map((v) => (
                <g key={`vp${v.id}`} className="cv-vp">
                  <rect x={v.rect[0]} y={v.rect[1]} width={v.rect[2] - v.rect[0]} height={v.rect[3] - v.rect[1]} vectorEffect="non-scaling-stroke" />
                  <text x={v.rect[0] + px(4)} y={v.rect[1] + px(13)} fontSize={px(11)}>{v.label || 'Viewport'}</text>
                </g>
              ))}
              {props.hits.map((h, i) => (
                <rect key={`h${i}`} className={`cv-hit${i === props.activeHit ? ' on' : ''}`} x={h.x - 1} y={h.y - 1} width={h.w + 2} height={h.h + 2} />
              ))}
              {shownSpaces.map((sp) => {
                const pts = spaceDrag?.id === sp.id ? spaceDrag.pts : sp.points;
                const on = selSpace === sp.id; const b = bbox(pts); const label = sp.name || 'Unnamed space';
                return (
                  <g key={`sp${sp.id}`} className={`cv-space${on ? ' on' : ''}`}>
                    <path d={pathD(pts)} fill={sp.color} fillOpacity={on ? 0.1 : 0.05} stroke={sp.color} strokeWidth={on ? 2.5 : 1.5}
                      strokeDasharray="9 5" vectorEffect="non-scaling-stroke" />
                    <rect x={b.x0 + px(4)} y={b.y0 + px(4)} width={px(chipW(label))} height={px(CHIP_H)} rx={px(4)} fill={sp.color} fillOpacity={on ? 1 : 0.85} />
                    <text x={b.x0 + px(11)} y={b.y0 + px(4 + 12.5)} fontSize={px(11)} className="cv-space-name">{label}</text>
                    {on && pts.map((q, i) => <rect key={i} x={q.x - px(4)} y={q.y - px(4)} width={px(8)} height={px(8)} className="cv-space-handle" stroke={sp.color} vectorEffect="non-scaling-stroke" />)}
                  </g>
                );
              })}
              <MarksLayer marks={visibleMarks} condById={condById} zoom={z} selected={selected} moveDelta={moveDelta} vertexDrag={vertexDrag}
                labels={labels} pageScale={pageScale} vpScales={vpScales} paint={props.paint} />
              <AnnotationsLayer anns={anns} zoom={z} selected={selAnn} moveDelta={moveDelta} annDrag={annDrag} editingId={edit?.id ?? null}
                scaleFor={scaleFor} fmtLen={props.paint?.len} />
              {preview.length > 0 && (
                <>
                  {/* Fill preview, the committed run (solid, at the label's width) and the rubber band to the cursor (dashed). */}
                  {draftKind === 'area' && preview.length >= 3 && <path d={pathD(preview, true)} fill={draftColor} fillOpacity={tool === 'space' ? 0.08 : activeLabel?.fill_opacity ?? 0.2} stroke="none" />}
                  {draft.length >= 2 && <path d={pathD(draft, false)} fill="none" stroke={draftColor} strokeOpacity={0.9} strokeWidth={draftW}
                    strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />}
                  {preview.length > draft.length && draft.length > 0 && !BOX_TOOLS.has(tool) && (
                    <path d={pathD(draftKind === 'area' && preview.length >= 3 ? [draft[draft.length - 1], preview[preview.length - 1], draft[0]] : [draft[draft.length - 1], preview[preview.length - 1]], false)}
                      className="cv-draft" stroke={draftColor} strokeWidth={Math.max(2, draftW - 1)} fill="none" vectorEffect="non-scaling-stroke" />
                  )}
                  {BOX_TOOLS.has(tool) && draft.length === 1 && hover && (
                    <path d={pathD(tool === 'ellipse' ? ellipseOutline(draft[0], hover.p) : rectPts(draft[0], hover.p))} className="cv-box" stroke={draftColor} fill={draftColor} vectorEffect="non-scaling-stroke" />
                  )}
                  {tool === 'arrow' && draft.length === 1 && hover && (
                    <path d={pathD(arrowHead(draft[0], hover.p, px(14)))} fill={draftColor} stroke="none" />
                  )}
                  {draft.map((p, i) => <circle key={i} cx={p.x} cy={p.y} r={px(3.5)} className="cv-vertex" vectorEffect="non-scaling-stroke" />)}
                  {arcMid && <circle cx={arcMid.x} cy={arcMid.y} r={px(4)} className="cv-arcmid" vectorEffect="non-scaling-stroke" />}
                </>
              )}
              {box && (box.kind === 'marquee'
                ? <path d={pathD(rectPts(box.a, box.b))} className={`cv-marquee${box.b.x < box.a.x ? ' crossing' : ''}`} vectorEffect="non-scaling-stroke" />
                : box.line
                  ? <line x1={box.a.x} y1={box.a.y} x2={box.b.x} y2={box.b.y} stroke="#facc15" strokeOpacity={0.5} strokeWidth={px(14)} strokeLinecap="round" />
                  : tool === 'ellipse'
                    ? <path d={pathD(ellipseOutline(box.a, box.b))} className="cv-box" stroke={draftColor} fill={draftColor} vectorEffect="non-scaling-stroke" />
                  : <path d={pathD(rectPts(box.a, box.b))} className="cv-box" stroke={tool === 'highlighter' ? '#eab308' : tool === 'viewport' ? '#7c3aed' : tool === 'zoomArea' ? '#64748b' : draftColor}
                    fill={tool === 'highlighter' ? '#facc15' : draftColor} vectorEffect="non-scaling-stroke" />)}
              {hover?.snapped && (
                hover.snapped === 'vertex'
                  ? <rect x={hover.p.x - px(5)} y={hover.p.y - px(5)} width={px(10)} height={px(10)} className="cv-snap" vectorEffect="non-scaling-stroke" />
                  : hover.snapped === 'mid'
                    ? <path d={`M${hover.p.x} ${hover.p.y - px(6)}L${hover.p.x + px(6)} ${hover.p.y + px(5)}L${hover.p.x - px(6)} ${hover.p.y + px(5)}Z`} className="cv-snap" vectorEffect="non-scaling-stroke" />
                    : <path d={`M${hover.p.x - px(5)} ${hover.p.y - px(5)}L${hover.p.x + px(5)} ${hover.p.y + px(5)}M${hover.p.x + px(5)} ${hover.p.y - px(5)}L${hover.p.x - px(5)} ${hover.p.y + px(5)}`} className="cv-snap" vectorEffect="non-scaling-stroke" />
              )}
          </g>
        </svg>
      )}

      {!handle && <div className="cv-loading">Loading sheet…</div>}

      {liveReadout && hover && (
        <div className="cv-readout" style={{ left: hover.p.x * z + view.x + 16, top: hover.p.y * z + view.y + 16 }}>{liveReadout}</div>
      )}

      {legend && legendRows.length > 0 && (
        <div className="cv-legend" onPointerDown={(e) => e.stopPropagation()}>
          <div className="cv-legend-title">Legend</div>
          {legendRows.map(({ c, q }) => (
            <div key={c.id} className="cv-legend-row">
              {c.kind === 'count'
                ? <svg width="12" height="12" viewBox="0 0 12 12"><path d={markerPath(c.marker, 6, 6, 5)} fill={c.color} /></svg>
                : <span className="swatch" style={{ background: c.color }} />}
              <span className="cv-legend-name">{c.subject ? `${c.subject} · ` : ''}{c.name}</span>
              <span className="num">{c.unit === 'LF' ? fmtFeet(q) : num(q, c.unit === 'EA' ? 0 : 1)} {c.unit === 'LF' ? '' : c.unit}</span>
            </div>
          ))}
        </div>
      )}

      {selSpaceInfo && tool === 'select' && !spaceDrag && !selected.size && !selAnn.size && (
        <div className="cv-selbar" onPointerDown={(e) => e.stopPropagation()}>
          <span className="cv-space-dot" style={{ background: selSpaceInfo.sp.color }} />
          <b title="Space (nested spaces read outer › inner)">{selSpaceInfo.path}</b>
          {selSpaceInfo.sf != null && <span className="num">{num(selSpaceInfo.sf, 1)} SF</span>}
          <span className="muted">{selSpaceInfo.n} mark{selSpaceInfo.n === 1 ? '' : 's'} inside</span>
          <button className="btn sm" onClick={() => renameSpace(selSpaceInfo.sp.id)} title="Rename (or double-click the space)">Rename</button>
          <span className="cv-space-colors" role="radiogroup" aria-label="Space colour">
            {SPACE_COLORS.map((c) => (
              <button key={c} role="radio" aria-checked={c === selSpaceInfo.sp.color} className={`cv-space-swatch${c === selSpaceInfo.sp.color ? ' on' : ''}`} style={{ background: c }} title="Colour"
                onClick={() => { if (c !== selSpaceInfo.sp.color) void send({ spaces: { update: [{ id: selSpaceInfo.sp.id, color: c }] }, action: 'space', summary: `Recoloured space "${selSpaceInfo.sp.name}"` }); }} />
            ))}
          </span>
          <button className="btn sm danger" onClick={() => void deleteSelection()} title="Delete the space (Del); marks stay">Delete</button>
        </div>
      )}

      {(selected.size > 0 || selAnn.size > 0) && tool === 'select' && !moveDelta && (
        <div className="cv-selbar" onPointerDown={(e) => e.stopPropagation()}>
          <b>{selected.size + selAnn.size} selected</b>
          {selTotal && <span className="num">{selTotal}</span>}
          {selMarkSpace && <span className="cv-selspace" title={selRows[0]?.space ? 'Space typed on the mark' : 'Space the mark was drawn in'}>⌂ {selMarkSpace}</span>}
          {selRows.length > 0 && (
            <>
              <select value="" title="Move to another label" onChange={(e) => {
                const id = Number(e.target.value); const c = condById.get(id);
                if (c) void updateSelected({ condition_id: id }, 'relabel', `Moved ${selRows.length} mark(s) to ${c.name}`);
              }}>
                <option value="">Label…</option>
                {conditions.filter((c) => c.kind === selKind).map((c) => <option key={c.id} value={c.id}>{c.subject ? `${c.subject} / ` : ''}{c.name}</option>)}
              </select>
              <select value="" title="Set tag" onChange={(e) => {
                const v = e.target.value; if (!v) return;
                const tagId = v === 'none' ? null : Number(v);
                void updateSelected({ tag_id: tagId }, 'retag', `Tagged ${selRows.length} mark(s) ${tagId ? props.tags.find((t) => t.id === tagId)?.name : 'none'}`);
              }}>
                <option value="">Tag…</option><option value="none">No tag</option>
                {props.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
              <span className="cv-review" role="group" aria-label="Review">
                {(Object.keys(REVIEW) as Exclude<MarkStatus, ''>[]).map((k) => {
                  const on = selRows.every((m) => m.status === k);
                  return (
                    <button key={k} className={`cv-review-btn${on ? ' on' : ''}`} style={{ ['--qc' as string]: REVIEW[k].color }}
                      title={`${on ? 'Clear' : 'Mark'} ${REVIEW[k].name.toLowerCase()}: ${REVIEW[k].hint}`}
                      onClick={() => void updateSelected({ status: on ? '' : k }, 'review', `${on ? 'Cleared review on' : `Marked ${REVIEW[k].name.toLowerCase()}:`} ${selRows.length} mark${selRows.length === 1 ? '' : 's'}`)}>
                      {REVIEW[k].glyph}
                    </button>
                  );
                })}
              </span>
              <RepeatInput onApply={(n) => void updateSelected({ multiplier: n }, 'repeat', `Set ${selRows.length} mark(s) to repeat ×${n}`)} placeholder={String(selRows[0].multiplier || 1)} />
              {selKind !== 'count' && (
                <button className="btn sm" title="Toggle deduct" onClick={() => {
                  const to = selRows.some((m) => !m.deduct) ? 1 : 0;
                  void updateSelected({ deduct: to }, 'deduct', `${to ? 'Made' : 'Unmade'} ${selRows.length} deduct(s)`);
                }}>± Deduct</button>
              )}
            </>
          )}
          {selRows.length === 0 && selAnnRows.length > 0 && (
            <>
              <span className="cv-space-colors" role="radiogroup" aria-label="Colour">
                {MARKUP_COLORS.map((c) => {
                  const on = selAnnRows.every((a) => a.color.toLowerCase() === c);
                  return <button key={c} role="radio" aria-checked={on} className={`cv-space-swatch${on ? ' on' : ''}`} style={{ background: c }} title="Colour"
                    onClick={() => { if (!on) styleAnns({ color: c }, 'Recoloured'); }} />;
                })}
              </span>
              {selMarkups.length > 0 && (() => {
                const allDash = selMarkups.every((a) => a.style.dash); const fillable = selMarkups.filter((a) => a.kind !== 'arrow');
                const allFill = fillable.length > 0 && fillable.every((a) => a.style.fill); const arrows = selMarkups.filter((a) => a.kind === 'arrow');
                const allBoth = arrows.length > 0 && arrows.every((a) => a.style.both);
                return (
                  <span className="cv-mk" role="group" aria-label="Line style">
                    {[1, 2, 4].map((wd) => {
                      const on = selMarkups.every((a) => (a.style.width ?? 2) === wd);
                      return <button key={wd} className={`cv-mk-btn${on ? ' on' : ''}`} title={`Line weight ${wd}`} onClick={() => { if (!on) styleAnns({ width: wd }, 'Changed the line weight of'); }}>
                        <span className="cv-mk-line" style={{ height: wd }} /></button>;
                    })}
                    <button className={`cv-mk-btn${allDash ? ' on' : ''}`} title={allDash ? 'Solid line' : 'Dashed line'} onClick={() => styleAnns({ dash: !allDash }, allDash ? 'Made solid:' : 'Dashed')}>┄</button>
                    {fillable.length > 0 && <button className={`cv-mk-btn${allFill ? ' on' : ''}`} title={allFill ? 'Clear the inside' : 'Tint the inside'} onClick={() => styleAnns({ fill: !allFill }, allFill ? 'Cleared the fill of' : 'Filled')}>◧</button>}
                    {arrows.length > 0 && <button className={`cv-mk-btn${allBoth ? ' on' : ''}`} title={allBoth ? 'One arrowhead' : 'Arrowheads at both ends'} onClick={() => styleAnns({ both: !allBoth }, allBoth ? 'Single-headed' : 'Double-headed')}>↔</button>}
                    {selMarkups.length === 1 && selAnnRows.length === 1 && (
                      <button className="btn sm" title="Add or change the text on this markup (or double-click it)"
                        onClick={() => { const a = selMarkups[0]; setEdit({ id: a.id, kind: a.kind as MarkupKind, points: a.points, text: a.text }); }}>{selMarkups[0].text ? 'Edit label' : 'Label'}</button>
                    )}
                  </span>
                );
              })()}
            </>
          )}
          <button className="btn sm danger" onClick={() => void deleteSelection()} title="Delete (Del)">Delete</button>
        </div>
      )}

      {edit && editAt && (
        <textarea className="cv-edit" autoFocus value={edit.text} placeholder={edit.kind === 'note' ? 'Note…' : isMarkupKind(edit.kind) ? 'Label (empty for none)…' : 'Text…'}
          style={{ left: editAt.x * z + view.x, top: editAt.y * z + view.y }}
          onChange={(e) => setEdit({ ...edit, text: e.target.value })}
          onPointerDown={(e) => e.stopPropagation()}
          onKeyDown={(e) => {
            e.stopPropagation();
            if (e.key === 'Escape') setEdit(null);
            if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void commitEdit(); }
          }}
          onBlur={() => void commitEdit()} />
      )}

      {spaceEdit && (() => {
        const b = bbox(spaceEdit.points);
        const others = spaces.filter((x) => x.id !== spaceEdit.id);
        const outer = spacePathOf(spacesAt(markAnchor('area', spaceEdit.points) ?? spaceEdit.points[0], others.filter((x) => polyArea(x.points) > polyArea(spaceEdit.points))));
        return (
          <div className="cv-spaceedit" style={{ left: Math.max(8, b.x0 * z + view.x), top: Math.max(8, b.y0 * z + view.y) }} onPointerDown={(e) => e.stopPropagation()}>
            <div className="cv-spaceedit-head">{spaceEdit.id === null ? 'New space' : 'Rename space'}{outer && <span className="muted"> · inside {outer}</span>}</div>
            <input autoFocus value={spaceEdit.name} placeholder="e.g. Level 1, Unit 2B, Office 104" maxLength={80}
              onChange={(e) => setSpaceEdit({ ...spaceEdit, name: e.target.value })}
              onKeyDown={(e) => {
                e.stopPropagation();
                if (e.key === 'Escape') setSpaceEdit(null);
                if (e.key === 'Enter') { e.preventDefault(); void commitSpace(); }
              }}
              onBlur={() => void commitSpace()} />
            <div className="cv-spaceedit-hint muted">Enter to save · Esc to cancel</div>
          </div>
        );
      })()}

      {menu && (
        <div className="cv-menu" style={{ left: menu.x - (stageRef.current?.getBoundingClientRect().left ?? 0), top: menu.y - (stageRef.current?.getBoundingClientRect().top ?? 0) }}
          onPointerDown={(e) => e.stopPropagation()}>
          <MenuItem disabled={!selected.size && !selAnn.size} onClick={() => { const c = copy(); if (c) window.dispatchEvent(new CustomEvent('ne-copy', { detail: c })); setMenu(null); }}>Copy</MenuItem>
          <MenuItem onClick={() => { window.dispatchEvent(new CustomEvent('ne-paste', { detail: { at: menu.at } })); setMenu(null); }}>Paste here</MenuItem>
          <MenuItem onClick={() => { window.dispatchEvent(new CustomEvent('ne-paste', { detail: { inPlace: true } })); setMenu(null); }}>Paste in place</MenuItem>
          <MenuItem disabled={!selected.size && !selAnn.size} onClick={() => { void deleteSelection(); setMenu(null); }}>Delete</MenuItem>
          <hr />
          <MenuItem disabled={selRows.length === 0} onClick={() => {
            const ids = new Set(selRows.map((m) => m.condition_id));
            setSelected(new Set(visibleMarks.filter((m) => ids.has(m.condition_id)).map((m) => m.id))); setMenu(null);
          }}>Select all of this label</MenuItem>
          <MenuItem onClick={() => { zoomToRect([menu.at.x - 100, menu.at.y - 100, menu.at.x + 100, menu.at.y + 100]); setMenu(null); }}>Zoom here</MenuItem>
          <MenuItem onClick={() => { fit(); setMenu(null); }}>Fit sheet</MenuItem>
        </div>
      )}
    </div>
  );
});
export default Canvas;

/** QC review glyph on a mark (checked / question / needs fix), constant screen size. */
function QcGlyph({ status, x, y, zoom }: { status: MarkStatus | undefined; x: number; y: number; zoom: number }) {
  if (!status) return null;
  const q = REVIEW[status]; const px = (n: number) => n / zoom;
  return (
    <g className="cv-qc">
      <title>{q.name}</title>
      <circle cx={x} cy={y} r={px(7.5)} fill={q.color} stroke="#fff" strokeWidth={1.5} vectorEffect="non-scaling-stroke" />
      <text x={x} y={y + px(3.9)} fontSize={px(10.5)} textAnchor="middle" fill="#fff" fontWeight={700}>{q.glyph}</text>
    </g>
  );
}

/** Mounts an already-rendered canvas element (keeps the detail render off React's reconciliation path). */
function DetailCanvas({ c, style }: { c: HTMLCanvasElement; style: React.CSSProperties }) {
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    const h = host.current; if (!h) return;
    c.style.width = '100%'; c.style.height = '100%'; c.style.display = 'block';
    h.replaceChildren(c);
  }, [c]);
  return <div ref={host} className="cv-detail" style={style} />;
}

function MenuItem({ children, onClick, disabled }: { children: React.ReactNode; onClick(): void; disabled?: boolean }) {
  return <button className="cv-menu-item" disabled={disabled} onClick={onClick}>{children}</button>;
}

function RepeatInput({ onApply, placeholder }: { onApply(n: number): void; placeholder: string }) {
  const [v, setV] = useState('');
  const go = () => { const n = Number(v); if (n > 0) { onApply(n); setV(''); } };
  return (
    <span className="cv-repeat" title="Repeat: count these marks N times (typical floors / units)">
      ×<input type="number" min={1} step={1} value={v} placeholder={placeholder} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') go(); }} />
      <button className="btn sm" disabled={!v} onClick={go}>Set</button>
    </span>
  );
}

// ---------- layers ----------
interface MarksLayerProps {
  marks: Measurement[]; condById: Map<number, Condition>; zoom: number; selected: Set<number>; moveDelta: Pt | null;
  vertexDrag: { id: number; ring: number; idx: number; p: Pt } | null; labels: boolean; pageScale: Scale | null; vpScales: { rect: Rect; scale: Scale }[];
  paint?: Paint;
}
/** Dash pattern for a label's line style, in screen px (used with non-scaling strokes). */
export function dashFor(style: string | undefined, w: number, deduct: boolean): string | undefined {
  if (style === 'dotted') return `0.1 ${Math.max(4, w * 2)}`;
  if (style === 'dashed' || deduct) return `${Math.max(6, w * 3)} ${Math.max(4, w * 2)}`;
  return undefined;
}
/** A rounded quantity pill drawn at a constant screen size (like a map label). */
let pillCtx: CanvasRenderingContext2D | null | undefined;
const pillCache = new Map<string, number>();
/** Measured in the pill's own font (UI font, 11px bold), so the pill hugs its text. */
const pillWidth = (text: string) => {
  let w = pillCache.get(text);
  if (w === undefined) {
    if (pillCtx === undefined) pillCtx = document.createElement('canvas').getContext('2d');
    if (pillCtx) {
      pillCtx.font = `700 11px ${getComputedStyle(document.documentElement).getPropertyValue('--ui-font') || 'sans-serif'}`;
      w = Math.ceil(pillCtx.measureText(text).width) + 14;
    } else w = text.length * 6.8 + 14;
    if (pillCache.size > 2000) pillCache.clear();
    pillCache.set(text, w);
  }
  return w;
};
/** The label name under a pill, cut to the room its mark has on screen (hidden when too little is left to read). */
function fitSub(name: string, room: number, zoom: number): string | undefined {
  if (zoom <= 0.25 || !name) return undefined;
  const max = Math.floor((room - 12) / 5.9);
  if (max < 10) return undefined;
  return name.length <= max ? name : `${name.slice(0, max - 1).trimEnd()}…`;
}
function Pill({ x, y, text, color, zoom, vertical, sub, outline }: { x: number; y: number; text: string; color: string; zoom: number; vertical?: boolean; sub?: string; outline?: boolean }) {
  const w = pillWidth(text); const h = 17;
  return (
    <g transform={`translate(${x} ${y}) scale(${1 / zoom}) rotate(${vertical ? -90 : 0})`} className="cv-pill">
      <rect x={-w / 2} y={-h / 2} width={w} height={h} rx={h / 2} fill={outline ? '#fff' : color} stroke={outline ? color : '#fff'} strokeWidth={outline ? 1.5 : 1} />
      <text x={0} y={0.5} className="cv-pill-text" fill={outline ? color : '#fff'}>{text}</text>
      {sub && <text x={0} y={h / 2 + 9} className="cv-pill-sub" fill={color}>{sub}</text>}
    </g>
  );
}
function Badge({ x, y, n, color, zoom }: { x: number; y: number; n: number; color: string; zoom: number }) {
  return (
    <g transform={`translate(${x} ${y}) scale(${1 / zoom})`} className="cv-badge">
      <circle r={8} fill={color} stroke="#fff" strokeWidth={1.5} />
      <text y={0.5} fill="#fff">{n}</text>
    </g>
  );
}
/** Longest segment of a path: where a linear mark's pill sits. */
function longestSeg(pts: Pt[], closed: boolean) {
  let best = { a: pts[0], b: pts[1] ?? pts[0], d: -1 };
  const ring = closed ? [...pts, pts[0]] : pts;
  for (let i = 1; i < ring.length; i++) { const d = dist(ring[i - 1], ring[i]); if (d > best.d) best = { a: ring[i - 1], b: ring[i], d }; }
  return best;
}

const MarksLayer = memo(function MarksLayer({ marks, condById, zoom, selected, moveDelta, vertexDrag, labels, pageScale, vpScales, paint }: MarksLayerProps) {
  const fmtLen = paint?.len ?? fmtFeet;
  const fmtSf = paint?.area ?? ((v: number) => `${num(v, 1)} sf`);
  const px = (n: number) => n / zoom;
  // Number each label's marks on this page in drawing order (shown as a badge at the start point).
  const ordinal = new Map<number, number>();
  const perLabel = new Map<number, number>();
  for (const m of [...marks].sort((a, b) => a.id - b.id)) { const n = (perLabel.get(m.condition_id) ?? 0) + 1; perLabel.set(m.condition_id, n); ordinal.set(m.id, n); }
  return (
    <g>
      {marks.map((m) => {
        const c0 = condById.get(m.condition_id)!;
        const isSel = selected.has(m.id);
        const faded = !isSel && !!paint?.dim(m);
        const c = paint ? { ...c0, color: paint.color(m, c0), line_width: (c0.line_width || 3) * paint.weight, marker_size: (c0.marker_size || 1) * paint.markerSize,
          fill_opacity: paint.fillOp ?? c0.fill_opacity } : c0;
        const fade = faded ? 0.16 : undefined;
        let pts = m.points; let holes = m.holes ?? [];
        if (isSel && moveDelta) { pts = translate(pts, moveDelta.x, moveDelta.y); holes = holes.map((h) => translate(h, moveDelta.x, moveDelta.y)); }
        if (vertexDrag?.id === m.id) {
          if (vertexDrag.ring === 0) pts = pts.map((p, i) => (i === vertexDrag.idx ? vertexDrag.p : p));
          else holes = holes.map((h, r) => (r + 1 === vertexDrag.ring ? h.map((p, i) => (i === vertexDrag.idx ? vertexDrag.p : p)) : h));
        }
        const lw = c.line_width || 3;
        const dash = dashFor(c.line_style, lw, !!m.deduct);
        const s = scaleAt(pts[0], pageScale, vpScales);
        const mult = m.multiplier || 1;
        const rep = mult !== 1 ? ` ×${mult}` : '';
        const sign = m.deduct ? '−' : '';
        if (c.kind === 'count') {
          const r = px(7 * (c.marker_size || 1));
          return (
            <g key={m.id} opacity={fade}>
              {isSel && <circle cx={pts[0].x} cy={pts[0].y} r={r + px(4)} className="cv-selring" vectorEffect="non-scaling-stroke" />}
              <path d={markerPath(c.marker, pts[0].x, pts[0].y, r)} fill={c.color} stroke="#fff" strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
              {labels && mult !== 1 && <text x={pts[0].x + r + px(3)} y={pts[0].y} className="cv-label" fontSize={px(11)} fill={c.color}>×{mult}</text>}
              <QcGlyph status={m.status} x={pts[0].x + r} y={pts[0].y - r} zoom={zoom} />
            </g>
          );
        }
        const value = markValue(c.kind, pts, holes, s);
        const shown = value * mult;
        const qtyText = s ? `${sign}${c.kind === 'linear' ? fmtLen(shown) : fmtSf(shown)}${rep}` : 'No scale';
        const closed = c.kind === 'area';
        const seg = longestSeg(pts, closed);
        const segScreen = seg.d * zoom;
        const vertical = c.kind === 'linear' && Math.abs(seg.b.y - seg.a.y) > Math.abs(seg.b.x - seg.a.x);
        const at = c.kind === 'area' ? centroid(pts) : { x: (seg.a.x + seg.b.x) / 2, y: (seg.a.y + seg.b.y) / 2 };
        // A pill only shows when it fits on its wall run (or the mark is selected), so short stubs and low zoom stay readable.
        const pillW = pillWidth(qtyText);
        const showMain = labels && (isSel || (c.kind === 'linear' ? segScreen >= pillW + 10 : polyArea(pts) * zoom * zoom > 1600));
        const sub = paint && !paint.pillName ? undefined : fitSub(c.name, c.kind === 'linear' ? segScreen : Math.sqrt(Math.max(0, polyArea(pts))) * zoom, zoom);
        const segPills = isSel && labels && s ? (closed ? [...pts, pts[0]] : pts).slice(1).map((p, i, arr) => {
          const a = i === 0 ? pts[0] : arr[i - 1];
          if (dist(a, p) * zoom < 70 || (c.kind === 'linear' && a === seg.a && p === seg.b)) return null;
          return <Pill key={`s${i}`} x={(a.x + p.x) / 2} y={(a.y + p.y) / 2} text={fmtLen(scaledDist(a, p, s))} color={c.color} zoom={zoom}
            vertical={Math.abs(p.y - a.y) > Math.abs(p.x - a.x)} outline />;
        }) : null;
        return (
          <g key={m.id} opacity={fade}>
            {c.kind === 'area' ? (
              <>
                {isSel && <path d={[pts, ...holes].map((r) => pathD(r)).join(' ')} className="cv-selglow" vectorEffect="non-scaling-stroke" />}
                <path d={[pts, ...holes].map((r) => pathD(r)).join(' ')} fillRule="evenodd" fill={c.color} fillOpacity={m.deduct ? 0.08 : (c.fill_opacity ?? 0.3)}
                  stroke={c.color} strokeWidth={Math.max(1, lw * 0.6)} strokeDasharray={dash} strokeLinecap="round" vectorEffect="non-scaling-stroke" />
              </>
            ) : (
              <>
                {isSel && <path d={pathD(pts, false)} className="cv-selglow thick" style={{ strokeWidth: lw + 7 }} vectorEffect="non-scaling-stroke" />}
                <path d={pathD(pts, false)} fill="none" stroke={c.color} strokeOpacity={0.9} strokeWidth={lw} strokeDasharray={dash}
                  strokeLinecap="round" strokeLinejoin="round" vectorEffect="non-scaling-stroke" />
              </>
            )}
            {isSel && [pts, ...holes].flatMap((ring, r) => ring.map((p, i) => (
              <rect key={`v${r}-${i}`} x={p.x - px(4)} y={p.y - px(4)} width={px(8)} height={px(8)} className="cv-handle" vectorEffect="non-scaling-stroke" />
            )))}
            {labels && c.kind === 'linear' && (isSel || polyLen(pts) * zoom >= 28) && <Badge x={pts[0].x} y={pts[0].y} n={ordinal.get(m.id) ?? 0} color={c.color} zoom={zoom} />}
            {segPills}
            {showMain && <Pill x={at.x} y={at.y} text={qtyText} color={c.color} zoom={zoom} vertical={vertical} sub={sub} />}
            <QcGlyph status={m.status} x={pts[pts.length - 1].x} y={pts[pts.length - 1].y} zoom={zoom} />
          </g>
        );
      })}
    </g>
  );
});

/** Cloud, arrow, box or ellipse: outline in the markup's colour (line weight in screen pixels), optional tint and a text label above it. */
function MarkupShape({ a, pts, zoom, isSel, editing, handles }: { a: Annotation; pts: Pt[]; zoom: number; isSel: boolean; editing: boolean; handles: React.ReactNode }) {
  if (pts.length < 2) return null;
  const px = (n: number) => n / zoom;
  const w = a.style.width ?? 2;
  const dash = a.style.dash ? `${w * 3 + 2} ${w * 2 + 2}` : undefined;
  let d = ''; const heads: Pt[][] = [];
  if (a.kind === 'arrow') {
    d = pathD(pts, false);
    heads.push(arrowHead(pts[0], pts[1], px(10 + w * 2)));
    if (a.style.both) heads.push(arrowHead(pts[1], pts[0], px(10 + w * 2)));
  } else if (a.kind === 'box') d = pathD(rectPts(pts[0], pts[1]));
  else if (a.kind === 'ellipse') d = pathD(ellipseOutline(pts[0], pts[1]));
  else d = pathD(cloudOutline(pts));
  // The label never shrinks below 11 screen px, so it stays readable when zoomed out (the PDF uses the stored size).
  const fs = Math.max(a.style.fontSize ?? 12, px(11)); const at = markupLabelAt(a.kind as MarkupKind, pts);
  return (
    <g className="cv-markup">
      {isSel && <path d={d} fill="none" stroke="#f59e0b" strokeOpacity={0.45} strokeWidth={w + 6} strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />}
      {isSel && a.kind === 'ellipse' && <path d={pathD(rectPts(pts[0], pts[1]))} fill="none" stroke="#f59e0b" strokeDasharray="3 3" strokeWidth={1} vectorEffect="non-scaling-stroke" />}
      <path d={d} fill={a.kind !== 'arrow' && a.style.fill ? a.color : 'none'} fillOpacity={0.16} stroke={a.color} strokeWidth={w} strokeDasharray={dash}
        strokeLinejoin="round" strokeLinecap="round" vectorEffect="non-scaling-stroke" />
      {heads.map((h, i) => <path key={i} d={pathD(h)} fill={a.color} />)}
      {a.text && !editing && <text x={at.x} y={at.y - fs * 0.4} fontSize={fs} fill={a.color} fontWeight={600} className="cv-anntext cv-mk-label"
        stroke="#fff" strokeWidth={3} strokeOpacity={0.9} paintOrder="stroke" strokeLinejoin="round" vectorEffect="non-scaling-stroke">{a.text}</text>}
      {handles}
    </g>
  );
}

interface AnnLayerProps {
  anns: Annotation[]; zoom: number; selected: Set<number>; moveDelta: Pt | null; annDrag: { id: number; idx: number; p: Pt } | null;
  editingId: number | null; scaleFor(p: Pt | undefined): Scale | null; fmtLen?: (ft: number) => string;
}
function AnnotationsLayer({ anns, zoom, selected, moveDelta, annDrag, editingId, scaleFor, fmtLen = fmtFeet }: AnnLayerProps) {
  const px = (n: number) => n / zoom;
  return (
    <g>
      {anns.map((a) => {
        const isSel = selected.has(a.id);
        let pts = isSel && moveDelta ? translate(a.points, moveDelta.x, moveDelta.y) : a.points;
        if (annDrag?.id === a.id) pts = pts.map((p, i) => (i === annDrag.idx ? annDrag.p : p));
        const handles = isSel && pts.map((p, i) => <rect key={`h${i}`} x={p.x - px(4)} y={p.y - px(4)} width={px(8)} height={px(8)} className="cv-handle" vectorEffect="non-scaling-stroke" />);
        const fs = a.style.fontSize ?? 12;
        if (a.kind === 'highlight') {
          return (
            <g key={a.id}>
              {a.style.line
                ? <line x1={pts[0].x} y1={pts[0].y} x2={pts[1].x} y2={pts[1].y} stroke={a.color} strokeOpacity={0.45} strokeWidth={px(14)} strokeLinecap="round" />
                : <path d={pathD(rectPts(pts[0], pts[1]))} fill={a.color} fillOpacity={0.35} stroke={isSel ? '#f59e0b' : 'none'} vectorEffect="non-scaling-stroke" />}
              {handles}
            </g>
          );
        }
        if (a.kind === 'dimension') {
          const [p, q] = pts; const s = scaleFor(p);
          const ang = Math.atan2(q.y - p.y, q.x - p.x); const nx = -Math.sin(ang) * px(6); const ny = Math.cos(ang) * px(6);
          return (
            <g key={a.id}>
              <line x1={p.x} y1={p.y} x2={q.x} y2={q.y} stroke={isSel ? '#f59e0b' : a.color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
              <path d={`M${p.x - nx} ${p.y - ny}L${p.x + nx} ${p.y + ny}M${q.x - nx} ${q.y - ny}L${q.x + nx} ${q.y + ny}`} stroke={a.color} strokeWidth={1.6} vectorEffect="non-scaling-stroke" />
              <text x={(p.x + q.x) / 2 + nx * 1.6} y={(p.y + q.y) / 2 + ny * 1.6} className="cv-label" fontSize={px(11.5)} fill={a.color}>{s ? fmtLen(scaledDist(p, q, s)) : 'no scale'}</text>
              {handles}
            </g>
          );
        }
        if (isMarkupKind(a.kind)) return <MarkupShape key={a.id} a={a} pts={pts} zoom={zoom} isSel={isSel} editing={a.id === editingId} handles={handles} />;
        if (a.id === editingId) return null;
        if (a.kind === 'note') {
          const at = pts[0]; const sz = px(18);
          const lines = a.text.split('\n');
          return (
            <g key={a.id}>
              <path d={`M${at.x} ${at.y}h${sz}v${sz * 0.7}l${-sz * 0.3} ${sz * 0.3}h${-sz * 0.7}Z`} fill="#fde047" stroke={isSel ? '#f59e0b' : '#a16207'} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
              {(a.style.expanded || isSel) && (
                <g>
                  <rect x={at.x} y={at.y + sz + px(2)} width={Math.max(...lines.map((l) => l.length)) * px(11) * 0.62 + px(12)} height={lines.length * px(14) + px(8)} fill="#fef9c3" stroke="#a16207" strokeWidth={1} vectorEffect="non-scaling-stroke" />
                  {lines.map((l, i) => <text key={i} x={at.x + px(6)} y={at.y + sz + px(15) + i * px(14)} fontSize={px(11)} fill="#422006" className="cv-anntext">{l}</text>)}
                </g>
              )}
            </g>
          );
        }
        const at = a.kind === 'callout' ? pts[1] : pts[0];
        const lines = (a.text || ' ').split('\n');
        const w = Math.max(...lines.map((l) => l.length)) * fs * 0.62 + fs;
        const h = lines.length * fs * 1.25 + fs * 0.5;
        return (
          <g key={a.id}>
            {a.kind === 'callout' && (() => {
              const t = pts[0]; const ang = Math.atan2(t.y - at.y, t.x - at.x); const L = px(10);
              return <>
                <line x1={at.x} y1={at.y + h / 2} x2={t.x} y2={t.y} stroke={a.color} strokeWidth={1.4} vectorEffect="non-scaling-stroke" />
                <path d={`M${t.x} ${t.y}L${t.x - L * Math.cos(ang - 0.4)} ${t.y - L * Math.sin(ang - 0.4)}L${t.x - L * Math.cos(ang + 0.4)} ${t.y - L * Math.sin(ang + 0.4)}Z`} fill={a.color} />
              </>;
            })()}
            <rect x={at.x} y={at.y - fs * 0.25} width={w} height={h} fill={a.kind === 'callout' ? '#fff' : 'transparent'} fillOpacity={0.9}
              stroke={isSel ? '#f59e0b' : a.kind === 'callout' ? a.color : 'none'} strokeWidth={1.2} vectorEffect="non-scaling-stroke" />
            {lines.map((l, i) => <text key={i} x={at.x + fs * 0.5} y={at.y + fs * (0.95 + i * 1.25)} fontSize={fs} fill={a.color} className="cv-anntext">{l}</text>)}
            {handles}
          </g>
        );
      })}
    </g>
  );
}
