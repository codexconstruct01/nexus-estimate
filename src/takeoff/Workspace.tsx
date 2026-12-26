import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Link, useParams } from 'react-router-dom';
import {
  api, type BulkRequest, type BulkResult, type Condition, type Drawing, type Measurement, type PageData, type PagesInfo, type Project, type Pt, type Space, type Tag,
} from '../api';
import { dist, markValue, parseFeet, polyArea, scaleAt, type Rect } from '../../shared/geometry';
import { markAnchor, spaceResolver, spacesAt } from '../../shared/spaces';
import Canvas, { type CanvasHandle, type Clip, type CompareSpec, type Paint, type SearchHit, type Tool } from './Canvas';
import { openPage, pageCount, releaseDrawing } from './pdfSource';
import { useKeymap, type ShortcutAction } from './shortcuts';
import PagesPanel from './PagesPanel';
import BottomDrawer from './BottomDrawer';
import ScaleDialog from './ScaleDialog';
import ExportPdfDialog from './ExportPdfDialog';
import ShortcutsHelp from './ShortcutsHelp';
import CustomizeShortcuts from './CustomizeShortcuts';
import QuickCalc from './QuickCalc';
import LabelSettings from './LabelSettings';
import LabelsPanel from './LabelsPanel';
import Inspector from './Inspector';
import { SpacesPanel, TagsPanel, ViewsPanel } from './SidePanels';
import { Customise, FilterBody, Legend, type LegendRow } from './StudioChrome';
import { KindIcon, MenuItem, Popover, anchorOf, type LabelStyle, type PopAnchor } from './StudioUI';
import { Icon, Logo } from './icons';
import { REVIEW } from './review';
import {
  COLOR_BY, DOCK_TOOLS, NO_GROUP_COLOR, REVIEW_COLOR, TAG_COLORS, emptyFilters, filterCount, labelColors, makeFormat, passes, plural, reportedQty, subjectColor, usePrefs,
  type ColorBy, type DockTool, type Filters, type LeftPanel, type SavedView,
} from './studio';
import './workspace.css';
import './studio.css';
import { TracerBanner, useAiStatus, useTracerSync } from '../Tracer';

interface PaneState { drawingId: number | null; page: number }
type Layout = 'standard' | 'focus' | 'canvas-wide';
const LAYOUTS: Layout[] = ['standard', 'canvas-wide', 'focus'];
const LABEL_TOOLS = new Set<Tool>(['area', 'linear', 'count']);
const DRAW_LABEL_TOOLS = new Set<Tool>(['area', 'linear', 'count', 'rectangle']);
const TOOL_INFO: Partial<Record<Tool, { label: string; hint: string }>> = {
  select: { label: 'Select', hint: 'Click or box-select marks · drag to move · drag a corner handle to reshape · Ctrl+click a corner to remove it · double-click an edge to add a corner' },
  pan: { label: 'Pan', hint: 'Drag to move around. Space+drag or right-drag pans in any tool.' },
  area: { label: 'Area', hint: 'Click corners · drag for a rectangle · hold A on a click for an arc · click the first point, double-click or Enter to finish' },
  linear: { label: 'Linear', hint: 'Click points · drag for a closed rectangle · hold A on a click for an arc · double-click or Enter to finish' },
  count: { label: 'Count', hint: 'Click each item to count it' },
  rectangle: { label: 'Rectangle', hint: 'Drag (or click two corners) to draw a rectangle with the active area or linear label' },
  dimension: { label: 'Dimension', hint: 'Click two points to show a length (not counted in quantities)' },
  cutout: { label: 'Cutout', hint: 'Draw a hole inside an area mark (click points or drag a rectangle)' },
  split: { label: 'Split', hint: 'Click on a linear mark where it should be split in two' },
  text: { label: 'Text', hint: 'Click to place text · Enter saves, Shift+Enter new line' },
  callout: { label: 'Callout', hint: 'Click the point to call out, then where the text goes' },
  note: { label: 'Sticky note', hint: 'Click to pin a note' },
  cloud: { label: 'Revision cloud', hint: 'Click corners around what changed (or drag a box) · click the first point, double-click or Enter to finish · double-click a cloud to label it' },
  arrow: { label: 'Arrow', hint: 'Click the tail, then the tip · Shift locks the angle · pick ↔ in the style bar for two heads' },
  box: { label: 'Box', hint: 'Drag (or click two corners) to frame something · not counted in quantities' },
  ellipse: { label: 'Ellipse', hint: 'Drag (or click two corners) to circle something · not counted in quantities' },
  highlighter: { label: 'Highlighter', hint: 'Drag a box over text · Ctrl+drag for a straight highlight line' },
  viewport: { label: 'Viewport', hint: 'Drag around a detail drawn at a different scale' },
  zoomArea: { label: 'Zoom to area', hint: 'Drag a box to zoom into it' },
  scale: { label: 'Calibrate', hint: 'Click both ends of a dimension you know' },
  space: { label: 'Space', hint: 'Outline a level, unit or room (click corners or drag a box), then name it · marks inside are assigned to it · a space drawn inside another nests in it' },
};
const RAIL: { id: LeftPanel; name: string; icon: Parameters<typeof Icon>[0]['name'] }[] = [
  { id: 'pages', name: 'Pages', icon: 'pages' }, { id: 'labels', name: 'Labels', icon: 'labels' }, { id: 'spaces', name: 'Spaces', icon: 'spaces' },
  { id: 'tags', name: 'Tags', icon: 'tags' }, { id: 'views', name: 'Views', icon: 'views' },
];
const signed = (m: Measurement) => (m.deduct ? -1 : 1) * m.value * (m.multiplier || 1);
const initials = (n: string) => n.trim().split(/\s+/).slice(0, 2).map((w) => w[0]?.toUpperCase() ?? '').join('') || '?';

function useLocal<T>(key: string, init: T) {
  const [v, setV] = useState<T>(() => { try { const s = localStorage.getItem(key); return s ? (JSON.parse(s) as T) : init; } catch { return init; } });
  useEffect(() => { try { localStorage.setItem(key, JSON.stringify(v)); } catch { /* storage unavailable */ } }, [key, v]);
  return [v, setV] as const;
}

/** Drag handle that resizes a side panel; reports the new width while dragging. */
function Resizer({ width, onWidth, dir }: { width: number; onWidth(w: number): void; dir: 1 | -1 }) {
  return (
    <div className="st-rz" title="Drag to resize" onPointerDown={(e) => {
      e.preventDefault();
      const el = e.currentTarget; el.classList.add('drag'); el.setPointerCapture(e.pointerId);
      const x0 = e.clientX; const w0 = width;
      const move = (ev: PointerEvent) => onWidth(Math.max(240, Math.min(560, w0 + dir * (ev.clientX - x0))));
      const up = () => { el.classList.remove('drag'); el.removeEventListener('pointermove', move); el.removeEventListener('pointerup', up); el.removeEventListener('pointercancel', up); };
      el.addEventListener('pointermove', move); el.addEventListener('pointerup', up); el.addEventListener('pointercancel', up);
    }} />
  );
}

export default function Workspace() {
  const pid = Number(useParams().id);
  const [project, setProject] = useState<Project | null>(null);
  const [drawings, setDrawings] = useState<Drawing[]>([]);
  const [conditions, setConditions] = useState<Condition[]>([]);
  const [tags, setTags] = useState<Tag[]>([]);
  const [pages, setPages] = useState<PagesInfo>({ names: [], counts: [], scaled: [] });
  const [pagesLoaded, setPagesLoaded] = useState(false);
  const [dark, setDark] = useState(() => localStorage.getItem('ne.ws.dark') === '1');
  useEffect(() => { localStorage.setItem('ne.ws.dark', dark ? '1' : '0'); }, [dark]);
  const [panes, setPanes] = useLocal<PaneState[]>(`ne.takeoff.${pid}.panes`, [{ drawingId: null, page: 1 }]);
  const [activePane, setActivePane] = useState(0);
  const [tool, setTool] = useState<Tool>('select');
  const [activeLabelId, setActiveLabelId] = useLocal<number | null>(`ne.takeoff.${pid}.label`, null);
  const [activeTagId, setActiveTagId] = useLocal<number | null>(`ne.takeoff.${pid}.tag`, null);
  const [deduct, setDeduct] = useState(false);
  const [toggles, setToggles] = useLocal('ne.takeoff.toggles', { snap: true, ortho: false, labels: true, legend: true, spaces: true });
  const [hiddenLabels, setHiddenLabels] = useState<Set<number>>(new Set());
  const [hiddenTags, setHiddenTags] = useState<Set<number | 'none'>>(new Set());
  const [layout, setLayout] = useLocal<Layout>('ne.takeoff.layout', 'standard');
  const [leftOpen, setLeftOpen] = useLocal('ne.takeoff.left', true);
  const [drawer, setDrawer] = useLocal('ne.takeoff.drawer2', { collapsed: true, height: 240, off: false });
  const [undoStack, setUndoStack] = useState<number[]>([]);
  const [redoStack, setRedoStack] = useState<number[]>([]);
  const [clip, setClip] = useState<Clip | null>(() => { try { return JSON.parse(localStorage.getItem('ne.clip') ?? 'null'); } catch { return null; } });
  const [author, setAuthor] = useLocal('ne.author', '');
  const [errors, setErrors] = useState<{ id: number; msg: string; kind: 'error' | 'ok' }[]>([]);
  const [zoom, setZoom] = useState<number[]>([1, 1]);
  const [paneData, setPaneData] = useState<(PageData | null)[]>([null, null]);
  const [selection, setSelection] = useState<number[]>([]);
  const [reloadKeys, setReloadKeys] = useState([0, 0]);
  const [version, setVersion] = useState(0);
  const [dlg, setDlg] = useState<null | 'scale' | 'help' | 'customize' | 'export' | 'compare' | 'calibrate' | 'author'>(null);
  const [calc, setCalc] = useState(false);
  const [calib, setCalib] = useState<{ a: Pt; b: Pt } | null>(null);
  const [pendingViewport, setPendingViewport] = useState<{ fx: number; fy: number | null; label: string } | null>(null);
  const [compare, setCompare] = useState<CompareSpec | null>(null);
  const [search, setSearch] = useState({ q: '', hits: [] as SearchHit[], active: 0, all: [] as { page: number; n: number }[] });
  // ---- Studio state ----
  const { prefs, set: setPref, reset: resetPrefs } = usePrefs();
  const [selLabels, setSelLabels] = useState<Set<number>>(new Set());
  const [filters, setFiltersState] = useState<Filters>(emptyFilters());
  const [activeView, setActiveView] = useState<string | null>(null);
  const [pop, setPop] = useState<null | { k: 'colorBy' | 'filter' | 'label' | 'tag'; at: PopAnchor }>(null);
  const [cust, setCust] = useState(false);
  const [editLabel, setEditLabel] = useState<number | null>(null);
  const canvasRefs = useRef<(CanvasHandle | null)[]>([null, null]);
  const searchRef = useRef<HTMLInputElement>(null);
  const lastLabelByKind = useRef<Record<string, number>>({});
  const keymap = useKeymap();

  const setFilters = (f: Filters) => { setFiltersState(f); setActiveView(null); };
  const setColorBy = (c: ColorBy) => { setPref('colorBy', c); setActiveView(null); };

  const toast = useCallback((msg: string, kind: 'error' | 'ok' = 'error') => {
    const id = Date.now() + Math.random();
    // The same message again replaces the old toast instead of stacking.
    setErrors((e) => [...e.filter((x) => x.msg !== msg).slice(-3), { id, msg, kind }]);
    setTimeout(() => setErrors((e) => e.filter((x) => x.id !== id)), kind === 'ok' ? 3000 : 6000);
  }, []);

  // Marks and log entries without a name can't be traced to the estimator who made them: ask once per
  // browser session, before the first drawing tool is armed. The name button in the top bar changes it later.
  const askAuthor = useCallback(() => {
    if (author.trim() || sessionStorage.getItem('ne.author.asked')) return;
    sessionStorage.setItem('ne.author.asked', '1');
    setDlg('author');
  }, [author]);

  // ---------- data ----------
  // Latest fetched labels, readable before React re-renders (a label created and armed in one step).
  const latestConds = useRef<Map<number, Condition>>(new Map());
  const loadConditions = useCallback(async () => {
    const list = await api<Condition[]>(`/projects/${pid}/conditions`);
    latestConds.current = new Map(list.map((c) => [c.id, c]));
    setConditions(list);
  }, [pid]);
  const loadPages = useCallback(async () => { setPages(await api<PagesInfo>(`/projects/${pid}/pages`)); setPagesLoaded(true); }, [pid]);
  const loadDrawings = useCallback(async () => setDrawings(await api<Drawing[]>(`/projects/${pid}/drawings`)), [pid]);
  const loadTags = useCallback(async () => setTags(await api<Tag[]>(`/projects/${pid}/tags`)), [pid]);
  useEffect(() => {
    void Promise.all([
      api<Project>(`/projects/${pid}`).then(setProject),
      api<Drawing[]>(`/projects/${pid}/drawings`).then(setDrawings),
      loadConditions(), loadPages(), loadTags(),
    ]).catch((e) => toast((e as Error).message));
  }, [pid, loadConditions, loadPages, loadTags, toast]);
  // Pick up teammates' label / page changes.
  useEffect(() => {
    const t = setInterval(() => { if (!document.hidden) { void loadConditions().catch(() => undefined); void loadPages().catch(() => undefined); } }, 15000);
    return () => clearInterval(t);
  }, [loadConditions, loadPages]);

  // Default to the first drawing; drop panes pointing at deleted drawings.
  useEffect(() => {
    if (!drawings.length) return;
    setPanes((ps) => ps.map((p) => (p.drawingId && drawings.some((d) => d.id === p.drawingId) ? p : { drawingId: drawings[0].id, page: 1 })));
  }, [drawings, setPanes]);
  // Learn page counts for drawings that don't have one yet.
  useEffect(() => {
    for (const d of drawings) {
      if (d.page_count > 0) continue;
      void pageCount(d).then((n) => api<Drawing>(`/drawings/${d.id}`, { method: 'PATCH', json: { page_count: n } }))
        .then((u) => setDrawings((ds) => ds.map((x) => (x.id === u.id ? u : x)))).catch(() => undefined);
    }
  }, [drawings]);
  // Ticked labels that were deleted drop out of the selection.
  useEffect(() => {
    setSelLabels((s) => { const ids = new Set(conditions.map((c) => c.id)); const n = new Set([...s].filter((id) => ids.has(id))); return n.size === s.size ? s : n; });
  }, [conditions]);

  const condById = useMemo(() => new Map(conditions.map((c) => [c.id, c])), [conditions]);
  const activeLabel = activeLabelId ? condById.get(activeLabelId) ?? null : null;
  const pane = panes[activePane] ?? panes[0];
  const paneDrawing = (p: PaneState) => drawings.find((d) => d.id === p.drawingId) ?? null;
  const drawing = paneDrawing(pane);
  const data = paneData[activePane];
  const nameOf = (drawingId: number | null, page: number) => {
    const n = pages.names.find((x) => x.drawing_id === drawingId && x.page === page);
    return n?.sheet_number ? `${n.sheet_number}${n.title ? ` · ${n.title}` : ''}` : n?.title || '';
  };

  const refreshAfterChange = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleRefresh = useCallback(() => {
    if (refreshAfterChange.current) clearTimeout(refreshAfterChange.current);
    refreshAfterChange.current = setTimeout(() => {
      void loadConditions().catch(() => undefined); void loadPages().catch(() => undefined); setVersion((v) => v + 1);
    }, 250);
  }, [loadConditions, loadPages]);

  const bulk = useCallback(async (req: Omit<BulkRequest, 'author'>): Promise<BulkResult> => {
    const res = await api<BulkResult>(`/projects/${pid}/takeoff/bulk`, { method: 'POST', json: { ...req, author } });
    if (res.activity_id) { setUndoStack((s) => [...s.slice(-199), res.activity_id!]); setRedoStack([]); }
    // The other pane may show the same sheet.
    setReloadKeys((k) => k.map((v, i) => (i !== activePane && panes[i]?.drawingId === req.drawing_id && panes[i]?.page === req.page ? v + 1 : v)));
    scheduleRefresh();
    return res;
  }, [pid, author, activePane, panes, scheduleRefresh]);

  const reloadAll = () => { setReloadKeys((k) => k.map((v) => v + 1)); scheduleRefresh(); };
  const undo = async (id?: number) => {
    const target = id ?? undoStack[undoStack.length - 1];
    if (!target) return;
    try {
      await api(`/activity/${target}/undo`, { method: 'POST', json: { author } });
      setUndoStack((s) => s.filter((x) => x !== target)); setRedoStack((s) => [...s, target]);
      reloadAll();
    } catch (e) {
      setUndoStack((s) => s.filter((x) => x !== target));
      toast(`That step can't be undone any more, so it was skipped (${(e as Error).message}). Ctrl+Z again undoes the step before it.`);
    }
  };
  const redo = async (id?: number) => {
    const target = id ?? redoStack[redoStack.length - 1];
    if (!target) return;
    try {
      await api(`/activity/${target}/redo`, { method: 'POST', json: { author } });
      setRedoStack((s) => s.filter((x) => x !== target)); setUndoStack((s) => [...s, target]);
      reloadAll();
    } catch (e) { setRedoStack((s) => s.filter((x) => x !== target)); toast(`That step can't be redone any more (${(e as Error).message}).`); }
  };
  const logged = (aid: number) => { setUndoStack((s) => [...s.slice(-199), aid]); setRedoStack([]); setVersion((v) => v + 1); };

  /** Saves style / lock fields on labels; each change is logged (Ctrl+Z). */
  const patchLabels = async (ids: number[], patch: LabelStyle) => {
    if (!ids.length) return;
    try {
      // One request and one undo step, however many labels are styled.
      const r = await api<{ activity_id?: number | null }>(`/projects/${pid}/conditions`, { method: 'PATCH', json: { ...patch, ids, author } });
      if (r.activity_id) logged(r.activity_id);
    } catch (e) { toast((e as Error).message); }
    finally { await loadConditions().catch(() => undefined); }
  };

  /** Different style per label (a subject family's shades) as one request and one undo step. */
  const patchLabelsEach = async (items: ({ id: number } & LabelStyle)[]) => {
    if (!items.length) return;
    try {
      const r = await api<{ activity_id?: number | null }>(`/projects/${pid}/conditions`, { method: 'PATCH', json: { items, author } });
      if (r.activity_id) logged(r.activity_id);
    } catch (e) { toast((e as Error).message); }
    finally { await loadConditions().catch(() => undefined); }
  };

  // ---------- navigation ----------
  const open = (drawingId: number, page: number, paneIdx = activePane) => {
    setPanes((ps) => ps.map((p, i) => (i === paneIdx ? { drawingId, page } : p)));
    setSearch((s) => ({ ...s, hits: [], active: 0 }));
  };
  // ---------- Tracer (AI assistant) ----------
  const ai = useAiStatus();
  const [liveTick, setLiveTick] = useState(0);
  const [followTracer, setFollowTracer] = useState(false);
  const goToSheet = (drawingId: number, page: number) => {
    if (!drawings.some((d) => d.id === drawingId)) { void loadDrawings().catch(() => undefined); return; }
    if (pane.drawingId !== drawingId || pane.page !== page) open(drawingId, page);
  };
  useTracerSync(ai, pid, followTracer, () => { setLiveTick((t) => t + 1); scheduleRefresh(); }, goToSheet);
  useEffect(() => { if (!ai.items.some((s) => s.project_id === pid && s.state === 'working')) setFollowTracer(false); }, [ai, pid]);

  const step = (delta: number) => {
    if (!drawing) return;
    const n = drawing.page_count || 1;
    const next = pane.page + delta;
    if (next >= 1 && next <= n) { open(drawing.id, next); return; }
    // Continue into the next / previous drawing.
    const i = drawings.findIndex((d) => d.id === drawing.id);
    const other = drawings[i + (delta > 0 ? 1 : -1)];
    if (other) open(other.id, delta > 0 ? 1 : Math.max(1, other.page_count || 1));
  };

  // ---------- tools ----------
  const armTool = (t: Tool) => {
    if (t === 'scale' && !drawing) return;
    if (LABEL_TOOLS.has(t) && activeLabel?.kind !== t) {
      const id = lastLabelByKind.current[t];
      const pick = (id && condById.get(id)) || conditions.find((c) => c.kind === t);
      if (pick) setActiveLabelId(pick.id);
      else toast(`No ${t} labels yet. Use + in the Labels panel to create one.`);
    }
    if (t === 'rectangle' && activeLabel && activeLabel.kind === 'count') {
      const pick = conditions.find((c) => c.kind === 'area') ?? conditions.find((c) => c.kind === 'linear');
      if (pick) setActiveLabelId(pick.id);
    }
    if (t === 'viewport' && !pendingViewport) { setDlg('scale'); return; }
    setTool(t);
    if (t !== 'select' && t !== 'pan' && t !== 'zoomArea') askAuthor();
  };
  // The drawing label was deleted (here or by a teammate): stop drawing with it instead of leaving a label tool armed with nothing.
  const condsLoaded = useRef(false);
  useEffect(() => {
    if (!condsLoaded.current) { if (latestConds.current.size || conditions.length) condsLoaded.current = true; else return; }
    if (activeLabelId != null && !condById.has(activeLabelId) && !latestConds.current.has(activeLabelId)) {
      setActiveLabelId(null);
      if (DRAW_LABEL_TOOLS.has(tool)) setTool('select');
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [condById]);
  const activateLabel = (id: number) => {
    // A label made by "Create & draw" is not in this render's map yet; without the fallback the tool
    // stayed on Select and the first clicks edited existing marks instead of drawing.
    const c = condById.get(id) ?? latestConds.current.get(id);
    setActiveLabelId(id);
    if (c) { lastLabelByKind.current[c.kind] = id; setTool(c.kind); setDeduct(false); askAuthor(); }
  };

  // ---------- clipboard ----------
  const storeClip = (c: Clip | null) => {
    if (!c) return;
    setClip(c);
    try { localStorage.setItem('ne.clip', JSON.stringify(c)); } catch { /* storage unavailable */ }
    toast(`Copied ${c.marks.length + c.annotations.length} item${c.marks.length + c.annotations.length === 1 ? '' : 's'}`, 'ok');
  };
  useEffect(() => {
    const onCopy = (e: Event) => storeClip((e as CustomEvent<Clip>).detail);
    const onPaste = (e: Event) => {
      const d = (e as CustomEvent<{ at?: Pt; inPlace?: boolean }>).detail;
      if (clip) void canvasRefs.current[activePane]?.paste(clip, Boolean(d.inPlace), d.at ?? null);
      else toast('Nothing copied yet.');
    };
    window.addEventListener('ne-copy', onCopy); window.addEventListener('ne-paste', onPaste);
    return () => { window.removeEventListener('ne-copy', onCopy); window.removeEventListener('ne-paste', onPaste); };
  });

  // ---------- search (Ctrl+F) ----------
  const runSearch = async (q: string) => {
    setSearch((s) => ({ ...s, q }));
    if (!drawing || q.trim().length < 2) { setSearch({ q, hits: [], active: 0, all: [] }); return; }
    const needle = q.trim().toLowerCase();
    const items = await (await openPage(drawing, pane.page)).text();
    const hits = items.filter((t) => t.str.toLowerCase().includes(needle)).map((t) => ({ x: t.x, y: t.y, w: t.w, h: t.h }));
    setSearch((s) => (s.q === q ? { ...s, hits, active: 0 } : s));
  };
  const searchAllPages = async () => {
    if (!drawing || search.q.trim().length < 2) return;
    const needle = search.q.trim().toLowerCase();
    const out: { page: number; n: number }[] = [];
    for (let p = 1; p <= (drawing.page_count || 1); p++) {
      const items = await (await openPage(drawing, p)).text();
      const n = items.filter((t) => t.str.toLowerCase().includes(needle)).length;
      if (n) out.push({ page: p, n });
    }
    setSearch((s) => ({ ...s, all: out }));
    if (!out.length) toast('No matches on any page of this drawing.');
  };
  useEffect(() => { if (search.q) void runSearch(search.q); /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [pane.drawingId, pane.page]);

  // ---------- keyboard ----------
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (dlg) return;
      if (cust) { if (e.key === 'Escape') { e.preventDefault(); setCust(false); } return; }
      const a: ShortcutAction | null = keymap.actionFor(e);
      if (!a) return;
      const h = canvasRefs.current[activePane];
      const handled = (() => {
        switch (a) {
          case 'undo': void undo(); return true;
          case 'redo': void redo(); return true;
          case 'copy': storeClip(h?.copy() ?? null); return true;
          case 'cut': void h?.cut().then(storeClip); return true;
          case 'paste': case 'pasteInPlace':
            if (clip) void h?.paste(clip, a === 'pasteInPlace'); else toast('Nothing copied yet.');
            return true;
          case 'nudgeLeft': case 'nudgeRight': case 'nudgeUp': case 'nudgeDown':
          case 'nudgeLeftBig': case 'nudgeRightBig': case 'nudgeUpBig': case 'nudgeDownBig':
            return h?.command(a) ?? false;
          case 'selectAll': case 'delete': case 'escape': case 'finish': case 'fit': case 'zoom100': case 'zoomIn': case 'zoomOut':
            if (a === 'escape') {
              // One Esc = one step back: the canvas first (draft, selection, tool), then search hits, then ticked labels.
              if (h?.command('escape')) return true;
              if (search.hits.length) { setSearch((s) => ({ ...s, hits: [] })); return true; }
              if (selLabels.size) setSelLabels(new Set());
              return true;
            }
            return h?.command(a) ?? false;
          case 'help': setDlg('help'); return true;
          case 'quickCalc': setCalc((x) => !x); return true;
          case 'search': searchRef.current?.focus(); searchRef.current?.select(); return true;
          case 'nextPage': step(1); return true;
          case 'prevPage': step(-1); return true;
          case 'layout': setLayout((l) => LAYOUTS[(LAYOUTS.indexOf(l) + 1) % LAYOUTS.length]); return true;
          case 'splitView': toggleSplit(); return true;
          case 'legend': case 'labels': case 'snap': case 'ortho':
            setToggles((t) => ({ ...t, [a]: !t[a] })); return true;
          case 'spaces': setToggles((t) => ({ ...t, spaces: t.spaces === false })); return true;
          default: armTool(a as Tool); return true;
        }
      })();
      if (handled) e.preventDefault();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  const toggleSplit = () => {
    setPanes((ps) => (ps.length > 1 ? [ps[activePane] ?? ps[0]] : [...ps, { ...ps[0] }]));
    setActivePane(0);
    setPaneData((d) => [d[activePane] ?? null, null]);
  };

  // ---------- scale ----------
  const applyPageScale = async (fx: number, fy: number | null, label: string) => {
    if (!drawing) return;
    await api(`/drawings/${drawing.id}/scales/${pane.page}`, { method: 'PUT', json: { ft_per_unit: fx, ft_per_unit_y: fy, label } });
    reloadAll(); toast(`Scale set: ${label}`, 'ok');
  };
  const saveCalibration = async (realFt: number, label: string) => {
    if (!calib) return;
    const d = dist(calib.a, calib.b);
    setCalib(null); setDlg(null); setTool('select');
    await applyPageScale(realFt / d, null, label);
  };
  const viewportDrawn = async (r: Rect) => {
    if (!drawing || !pendingViewport) { setDlg('scale'); return; }
    try {
      await api(`/drawings/${drawing.id}/viewports`, { method: 'POST', json: { page: pane.page, rect: r, ft_per_unit: pendingViewport.fx, ft_per_unit_y: pendingViewport.fy, label: pendingViewport.label } });
      setPendingViewport(null); setTool('select'); reloadAll(); toast(`Viewport added at ${pendingViewport.label}`, 'ok');
    } catch (e) { toast((e as Error).message); }
  };

  // ---------- tags ----------
  const addTag = async (name: string) => {
    try {
      const t = await api<Tag>(`/projects/${pid}/tags`, { method: 'POST', json: { name, color: TAG_COLORS[tags.length % TAG_COLORS.length] } });
      await loadTags(); setActiveTagId(t.id);
      return true;
    } catch (e) { toast((e as Error).message); return false; }
  };
  const patchTag = async (t: Tag, json: Partial<Tag>) => {
    try { await api(`/tags/${t.id}`, { method: 'PATCH', json }); await loadTags(); reloadAll(); } catch (e) { toast((e as Error).message); }
  };
  const deleteTag = async (t: Tag) => {
    try {
      await api(`/tags/${t.id}`, { method: 'DELETE' });
      if (activeTagId === t.id) setActiveTagId(null);
      if (filters.tag.includes(t.id)) setFiltersState((f) => ({ ...f, tag: f.tag.filter((x) => x !== t.id) }));
      setHiddenTags((h) => { if (!h.has(t.id)) return h; const n = new Set(h); n.delete(t.id); return n; });
      await loadTags(); reloadAll();
    } catch (e) { toast((e as Error).message); }
  };

  // ---------- spaces (panel edits) ----------
  const spaceOp = async (req: Omit<BulkRequest, 'author' | 'drawing_id' | 'page'>) => {
    if (!drawing) return;
    try {
      await bulk({ ...req, drawing_id: drawing.id, page: pane.page });
      setReloadKeys((k) => k.map((v, i) => (i === activePane ? v + 1 : v)));
    } catch (e) { toast((e as Error).message); }
  };

  const pushToEstimate = async () => {
    await api(`/projects/${pid}/estimate/from-takeoff`, { method: 'POST' });
    toast('Estimate updated with takeoff quantities.', 'ok');
  };

  // ---------- colour, filters, formats ----------
  const fmt = useMemo(() => makeFormat(prefs.fmt), [prefs.fmt]);
  const colorMap = useMemo(() => labelColors(conditions, prefs.scheme, prefs.subjFam), [conditions, prefs.scheme, prefs.subjFam]);
  const colorOf = useCallback((c: Condition) => colorMap.get(c.id) ?? c.color, [colorMap]);
  const subjects = useMemo(() => [...new Set(conditions.map((c) => c.subject || ''))], [conditions]);
  const fActive = filterCount(filters) > 0;

  /** Everything that depends on one pane's sheet: space lookup, filter test and how its marks are painted. */
  const paneTools = useMemo(() => paneData.map((pd) => {
    const sheetSpaces: Space[] = pd?.spaces ?? [];
    const resolve = spaceResolver(sheetSpaces);
    const spaceOf = (m: Measurement) => {
      const c = condById.get(m.condition_id);
      return (m.space || '').trim() || (c ? resolve(m, c.kind) : '');
    };
    const spaceColor = (m: Measurement) => {
      const c = condById.get(m.condition_id); const a = c ? markAnchor(c.kind, m.points) : null;
      const chain = a ? spacesAt(a, sheetSpaces) : [];
      return chain.length ? (sheetSpaces.find((s) => s.id === chain[chain.length - 1].id)?.color ?? NO_GROUP_COLOR) : NO_GROUP_COLOR;
    };
    const match = (m: Measurement) => passes(m, condById.get(m.condition_id), filters, spaceOf);
    const paint: Paint = {
      color: (m, c) => {
        switch (prefs.colorBy) {
          case 'subject': return subjectColor(c.subject || '', subjects, prefs.subjFam);
          case 'review': return REVIEW_COLOR[m.status || 'none'];
          case 'space': return spaceColor(m);
          case 'tag': return tags.find((t) => t.id === m.tag_id)?.color ?? NO_GROUP_COLOR;
          default: return colorMap.get(c.id) ?? c.color;
        }
      },
      dim: (m) => (fActive && prefs.filterMode === 'dim' && !match(m)) || (prefs.focusSelected && selLabels.size > 0 && !selLabels.has(m.condition_id)),
      weight: prefs.weight, fillOp: prefs.fillOp, markerSize: prefs.markerSize,
      len: fmt.len, area: fmt.area, pillName: prefs.fmt.pillName,
    };
    const markFilter = fActive && prefs.filterMode === 'hide' ? match : undefined;
    return { spaces: sheetSpaces, spaceOf, match, paint, markFilter };
  }), [paneData, condById, filters, fActive, prefs.colorBy, prefs.filterMode, prefs.focusSelected, prefs.weight, prefs.fillOp, prefs.markerSize,
    prefs.fmt.pillName, prefs.subjFam, fmt, selLabels, tags, subjects, colorMap]);
  const cur = paneTools[activePane] ?? paneTools[0];

  // Marks on the open sheet (visible labels / tags), and what the filters keep.
  const sheetMarks = useMemo(() => (data?.measurements ?? []).filter((m) => condById.has(m.condition_id)), [data, condById]);
  const shownMarks = useMemo(() => sheetMarks.filter((m) => !hiddenLabels.has(m.condition_id) && !hiddenTags.has(m.tag_id ?? 'none')), [sheetMarks, hiddenLabels, hiddenTags]);
  const keptMarks = useMemo(() => (fActive ? shownMarks.filter(cur.match) : shownMarks), [shownMarks, fActive, cur]);
  const sheetQty = useMemo(() => {
    // qty follows the same rules as the project totals (no negatives, waste, measure by) so "This sheet" and "All sheets" agree.
    const m = new Map<number, { n: number; qty: number; net: number }>();
    for (const x of sheetMarks) { const e = m.get(x.condition_id) ?? { n: 0, qty: 0, net: 0 }; e.n += 1; e.net += signed(x); m.set(x.condition_id, e); }
    for (const [cid, e] of m) { const c = condById.get(cid); if (c) e.qty = reportedQty(c, e.net).qty; }
    return m;
  }, [sheetMarks, condById]);
  const spaceNames = useMemo(() => [...new Set(cur.spaces.map((s) => s.name || 'Unnamed space'))], [cur.spaces]);

  const selectMarksOf = (labelIds: number[]) => {
    const want = new Set(labelIds);
    const ids = sheetMarks.filter((m) => want.has(m.condition_id) && !hiddenLabels.has(m.condition_id) && !hiddenTags.has(m.tag_id ?? 'none') && (!cur.markFilter || cur.markFilter(m))).map((m) => m.id);
    setTool('select');
    canvasRefs.current[activePane]?.select(ids);
    if (!ids.length) toast(sheetMarks.some((m) => want.has(m.condition_id)) ? 'Their marks on this sheet are hidden (filter, hidden label or hidden tag), so nothing was selected.' : 'None of those labels have marks on this sheet.');
  };
  const setHidden = (ids: number[], hide: boolean) => setHiddenLabels((h) => { const n = new Set(h); for (const id of ids) { if (hide) n.add(id); else n.delete(id); } return n; });

  // ---------- views ----------
  const applyView = (v: { id: string; colorBy: ColorBy; filters: Filters; hiddenLabels?: number[]; hiddenTags?: (number | 'none')[]; filterMode?: 'dim' | 'hide'; scheme?: SavedView['scheme'] }) => {
    setPref('colorBy', v.colorBy); setFiltersState({ ...emptyFilters(), ...v.filters });
    if (v.filterMode) setPref('filterMode', v.filterMode);
    if (v.scheme) setPref('scheme', v.scheme);
    setHiddenLabels(new Set(v.hiddenLabels ?? [])); setHiddenTags(new Set(v.hiddenTags ?? []));
    setActiveView(v.id);
  };
  const snapshot = (id: string, name: string): SavedView => ({ id, name, pid, colorBy: prefs.colorBy, filterMode: prefs.filterMode, scheme: prefs.scheme, filters, hiddenLabels: [...hiddenLabels], hiddenTags: [...hiddenTags] });

  // ---------- legend ----------
  const legendFor = (pd: PageData | null, pt: typeof cur): { title: string; rows: LegendRow[]; total: string } => {
    const marks = (pd?.measurements ?? []).filter((m) => condById.has(m.condition_id) && !hiddenTags.has(m.tag_id ?? 'none') && (!fActive || prefs.filterMode === 'dim' || pt.match(m)));
    const by = COLOR_BY.find((c) => c.id === prefs.colorBy)!;
    const add = new Map<string, number>(); const ded = new Map<string, number>();
    for (const m of marks) {
      if (hiddenLabels.has(m.condition_id)) continue;
      const k = condById.get(m.condition_id)!.kind; const t = m.deduct ? ded : add; t.set(k, (t.get(k) ?? 0) + m.value * (m.multiplier || 1));
    }
    const list = (t: Map<string, number>) => [...t.entries()].map(([k, v]) => fmt.qty(k as Condition['kind'], v, true)).join(' · ');
    const total = [list(add), ded.size ? `deducts ${list(ded)}` : ''].filter(Boolean).join(' · ') || '—';
    const groups = new Map<string, { name: string; color: string; ms: Measurement[]; swatch: LegendRow['swatch']; c?: Condition; deduct?: boolean; onClick?(): void; off?: boolean }>();
    for (const m of marks) {
      if (prefs.colorBy !== 'label' && hiddenLabels.has(m.condition_id)) continue;
      const c = condById.get(m.condition_id)!;
      let key = ''; let g: { name: string; color: string; swatch: LegendRow['swatch']; c?: Condition; onClick?(): void; off?: boolean };
      switch (prefs.colorBy) {
        case 'subject': key = `s:${c.subject}`; g = { name: c.subject || 'No subject', color: subjectColor(c.subject || '', subjects, prefs.subjFam), swatch: 'dot' }; break;
        case 'review': { const r = m.status || 'none'; key = `r:${r}`; g = { name: r === 'none' ? 'Not reviewed' : REVIEW[r as keyof typeof REVIEW].name, color: REVIEW_COLOR[r], swatch: 'dot' }; break; }
        case 'space': { const s = pt.spaceOf(m); key = `p:${s}`; g = { name: s || 'Not in a space', color: pt.paint.color(m, c), swatch: 'space' }; break; }
        case 'tag': { const t = tags.find((x) => x.id === m.tag_id); key = `t:${t?.id ?? 'none'}`; g = { name: t?.name ?? 'No tag', color: t?.color ?? NO_GROUP_COLOR, swatch: 'dot' }; break; }
        default: key = `l:${c.id}`; g = { name: c.name, color: colorOf(c), swatch: c.kind, c, off: hiddenLabels.has(c.id), onClick: () => setHidden([c.id], !hiddenLabels.has(c.id)) };
      }
      const e = groups.get(key) ?? { ...g, ms: [] }; e.ms.push(m); groups.set(key, e);
    }
    const rows: LegendRow[] = [...groups.entries()].map(([key, g]) => {
      const kinds = new Map<string, number>();
      for (const m of g.ms) { if (hiddenLabels.has(m.condition_id)) continue; const k = condById.get(m.condition_id)!.kind; kinds.set(k, (kinds.get(k) ?? 0) + signed(m)); }
      const qty = prefs.colorBy === 'label' && g.c ? fmt.qty(g.c.kind, g.ms.reduce((t, m) => t + signed(m), 0), true) : [...kinds.entries()].map(([k, v]) => fmt.qty(k as Condition['kind'], v, true)).join(' · ') || plural(g.ms.length, 'mark');
      return { key, name: g.name, color: g.color, swatch: g.swatch, marker: g.c?.marker, qty, off: g.off, onClick: g.onClick, title: g.c ? `${g.name} · click to ${g.off ? 'show' : 'hide'}` : `${g.name} · ${plural(g.ms.length, 'mark')}` };
    }).sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
    return { title: `Legend · ${by.name.toLowerCase()}`, rows, total };
  };

  // ---------- derived view state ----------
  const scaleLabel = data?.scale ? data.scale.label || 'Scaled' : null;
  const showLeft = leftOpen && layout === 'standard';
  const showRight = prefs.showProps && layout !== 'focus';
  const showDrawer = layout !== 'focus' && !drawer.off;
  const info = TOOL_INFO[tool];
  const hint = pendingViewport && tool === 'viewport' ? `Drag around the detail drawn at ${pendingViewport.label}` : tool === 'scale' && !calib ? TOOL_INFO.scale!.hint : info?.hint ?? '';
  const sheetName = drawing ? nameOf(drawing.id, pane.page) : '';
  const dockGroups = useMemo(() => {
    const out: { group: DockTool['group']; tools: DockTool[] }[] = [];
    for (const t of prefs.tools) {
      if (!t.on) continue;
      const d = DOCK_TOOLS.find((x) => x.id === t.id); if (!d) continue;
      const last = out[out.length - 1];
      if (last && last.group === d.group) last.tools.push(d); else out.push({ group: d.group, tools: [d] });
    }
    return out;
  }, [prefs.tools]);
  const leftPanel = prefs.panel;
  const railClick = (id: LeftPanel) => {
    if (layout !== 'standard') { setLayout('standard'); setLeftOpen(true); setPref('panel', id); return; }
    if (leftOpen && leftPanel === id) setLeftOpen(false); else { setLeftOpen(true); setPref('panel', id); }
  };
  const tagCounts = useMemo(() => { const m = new Map<number | 'none', number>(); for (const x of sheetMarks) { const k = x.tag_id ?? 'none'; m.set(k, (m.get(k) ?? 0) + 1); } return m; }, [sheetMarks]);
  const spaceInfo = useMemo(() => {
    const pathOf = new Map<number, string>(); const counts = new Map<string, number>(); const areaText = new Map<number, string>(); let unassigned = 0;
    const sp = cur.spaces;
    for (const s of sp) {
      const a = markAnchor('area', s.points) ?? s.points[0];
      const chain = a ? spacesAt(a, sp.filter((x) => x.id === s.id || polyArea(x.points) > polyArea(s.points))) : [];
      const names = chain.map((x) => x.name || 'Unnamed space');
      if (!chain.some((x) => x.id === s.id)) names.push(s.name || 'Unnamed space');
      pathOf.set(s.id, names.join(' › '));
      const scale = scaleAt(s.points[0], data?.scale ? { sx: data.scale.ft_per_unit, sy: data.scale.ft_per_unit_y ?? data.scale.ft_per_unit } : null,
        (data?.viewports ?? []).map((v) => ({ rect: v.rect, scale: { sx: v.ft_per_unit, sy: v.ft_per_unit_y ?? v.ft_per_unit } })));
      if (scale) areaText.set(s.id, fmt.area(markValue('area', s.points, [], scale)));
    }
    for (const m of sheetMarks) {
      const path = cur.spaceOf(m);
      if (!path) { unassigned += 1; continue; }
      for (const part of new Set(path.split(' › '))) counts.set(part, (counts.get(part) ?? 0) + 1);
    }
    return { pathOf, counts, areaText, unassigned };
  }, [cur, sheetMarks, data, fmt]);
  const toggleFilter = <K extends 'space' | 'tag'>(k: K, v: Filters[K][number]) => {
    const list = filters[k] as unknown[];
    setFilters({ ...filters, [k]: list.includes(v) ? list.filter((x) => x !== v) : [...list, v] });
  };
  const selTotal = (() => {
    const rows = sheetMarks.filter((m) => selection.includes(m.id)); if (!rows.length) return '';
    const by = new Map<string, number>(); for (const m of rows) { const k = condById.get(m.condition_id)!.kind; by.set(k, (by.get(k) ?? 0) + signed(m)); }
    return [...by.entries()].map(([k, v]) => fmt.qty(k as Condition['kind'], v, true)).join(' · ');
  })();
  const labelTool = DRAW_LABEL_TOOLS.has(tool);
  const wsStyle = { '--sel': prefs.selColor, '--lw': `${prefs.lw}px`, '--rw': `${prefs.rw}px` } as React.CSSProperties;
  const activeTag = tags.find((t) => t.id === activeTagId) ?? null;

  const leftAside = showLeft && (
    <>
      {prefs.panelSide === 'right' && <Resizer width={prefs.lw} dir={-1} onWidth={(w) => setPref('lw', w)} />}
      <aside className="st-lpanel">
        {leftPanel === 'pages' && pagesLoaded && (
          <PagesPanel pid={pid} drawings={drawings} pages={pages} current={{ drawingId: pane.drawingId, page: pane.page }}
            onOpen={(d, p) => open(d, p)} onUploaded={(list) => { setDrawings(list); const last = list[list.length - 1]; if (last) open(last.id, 1); }}
            onDeleteDrawing={(id) => { releaseDrawing(id); setDrawings((ds) => ds.filter((d) => d.id !== id)); void loadConditions(); void loadPages(); setUndoStack([]); setRedoStack([]); }}
            onPagesChanged={() => { void loadPages().catch(() => undefined); void loadDrawings().catch(() => undefined); }} onCollapse={() => setLeftOpen(false)} />
        )}
        {leftPanel === 'labels' && (
          <LabelsPanel pid={pid} conditions={conditions} fmt={fmt} colorOf={colorOf} activeLabelId={activeLabelId} onActivate={activateLabel}
            hidden={hiddenLabels} onSetHidden={setHidden} selected={selLabels} onSelect={setSelLabels}
            subjFam={prefs.subjFam} onSubjFam={(s, f) => { setPref('subjFam', (m) => ({ ...m, [s]: f })); setActiveView(null); }}
            sheetQty={sheetQty} scope={prefs.lscope} onScope={(s) => setPref('lscope', s)} sort={prefs.lsort} onSort={(s) => setPref('lsort', s)}
            onPatch={patchLabels} onPatchEach={patchLabelsEach} onSelectMarks={selectMarksOf}
            onChanged={async () => { await loadConditions(); setReloadKeys((k) => k.map((v) => v + 1)); }}
            onLogged={logged} onError={toast} />
        )}
        {leftPanel === 'spaces' && (
          <SpacesPanel spaces={cur.spaces} pathOf={spaceInfo.pathOf} counts={spaceInfo.counts} unassigned={spaceInfo.unassigned} areaText={spaceInfo.areaText}
            filter={filters.space} onFilter={(n) => toggleFilter('space', n)}
            showSpaces={toggles.spaces !== false} onShowSpaces={(v) => setToggles((t) => ({ ...t, spaces: v }))}
            onDraw={() => armTool('space')}
            onRename={(s, name) => {
              const old = s.name || 'Unnamed space';
              if (filters.space.includes(old)) setFiltersState((f) => ({ ...f, space: [...new Set(f.space.map((x) => (x === old ? name : x)))] }));
              void spaceOp({ spaces: { update: [{ id: s.id, name }] }, action: 'space', summary: `Renamed space "${s.name}" to "${name}"` });
            }}
            onColor={(s, color) => void spaceOp({ spaces: { update: [{ id: s.id, color }] }, action: 'space', summary: `Recoloured space "${s.name}"` })}
            onDelete={(s) => {
              const nm = s.name || 'Unnamed space';
              if (!window.confirm(`Delete space "${nm}"? Marks inside it stay.`)) return;
              if (filters.space.includes(nm) && !cur.spaces.some((x) => x.id !== s.id && (x.name || 'Unnamed space') === nm)) setFiltersState((f) => ({ ...f, space: f.space.filter((x) => x !== nm) }));
              void spaceOp({ spaces: { remove: [s.id] }, action: 'delete', summary: `Deleted space "${nm}"` });
            }} />
        )}
        {leftPanel === 'tags' && (
          <TagsPanel tags={tags} counts={tagCounts} activeTagId={activeTagId} onActive={setActiveTagId}
            hidden={hiddenTags} onToggleHidden={(id) => setHiddenTags((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n; })}
            filter={filters.tag} onFilter={(id) => toggleFilter('tag', id)}
            onAdd={addTag} onRename={(t, name) => patchTag(t, { name })} onColor={(t, color) => patchTag(t, { color })} onDelete={deleteTag} />
        )}
        {leftPanel === 'views' && (
          <ViewsPanel active={activeView} saved={prefs.views.filter((v) => v.pid == null || v.pid === pid)} onApply={applyView}
            onSave={(name) => { const v = snapshot(Date.now().toString(36), name); setPref('views', (l) => [...l, v]); setActiveView(v.id); toast(`Saved view "${name}"`, 'ok'); }}
            onUpdate={(id) => { setPref('views', (l) => l.map((v) => (v.id === id ? snapshot(id, v.name) : v))); setActiveView(id); toast('View updated', 'ok'); }}
            onRename={(id, name) => setPref('views', (l) => l.map((v) => (v.id === id ? { ...v, name } : v)))}
            onDelete={(id) => {
              const v = prefs.views.find((x) => x.id === id);
              if (!window.confirm(`Delete the saved view "${v?.name ?? 'view'}"?`)) return;
              setPref('views', (l) => l.filter((x) => x.id !== id)); if (activeView === id) setActiveView(null);
            }} />
        )}
      </aside>
      {prefs.panelSide === 'left' && <Resizer width={prefs.lw} dir={1} onWidth={(w) => setPref('lw', w)} />}
    </>
  );

  const rail = (
    <nav className={`st-rail${prefs.panelSide === 'right' ? ' right' : ''}`}>
      {RAIL.map((r) => (
        <button key={r.id} className={showLeft && leftPanel === r.id ? 'on' : ''} onClick={() => railClick(r.id)} title={r.name}>
          <Icon name={r.icon} size={19} />{r.name}
          {r.id === 'labels' && selLabels.size > 0 && <span className="st-cnt">{selLabels.size}</span>}
          {r.id === 'spaces' && filters.space.length > 0 && <span className="st-cnt">{filters.space.length}</span>}
          {r.id === 'tags' && filters.tag.length > 0 && <span className="st-cnt">{filters.tag.length}</span>}
        </button>
      ))}
      <span className="st-railgap" />
      <button onClick={() => setCust(true)} title="Customise the workspace"><Icon name="sliders" size={19} />Customise</button>
      <button onClick={() => setDlg('help')} title="Keyboard shortcuts (?)"><Icon name="keyboard" size={19} />Keys</button>
    </nav>
  );

  const rightAside = showRight ? (
    <>
      {prefs.panelSide === 'left' && <Resizer width={prefs.rw} dir={-1} onWidth={(w) => setPref('rw', w)} />}
      <aside className="st-rpanel">
        <Inspector tab={prefs.rtab} onTab={(t) => setPref('rtab', t)} onClose={() => setPref('showProps', false)}
          conditions={conditions} condById={condById} tags={tags} fmt={fmt} colorOf={colorOf} data={data} selection={selection}
          spaceOf={cur.spaceOf} activeLabel={activeLabel}
          onUpdate={async (ids, fields, action, summary) => { await canvasRefs.current[activePane]?.updateMarks(ids, fields, action, summary); }}
          onDeleteSelection={() => canvasRefs.current[activePane]?.command('delete')}
          onSelectIds={(ids) => { setTool('select'); canvasRefs.current[activePane]?.select(ids); }}
          onPatchLabel={patchLabels} onEditLabel={setEditLabel}
          sheetName={sheetName} drawingName={drawing?.filename ?? ''} page={pane.page} pageCount={drawing?.page_count || 1}
          scaleLabel={scaleLabel} onScale={() => drawing && setDlg('scale')} onCalibrate={() => drawing && setTool('scale')}
          viewports={data?.viewports ?? []}
          compareOn={!!compare} onCompare={() => (compare ? setCompare(null) : setDlg('compare'))}
          splitOn={panes.length > 1} onSplit={toggleSplit}
          onExport={() => setDlg('export')} onPush={pushToEstimate} onCalc={() => setCalc(true)} />
      </aside>
      {prefs.panelSide === 'right' && <Resizer width={prefs.rw} dir={1} onWidth={(w) => setPref('rw', w)} />}
    </>
  ) : null;

  const center = (
    <section className={`st-center${prefs.dockPos === 'left' ? ' dock-left' : ''}`}>
      <div className={`ws-panes n${panes.length}`}>
        {panes.map((p, i) => {
          const d = paneDrawing(p);
          const pt = paneTools[i] ?? paneTools[0];
          const leg = toggles.legend ? legendFor(paneData[i] ?? null, pt) : null;
          return (
            <div key={i} className="ws-pane">
              {d ? (
                <Canvas ref={(h) => { canvasRefs.current[i] = h; }} pid={pid} drawing={d} page={p.page} conditions={conditions} tags={tags}
                  activeLabel={activeLabel} activeTagId={activeTagId} tool={i === activePane ? tool : 'select'} onTool={setTool}
                  deduct={deduct} snap={toggles.snap} ortho={toggles.ortho} labels={toggles.labels} legend={false} showSpaces={toggles.spaces !== false}
                  hiddenLabels={hiddenLabels} hiddenTags={hiddenTags} markFilter={pt.markFilter} paint={pt.paint}
                  bulk={bulk} onError={toast} onNotice={(m) => toast(m, 'ok')}
                  onCalibrate={(a, b) => { setCalib({ a, b }); setDlg('calibrate'); }} onViewportDrawn={(r) => void viewportDrawn(r)}
                  onSelection={(ids) => { if (i === activePane) setSelection(ids); }}
                  onView={(zz) => setZoom((zs) => { const n = [...zs]; n[i] = zz; return n; })}
                  onPageData={(pd) => setPaneData((ds) => { const n = [...ds]; n[i] = pd; return n; })}
                  hits={i === activePane ? search.hits : []} activeHit={search.active}
                  compare={i === activePane ? compare : null} active={panes.length > 1 && i === activePane} onActivate={() => setActivePane(i)}
                  reloadKey={reloadKeys[i] ?? 0} liveTick={liveTick} />
              ) : (
                <div className="ws-empty">
                  <div>
                    <h2>No drawings yet</h2>
                    <p className="muted">Open Pages on the left and upload PDF or image plan sheets to start your takeoff.</p>
                    <button className="st-btn pri" style={{ margin: '8px auto 0' }} onClick={() => railClick('pages')}><Icon name="upload" size={15} />Open Pages</button>
                  </div>
                </div>
              )}
              {d && leg && (
                <Legend title={leg.title} rows={leg.rows} total={leg.total} corner={prefs.legendCorner} min={prefs.legendMin}
                  onMin={() => setPref('legendMin', (v) => !v)}
                  onCorner={() => setPref('legendCorner', (c) => (c === 'tr' ? 'br' : c === 'br' ? 'bl' : c === 'bl' ? 'tl' : 'tr'))}
                  onClose={() => setToggles((t) => ({ ...t, legend: false }))} />
              )}
              {d && (
                <div className="st-navzoom" onPointerDown={(e) => { e.stopPropagation(); setActivePane(i); }}>
                  <button className="st-ib" disabled={p.page <= 1} onClick={() => { setActivePane(i); open(d.id, 1, i); }} title="First page"><Icon name="first" size={15} /></button>
                  <button className="st-ib" disabled={p.page <= 1} onClick={() => { setActivePane(i); open(d.id, p.page - 1, i); }} title="Previous page (Ctrl+←)"><Icon name="chevL" size={15} /></button>
                  <input value={p.page} aria-label="Page" onChange={(e) => { const n = Number(e.target.value); if (n >= 1 && n <= (d.page_count || 1)) open(d.id, n, i); }} />
                  <span className="num" style={{ minWidth: 0, padding: '0 2px' }}>/ {d.page_count || 1}</span>
                  <button className="st-ib" disabled={p.page >= (d.page_count || 1)} onClick={() => { setActivePane(i); open(d.id, p.page + 1, i); }} title="Next page (Ctrl+→)"><Icon name="chevR" size={15} /></button>
                  <button className="st-ib" disabled={p.page >= (d.page_count || 1)} onClick={() => { setActivePane(i); open(d.id, d.page_count || 1, i); }} title="Last page"><Icon name="last" size={15} /></button>
                  {nameOf(d.id, p.page) && <span className="st-pn" title={nameOf(d.id, p.page)}>{nameOf(d.id, p.page)}</span>}
                  <span className="st-vs" />
                  <button className="st-ib" onClick={() => canvasRefs.current[i]?.zoomBy(1 / 1.25)} title="Zoom out (Ctrl+-)"><Icon name="minus" size={15} /></button>
                  <span className="num" onDoubleClick={() => canvasRefs.current[i]?.zoomTo(1)} title="Double-click for 100%">{Math.round((zoom[i] ?? 1) * 100)}%</span>
                  <button className="st-ib" onClick={() => canvasRefs.current[i]?.zoomBy(1.25)} title="Zoom in (Ctrl+=)"><Icon name="plus" size={15} /></button>
                  <button className="st-ib" onClick={() => canvasRefs.current[i]?.fit()} title="Fit to view (Ctrl+0)"><Icon name="fit" size={15} /></button>
                </div>
              )}
            </div>
          );
        })}
      </div>

      {drawing && (
        <div className="st-aids" onPointerDown={(e) => e.stopPropagation()}>
          <button className={`st-chipbtn${toggles.snap ? ' on' : ''}`} onClick={() => setToggles((t) => ({ ...t, snap: !t.snap }))} title={`Snap to corners, midpoints and edges (${keymap.keyLabel('snap')}; hold Alt to suspend)`}><Icon name="snap" size={15} /><span className="st-t">Snap</span></button>
          <button className={`st-chipbtn${toggles.ortho ? ' on' : ''}`} onClick={() => setToggles((t) => ({ ...t, ortho: !t.ortho }))} title={`Angle lock 0° / 45° / 90° (${keymap.keyLabel('ortho')}; or hold Shift)`}><Icon name="ortho" size={15} /><span className="st-t">Ortho</span></button>
          <span className="st-sep" />
          <button className={`st-chipbtn${toggles.labels ? ' on' : ''}`} onClick={() => setToggles((t) => ({ ...t, labels: !t.labels }))} title={`Quantity pills on marks (${keymap.keyLabel('labels')})`}><Icon name="qty" size={15} /><span className="st-t">Quantities</span></button>
          <button className={`st-chipbtn${toggles.spaces !== false ? ' on' : ''}`} onClick={() => setToggles((t) => ({ ...t, spaces: t.spaces === false }))} title={`Spaces (${keymap.keyLabel('spaces')})`}><Icon name="spaces" size={15} /><span className="st-t">Spaces</span></button>
          <button className={`st-chipbtn${toggles.legend ? ' on' : ''}`} onClick={() => setToggles((t) => ({ ...t, legend: !t.legend }))} title={`Legend (${keymap.keyLabel('legend')})`}><Icon name="legend" size={15} /><span className="st-t">Legend</span></button>
          <span className="st-sep" />
          <button className={`st-chipbtn${prefs.colorBy !== 'label' ? ' on' : ''}`} onClick={(e) => setPop({ k: 'colorBy', at: anchorOf(e.currentTarget) })} title="Colour marks by label, subject, review, space or tag">
            <Icon name="palette" size={15} />Colour: {COLOR_BY.find((c) => c.id === prefs.colorBy)?.name}<Icon name="chevD" size={12} />
          </button>
          <button className={`st-chipbtn${fActive ? ' on' : ''}`} onClick={(e) => setPop({ k: 'filter', at: anchorOf(e.currentTarget) })} title="Filter marks by type, review, tag, space or subject">
            <Icon name="filter" size={15} />Filter{fActive && <span className="st-dot">{filterCount(filters)}</span>}<Icon name="chevD" size={12} />
          </button>
          {selLabels.size > 0 && prefs.focusSelected && (
            <button className="st-chipbtn on" onClick={() => setSelLabels(new Set())} title="Ticked labels are focused; click to clear"><Icon name="solo" size={15} />Focus {selLabels.size}<Icon name="x" size={12} /></button>
          )}
        </div>
      )}

      {fActive && drawing && (
        <div className="st-fbanner" onPointerDown={(e) => e.stopPropagation()}>
          <Icon name="filter" size={14} />
          <span>Showing {keptMarks.length} of {plural(shownMarks.length, 'mark')}{prefs.filterMode === 'dim' ? ' · others dimmed' : ' · others hidden'}</span>
          <button onClick={(e) => setPop({ k: 'filter', at: anchorOf(e.currentTarget) })}>Edit</button>
          <button onClick={() => setFilters(emptyFilters())}>Clear</button>
        </div>
      )}

      {compare && (
        <div className="st-compare" onPointerDown={(e) => e.stopPropagation()}>
          <Icon name="compare" size={15} />
          <span>Comparing with <b>{compare.drawing.filename} p.{compare.page}</b>: <span className="red">red</span> only here, <span className="blue">blue</span> only there</span>
          {(['←', '→', '↑', '↓'] as const).map((k) => (
            <button key={k} className="st-btn sm" title="Nudge the other sheet (Shift = 10)" onClick={(e) => {
              const n = e.shiftKey ? 10 : 1;
              setCompare((c) => c && ({ ...c, dx: c.dx + (k === '←' ? -n : k === '→' ? n : 0), dy: c.dy + (k === '↑' ? -n : k === '↓' ? n : 0) }));
            }}>{k}</button>
          ))}
          <button className="st-btn sm" onClick={() => setCompare(null)}>Close</button>
        </div>
      )}

      {drawing && (
        <div className={`st-dock${prefs.dockPos === 'left' ? ' vertical' : ''}${prefs.dockNames ? ' names' : ''}`} onPointerDown={(e) => e.stopPropagation()}>
          {dockGroups.map((g, gi) => (
            <div key={`${g.group}${gi}`} className="st-g">
              {g.tools.map((t) => (
                <button key={t.id} className={`st-tool${tool === t.id ? ' on' : ''}`} onClick={() => armTool(t.id)}
                  title={`${TOOL_INFO[t.id]?.label ?? t.name} (${keymap.keyLabel(t.id)}) — ${TOOL_INFO[t.id]?.hint ?? ''}`}>
                  <Icon name={t.icon} size={19} />
                  {prefs.dockNames && <small>{t.name}</small>}
                  {!prefs.dockNames && <span className="st-kk">{keymap.keyLabel(t.id)}</span>}
                </button>
              ))}
              {g.group === 'Measure' && (
                <button className={`st-tool danger${deduct ? ' on' : ''}`} onClick={() => setDeduct((x) => !x)} title="Deduct mode: new area and linear marks subtract">
                  <Icon name="deduct" size={19} />{prefs.dockNames && <small>Deduct</small>}
                </button>
              )}
            </div>
          ))}
          <div className="st-g">
            <button className="st-tool st-gear" onClick={() => setCust(true)} title="Customise the dock"><Icon name="gear" size={16} /></button>
          </div>
        </div>
      )}

      {drawing && labelTool && (
        <div className="st-newmark" onPointerDown={(e) => e.stopPropagation()}>
          <span className="st-k">New marks</span>
          <button className="st-chipbtn" onClick={(e) => setPop({ k: 'label', at: anchorOf(e.currentTarget) })} title="Label new marks get">
            {activeLabel ? <><KindIcon c={activeLabel} color={colorOf(activeLabel)} size={16} />{activeLabel.name}</> : 'Pick a label'}<Icon name="chevD" size={12} />
          </button>
          <button className="st-chipbtn" onClick={(e) => setPop({ k: 'tag', at: anchorOf(e.currentTarget) })} title="Tag new marks get">
            <span className="st-tagsw" style={{ background: activeTag?.color ?? '#cbd5e1' }} />{activeTag?.name ?? 'No tag'}<Icon name="chevD" size={12} />
          </button>
          {tool !== 'count' && (
            <button className={`st-chipbtn ded${deduct ? ' on' : ''}`} onClick={() => setDeduct((x) => !x)} title="New marks subtract"><Icon name="deduct" size={14} />Deduct</button>
          )}
        </div>
      )}

      {hint && tool !== 'select' && tool !== 'pan' && (
        <div className="st-hint">{hint}<span> · Esc to stop</span></div>
      )}
    </section>
  );

  return (
    <div className={`ws layout-${layout}${dark ? ' dark' : ''}${prefs.density === 'compact' ? ' compact' : ''}`} style={wsStyle}>
      <TracerBanner statuses={ai} projectId={pid} placement="below-bar" onShow={goToSheet} follow={followTracer} onFollow={setFollowTracer} />
      {/* ---------- top bar ---------- */}
      <header className="st-top">
        <Link to={`/projects/${pid}/overview`} className="st-ib" title="Back to the project"><Icon name="back" size={18} /></Link>
        <span className="st-logo"><Logo /></span>
        <div className="st-proj" title={`${project?.name ?? ''}${sheetName ? ` · ${sheetName}` : ''}`}>
          <b>{project?.name ?? 'Takeoff'}</b>
          <span>{drawing ? `${sheetName || `Page ${pane.page}`} · ${drawing.filename}` : 'No drawings yet'}</span>
        </div>
        <button className="st-ib" disabled={!undoStack.length} onClick={() => void undo()} title={`Undo (${keymap.keyLabel('undo')})`}><Icon name="undo" /></button>
        <button className="st-ib" disabled={!redoStack.length} onClick={() => void redo()} title={`Redo (${keymap.keyLabel('redo')})`}><Icon name="redo" /></button>
        <span className="st-vsep" />
        <div className="st-search">
          <Icon name="search" size={15} />
          <input ref={searchRef} placeholder="Search text on this sheet  Ctrl+F" value={search.q} onChange={(e) => void runSearch(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && search.hits.length) setSearch((s) => ({ ...s, active: (s.active + (e.shiftKey ? s.hits.length - 1 : 1)) % s.hits.length }));
              if (e.key === 'Escape') { setSearch({ q: '', hits: [], active: 0, all: [] }); (e.target as HTMLInputElement).blur(); }
            }} />
          {search.q.trim().length >= 2 && (
            <>
              <span className="st-n">{search.hits.length ? `${search.active + 1}/${search.hits.length}` : '0'}</span>
              <button className="st-ib sm" disabled={!search.hits.length} title="Previous match" onClick={() => setSearch((s) => ({ ...s, active: (s.active + s.hits.length - 1) % s.hits.length }))}><Icon name="chevU" size={14} /></button>
              <button className="st-ib sm" disabled={!search.hits.length} title="Next match" onClick={() => setSearch((s) => ({ ...s, active: (s.active + 1) % s.hits.length }))}><Icon name="chevD" size={14} /></button>
              <button className="st-ib sm" onClick={() => void searchAllPages()} title="Find on every page of this drawing"><Icon name="pages" size={14} /></button>
            </>
          )}
          {search.all.length > 0 && (
            <div className="st-searchall">
              {search.all.map((r) => (
                <button key={r.page} onClick={() => { if (drawing) open(drawing.id, r.page); }}>
                  <span>p.{r.page} {nameOf(drawing?.id ?? null, r.page)}</span> <b>{r.n}</b>
                </button>
              ))}
              <button style={{ color: 'var(--ink-3)' }} onClick={() => setSearch((s) => ({ ...s, all: [] }))}>Close</button>
            </div>
          )}
        </div>
        <div className="st-grow" />
        <button className={`st-scale${scaleLabel ? '' : ' unset'}`} disabled={!drawing} onClick={() => setDlg('scale')} title="Sheet scale"><Icon name="ruler" size={14} />{scaleLabel ?? 'Scale not set'}</button>
        <span className="st-vsep" />
        <button className={`st-ib${compare ? ' on' : ''}`} disabled={!drawing} onClick={() => (compare ? setCompare(null) : setDlg('compare'))} title="Compare with another sheet"><Icon name="compare" /></button>
        <button className={`st-ib${panes.length > 1 ? ' on' : ''}`} onClick={toggleSplit} title={`Split view (${keymap.keyLabel('splitView')})`}><Icon name="split" /></button>
        <button className={`st-ib${layout !== 'standard' ? ' on' : ''}`} onClick={() => setLayout((l) => LAYOUTS[(LAYOUTS.indexOf(l) + 1) % LAYOUTS.length])} title={`Layout: ${layout === 'standard' ? 'all panels' : layout === 'canvas-wide' ? 'wide sheet' : 'focus'} (${keymap.keyLabel('layout')})`}><Icon name="layout" /></button>
        <button className={`st-ib${calc ? ' on' : ''}`} onClick={() => setCalc((x) => !x)} title={`Quick calculator (${keymap.keyLabel('quickCalc')})`}><Icon name="calc" /></button>
        <button className="st-ib" onClick={() => setDlg('export')} title="Export marked-up PDF"><Icon name="download" /></button>
        <button className={`st-ib${cust ? ' on' : ''}`} onClick={() => setCust(true)} title="Customise the workspace"><Icon name="sliders" /></button>
        <button className="st-ib" onClick={() => setDark((x) => !x)} title={dark ? 'Light theme' : 'Dark theme'}><Icon name={dark ? 'sun' : 'moon'} /></button>
        <Link to="/connect" className="st-ib" title="Connect Claude (Tracer)"><Icon name="tracer" /></Link>
        <button className="st-ib" onClick={() => setDlg('help')} title="Keyboard shortcuts (?)"><Icon name="help" /></button>
        <button className="st-btn pri" onClick={() => void pushToEstimate().catch((e) => toast((e as Error).message))} title="Send takeoff quantities to the estimate"><Icon name="push" size={15} />Push to estimate</button>
        <button className="st-who" onClick={() => setDlg('author')} title="Your name on marks and in the activity log"><span className="st-av">{initials(author)}</span>{author || 'Set name'}</button>
      </header>

      {/* ---------- body ---------- */}
      <div className="st-body">
        {prefs.panelSide === 'left' ? <>{rail}{leftAside}{center}{rightAside}</> : <>{rightAside}{center}{leftAside}{rail}</>}
        {!showRight && layout !== 'focus' && (
          <button className="ws-reopen right" style={prefs.panelSide === 'right' ? { left: 0, right: 'auto', borderRadius: '0 8px 8px 0' } : undefined}
            onClick={() => setPref('showProps', true)} title="Show properties"><Icon name={prefs.panelSide === 'right' ? 'chevR' : 'chevL'} size={14} /></button>
        )}
      </div>

      {showDrawer && (
        <BottomDrawer pid={pid} conditions={conditions} tags={tags} drawings={drawings} pages={pages}
          current={{ drawingId: pane.drawingId, page: pane.page }} version={version}
          selectedIds={new Set(selection)} onSelect={(ids) => canvasRefs.current[activePane]?.select(ids)}
          onOpenMark={(m) => {
            const same = pane.drawingId === m.drawing_id && pane.page === m.page;
            open(m.drawing_id, m.page);
            setTool('select');
            setTimeout(() => canvasRefs.current[activePane]?.select([m.id]), same ? 0 : 600);
          }}
          onBulk={async (req) => { const r = await bulk(req); setReloadKeys((k) => k.map((v) => v + 1)); return r; }}
          onUndoActivity={(id) => undo(id)} onRedoActivity={(id) => redo(id)}
          hiddenLabels={hiddenLabels} hiddenTags={hiddenTags}
          onToggleHidden={(kind, id) => {
            if (kind === 'label') setHiddenLabels((h) => { const n = new Set(h); const k = id as number; if (n.has(k)) n.delete(k); else n.add(k); return n; });
            else setHiddenTags((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n; });
          }}
          onPushToEstimate={pushToEstimate}
          collapsed={drawer.collapsed} onToggleCollapsed={() => setDrawer((d) => ({ ...d, collapsed: !d.collapsed }))}
          height={drawer.height} onResize={(h) => setDrawer((d) => ({ ...d, height: h }))} />
      )}

      {/* ---------- status bar ---------- */}
      <footer className="st-status">
        <span className="st-st"><Icon name={DOCK_TOOLS.find((t) => t.id === tool)?.icon ?? 'ruler'} size={13} /><b>{TOOL_INFO[tool]?.label ?? tool}</b></span>
        {activeLabel && <><span className="st-d" /><button className="st-st" onClick={() => railClick('labels')} title="Active label"><KindIcon c={activeLabel} color={colorOf(activeLabel)} size={13} /><b>{activeLabel.name}</b></button></>}
        <span className="st-d" />
        <button className="st-st" onClick={() => railClick('tags')} title="Tag new marks get"><span className="st-tagsw" style={{ background: activeTag?.color ?? '#cbd5e1', width: 8, height: 8 }} />{activeTag?.name ?? 'No tag'}</button>
        {deduct && <><span className="st-d" /><span className="st-st on" style={{ color: 'var(--bad)' }}><Icon name="deduct" size={13} />Deduct on</span></>}
        {selection.length > 0 && <><span className="st-d" /><span className="st-st on"><Icon name="select" size={13} />{plural(selection.length, 'mark')} selected{selTotal ? ` · ${selTotal}` : ''}</span></>}
        <span className="st-grow" />
        {fActive && <><button className="st-st on" onClick={() => setFilters(emptyFilters())} title="Clear filters"><Icon name="filter" size={13} />{keptMarks.length} / {shownMarks.length} shown</button><span className="st-d" /></>}
        <span className="st-st">{plural(sheetMarks.length, 'mark')} on sheet</span>
        <span className="st-d" />
        <button className={`st-st${toggles.snap ? ' on' : ''}`} onClick={() => setToggles((t) => ({ ...t, snap: !t.snap }))}>Snap</button>
        <button className={`st-st${toggles.ortho ? ' on' : ''}`} onClick={() => setToggles((t) => ({ ...t, ortho: !t.ortho }))}>Ortho</button>
        <span className="st-d" />
        <button className="st-st" onClick={() => setCust(true)} title="Number format">{prefs.fmt.len === 'ftin' ? 'ft-in' : prefs.fmt.len === 'ft' ? 'decimal ft' : 'metres'} · {prefs.fmt.area === 'm2' ? 'm²' : prefs.fmt.area}</button>
        <span className="st-d" />
        <button className="st-st" onClick={() => drawing && setDlg('scale')} title="Sheet scale"><Icon name="ruler" size={13} />{scaleLabel ?? 'No scale'}</button>
        <span className="st-st num">{Math.round((zoom[activePane] ?? 1) * 100)}%</span>
        <span className="st-d" />
        <button className="st-st" onClick={() => setDlg('author')}><Icon name="user" size={13} />{author || 'Set your name'}</button>
      </footer>

      {/* ---------- popovers ---------- */}
      {pop?.k === 'colorBy' && (
        <Popover at={pop.at} onClose={() => setPop(null)}>
          <div className="st-ph2">Colour marks by</div>
          {COLOR_BY.map((c) => <MenuItem key={c.id} check={prefs.colorBy === c.id} onClick={() => { setColorBy(c.id); setPop(null); }}>{c.name}<span style={{ color: 'var(--ink-3)', marginLeft: 8 }}>{c.hint}</span></MenuItem>)}
          <div className="st-hr" />
          <MenuItem icon="sliders" onClick={() => { setPop(null); setCust(true); }}>Label colours, weights and formats…</MenuItem>
        </Popover>
      )}
      {pop?.k === 'filter' && (
        <Popover at={pop.at} onClose={() => setPop(null)} wide>
          <FilterBody f={filters} onChange={setFilters} mode={prefs.filterMode} onMode={(m) => setPref('filterMode', m)} subjects={subjects} tags={tags} spaces={spaceNames} />
        </Popover>
      )}
      {pop?.k === 'label' && (
        <Popover at={pop.at} onClose={() => setPop(null)} wide>
          <div className="st-ph2">Draw with</div>
          {conditions.filter((c) => (tool === 'rectangle' ? c.kind !== 'count' : c.kind === tool)).map((c) => (
            <MenuItem key={c.id} check={c.id === activeLabelId} onClick={() => { activateLabel(c.id); if (tool === 'rectangle') setTool('rectangle'); setPop(null); }}>
              {c.subject ? `${c.subject} · ` : ''}{c.name}
            </MenuItem>
          ))}
          <div className="st-hr" />
          <MenuItem icon="plus" onClick={() => { setPop(null); railClick('labels'); }}>New label in the Labels panel…</MenuItem>
        </Popover>
      )}
      {pop?.k === 'tag' && (
        <Popover at={pop.at} onClose={() => setPop(null)}>
          <div className="st-ph2">Tag new marks</div>
          <MenuItem check={activeTagId === null} onClick={() => { setActiveTagId(null); setPop(null); }}>No tag</MenuItem>
          {tags.map((t) => <MenuItem key={t.id} check={activeTagId === t.id} onClick={() => { setActiveTagId(t.id); setPop(null); }}>{t.name}</MenuItem>)}
          <div className="st-hr" />
          <MenuItem icon="plus" onClick={() => { setPop(null); railClick('tags'); }}>Manage tags…</MenuItem>
        </Popover>
      )}

      {cust && (
        <Customise prefs={prefs} set={(k, v) => { if (k === 'colorBy' || k === 'filterMode' || k === 'scheme') setActiveView(null); setPref(k, v); }} reset={resetPrefs} dark={dark} onDark={setDark}
          toggles={{ snap: toggles.snap, ortho: toggles.ortho, labels: toggles.labels, legend: toggles.legend, spaces: toggles.spaces !== false }}
          onToggle={(k, v) => setToggles((t) => ({ ...t, [k]: v }))}
          drawer={!drawer.off} onDrawer={(v) => setDrawer((d) => ({ ...d, off: !v }))}
          keyLabel={(a) => keymap.keyLabel(a as ShortcutAction)} onShortcuts={() => { setCust(false); setDlg('customize'); }} onClose={() => setCust(false)} />
      )}

      {/* ---------- dialogs ---------- */}
      {drawing && (
        <ScaleDialog open={dlg === 'scale'} onClose={() => setDlg(null)} drawing={drawing} page={pane.page} pageCount={drawing.page_count || 1}
          current={data?.scale ?? null} viewports={data?.viewports ?? []}
          onApplyPage={applyPageScale}
          onStartCalibrate={() => { setDlg(null); setTool('scale'); }}
          onStartViewport={(fx, fy, label) => { setDlg(null); setPendingViewport({ fx, fy, label }); setTool('viewport'); }}
          onDeleteViewport={async (id) => { await api(`/viewports/${id}`, { method: 'DELETE' }); reloadAll(); }}
          onCopyToPages={async (pgs) => { await api(`/drawings/${drawing.id}/scales/${pane.page}/copy`, { method: 'POST', json: { pages: pgs } }); reloadAll(); toast(`Scale copied to ${pgs.length} page(s)`, 'ok'); }} />
      )}
      {dlg === 'calibrate' && calib && <CalibrateDialog onCancel={() => { setCalib(null); setDlg(null); }} onSave={saveCalibration} />}
      {dlg === 'compare' && <CompareDialog drawings={drawings} nameOf={nameOf} current={pane} onCancel={() => setDlg(null)}
        onPick={(d, p) => { setCompare({ drawing: d, page: p, dx: 0, dy: 0 }); setDlg(null); }} />}
      {dlg === 'author' && <AuthorDialog value={author} onSave={(v) => { setAuthor(v); setDlg(null); }} onCancel={() => setDlg(null)} />}
      <ExportPdfDialog open={dlg === 'export'} onClose={() => setDlg(null)} pid={pid} drawings={drawings} pages={pages} conditions={conditions} tags={tags}
        current={{ drawingId: pane.drawingId, page: pane.page }} hiddenLabels={hiddenLabels} />
      <ShortcutsHelp open={dlg === 'help'} onClose={() => setDlg(null)} onCustomize={() => setDlg('customize')} />
      <CustomizeShortcuts open={dlg === 'customize'} onClose={() => setDlg(null)} />
      <QuickCalc open={calc} onClose={() => setCalc(false)} />
      <LabelSettings open={editLabel != null} condition={editLabel != null ? condById.get(editLabel) ?? null : null} pid={pid}
        onClose={() => setEditLabel(null)} onSaved={(aid) => { if (aid) logged(aid); void loadConditions(); }} />

      <div className="ws-toasts">
        {errors.map((e) => <div key={e.id} className={`ws-toast ${e.kind}`} onClick={() => setErrors((x) => x.filter((y) => y.id !== e.id))}>{e.msg}</div>)}
      </div>
    </div>
  );
}


// ---------- small dialogs ----------
function Modal({ title, children, onClose }: { title: string; children: React.ReactNode; onClose(): void }) {
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', k); return () => window.removeEventListener('keydown', k);
  }, [onClose]);
  return (
    <div className="ws-modal-bg" onPointerDown={onClose}>
      <div className="ws-modal" onPointerDown={(e) => e.stopPropagation()}>
        <div className="ws-modal-head"><h3>{title}</h3><button className="btn icon sm" onClick={onClose}>×</button></div>
        {children}
      </div>
    </div>
  );
}

function CalibrateDialog({ onSave, onCancel }: { onSave(ft: number, label: string): void; onCancel(): void }) {
  const [v, setV] = useState('');
  const ft = parseFeet(v);
  return (
    <Modal title="Calibrate scale" onClose={onCancel}>
      <p className="muted small">How long is the line you just picked in real life?</p>
      <input autoFocus placeholder={"e.g. 24'-6\", 24.5, 18\""} value={v} onChange={(e) => setV(e.target.value)}
        onKeyDown={(e) => { if (e.key === 'Enter' && ft && ft > 0) onSave(ft, `Calibrated ${v}`); }} style={{ width: '100%' }} />
      <div className="small muted" style={{ minHeight: 18, marginTop: 6 }}>{v && (ft && ft > 0 ? `= ${ft.toFixed(3)} ft` : 'Could not read that length')}</div>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 10 }}>
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary" disabled={!ft || ft <= 0} onClick={() => ft && onSave(ft, `Calibrated ${v}`)}>Set scale</button>
      </div>
    </Modal>
  );
}

function CompareDialog({ drawings, nameOf, current, onPick, onCancel }: {
  drawings: Drawing[]; nameOf(d: number | null, p: number): string; current: PaneState; onPick(d: Drawing, p: number): void; onCancel(): void;
}) {
  const [d, setD] = useState<number>(drawings.find((x) => x.id !== current.drawingId)?.id ?? current.drawingId ?? drawings[0]?.id ?? 0);
  const [p, setP] = useState(current.page);
  const dr = drawings.find((x) => x.id === d);
  return (
    <Modal title="Compare with another sheet" onClose={onCancel}>
      <p className="muted small">Overlays another sheet on this one: lines only on this sheet show red, lines only on the other show blue, unchanged lines stay dark.</p>
      <label className="field">Drawing
        <select value={d} onChange={(e) => { setD(Number(e.target.value)); setP(1); }}>{drawings.map((x) => <option key={x.id} value={x.id}>{x.filename}</option>)}</select>
      </label>
      <label className="field" style={{ marginTop: 8 }}>Page
        <select value={p} onChange={(e) => setP(Number(e.target.value))}>
          {Array.from({ length: dr?.page_count || 1 }, (_, i) => i + 1).map((n) => <option key={n} value={n}>{n}{nameOf(d, n) ? ` · ${nameOf(d, n)}` : ''}</option>)}
        </select>
      </label>
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary" disabled={!dr} onClick={() => dr && onPick(dr, p)}>Compare</button>
      </div>
    </Modal>
  );
}

function AuthorDialog({ value, onSave, onCancel }: { value: string; onSave(v: string): void; onCancel(): void }) {
  const [v, setV] = useState(value);
  return (
    <Modal title="Your name" onClose={onCancel}>
      <p className="muted small">Shown on your marks and in the activity log so teammates and reviewers know who measured or changed what.
        {!value && ' Set it before you start marking; you can change it any time from the name button in the top bar.'}</p>
      <input autoFocus value={v} onChange={(e) => setV(e.target.value)} onKeyDown={(e) => { if (e.key === 'Enter') onSave(v.trim()); }} style={{ width: '100%' }} />
      <div className="row" style={{ justifyContent: 'flex-end', marginTop: 12 }}>
        <button className="btn" onClick={onCancel}>Cancel</button>
        <button className="btn primary" onClick={() => onSave(v.trim())}>Save</button>
      </div>
    </Modal>
  );
}
