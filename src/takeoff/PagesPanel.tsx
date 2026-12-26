import { useEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, DragEvent, KeyboardEvent, MouseEvent } from 'react';
import { api } from '../api';
import type { Drawing, PageName, PagesInfo } from '../api';
import { isPdf, openPage, pageCount, releaseDrawing } from './pdfSource';
import { detectSheetNames } from './sheetDetect';
import './pages.css';

export interface PagesPanelProps {
  pid: number;
  drawings: Drawing[];
  pages: PagesInfo;
  current: { drawingId: number | null; page: number };
  onOpen(drawingId: number, page: number): void;
  onUploaded(drawings: Drawing[]): void;      // after upload completes (pass the server list)
  onDeleteDrawing(drawingId: number): void;   // after you confirmed with the user and the DELETE succeeded
  onPagesChanged(): void;                     // ask the parent to refetch PagesInfo
  onCollapse(): void;
}

const ROW_H = 18;
const THUMB_PX = 240;
const VIEW_KEY = 'ne.pages.view';
const TRIED_KEY = 'ne.pages.detected';
const FLAGS = [
  { id: 'green', color: '#22c55e' }, { id: 'red', color: '#ef4444' }, { id: 'blue', color: '#3b82f6' },
  { id: 'amber', color: '#f59e0b' }, { id: 'purple', color: '#a855f7' },
];
const flagColor = (flag: string | undefined) => FLAGS.find((f) => f.id === flag)?.color ?? '';
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));
const pageKey = (drawingId: number, page: number) => `${drawingId}:${page}`;

// ----- page counts learned in this session (the parent's drawing list may lag behind) -----
const knownCounts = new Map<number, number>();
const counting = new Set<number>();

// ----- background sheet-name reading: one drawing at a time, never twice -----
type Progress = { drawingId: number; done: number; total: number } | null;
const namesDone: number[] = (() => {
  try { return (JSON.parse(localStorage.getItem(TRIED_KEY) ?? '[]') as unknown[]).map(Number).filter((n) => n > 0); } catch { return []; }
})();
const namesTried = new Set<number>(namesDone);
const rememberTried = (drawingId: number) => {
  if (!namesDone.includes(drawingId)) namesDone.push(drawingId);
  try { localStorage.setItem(TRIED_KEY, JSON.stringify(namesDone.slice(-500))); } catch { /* storage full or blocked */ }
};
const detectAborts = new Map<number, AbortController>();
const progressListeners = new Set<(p: Progress) => void>();
let progressNow: Progress = null;
let detectChain: Promise<void> = Promise.resolve();
function setProgress(p: Progress) { progressNow = p; progressListeners.forEach((l) => l(p)); }
function queueDetect(d: Drawing, total: number, onDone: () => void) {
  namesTried.add(d.id);
  const ctl = new AbortController();
  detectAborts.set(d.id, ctl);
  detectChain = detectChain.then(async () => {
    if (ctl.signal.aborted) return;
    try {
      setProgress({ drawingId: d.id, done: 0, total });
      const found = await detectSheetNames(d, total, (done) => setProgress({ drawingId: d.id, done, total }), ctl.signal);
      if (ctl.signal.aborted) return;
      if (found.length) { await api(`/drawings/${d.id}/pages/detected`, { method: 'POST', json: found }); onDone(); }
      rememberTried(d.id);
    } catch {
      namesTried.delete(d.id);
    } finally {
      detectAborts.delete(d.id); setProgress(null);
    }
  });
}

// ----- thumbnails: cached data URLs, at most two renders at a time -----
const thumbCache = new Map<string, string>();
const thumbInflight = new Map<string, Promise<string | null>>();
const thumbQueue: (() => Promise<void>)[] = [];
let thumbActive = 0;
function pumpThumbs() {
  while (thumbActive < 2 && thumbQueue.length) {
    const job = thumbQueue.shift()!;
    thumbActive++;
    void job().finally(() => { thumbActive--; pumpThumbs(); });
  }
}
function requestThumb(d: Drawing, page: number, stillWanted: () => boolean): Promise<string | null> {
  const key = pageKey(d.id, page);
  const hit = thumbCache.get(key);
  if (hit) return Promise.resolve(hit);
  let pending = thumbInflight.get(key);
  if (!pending) {
    pending = new Promise<string | null>((resolve) => {
      thumbQueue.push(async () => {
        try {
          if (!stillWanted()) { resolve(null); return; }
          const handle = await openPage(d, page);
          const canvas = document.createElement('canvas');
          const ok = await handle.render(canvas, THUMB_PX / handle.width);
          if (!ok) { resolve(null); return; }
          const url = canvas.toDataURL('image/jpeg', 0.8);
          canvas.width = 1; canvas.height = 1;
          thumbCache.set(key, url); resolve(url);
        } catch { resolve(null); } finally { thumbInflight.delete(key); }
      });
      pumpThumbs();
    });
    thumbInflight.set(key, pending);
  }
  return pending;
}

function Thumb({ drawing, page }: { drawing: Drawing; page: number }) {
  const key = pageKey(drawing.id, page);
  const [src, setSrc] = useState<string | null>(() => thumbCache.get(key) ?? null);
  const ref = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = ref.current;
    if (src || !el) return undefined;
    let alive = true; let visible = false; let asked = false;
    const io = new IntersectionObserver((entries) => {
      visible = entries[entries.length - 1].isIntersecting;
      if (!visible || asked) return;
      asked = true;
      void requestThumb(drawing, page, () => alive && visible).then((url) => {
        asked = false;
        if (!alive) return;
        if (url) setSrc(url);
        else if (visible) { io.unobserve(el); io.observe(el); } // skipped while scrolled away: ask again
      });
    }, { rootMargin: '150px' });
    io.observe(el);
    return () => { alive = false; io.disconnect(); };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [key, src]);
  return <div ref={ref} className="pg-thumb">{src ? <img src={src} alt="" draggable={false} /> : <span className="pg-thumb-wait">{page}</span>}</div>;
}

interface PageRow { type: 'page'; key: string; d: Drawing; page: number; name: PageName | undefined; marks: number; scale: string | undefined; label: string }
interface HeadRow { type: 'head'; key: string; d: Drawing; count: number }
type Row = PageRow | HeadRow;

function RenameForm({ row, onSave, onCancel }: { row: PageRow; onSave(sheet: string, title: string): void; onCancel(): void }) {
  const [sheet, setSheet] = useState(row.name?.sheet_number ?? '');
  const [title, setTitle] = useState(row.name?.title ?? '');
  const onKey = (e: KeyboardEvent) => {
    e.stopPropagation();
    if (e.key === 'Enter') onSave(sheet.trim(), title.trim());
    if (e.key === 'Escape') onCancel();
  };
  return (
    <span
      className="pg-rename" onClick={(e) => e.stopPropagation()} onKeyDown={onKey}
      onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) onSave(sheet.trim(), title.trim()); }}
    >
      <input className="pg-rename-num" autoFocus placeholder="No." value={sheet} onChange={(e) => setSheet(e.target.value)} aria-label="Sheet number" />
      <input className="pg-rename-title" placeholder="Sheet title" value={title} onChange={(e) => setTitle(e.target.value)} aria-label="Sheet title" />
    </span>
  );
}

export default function PagesPanel(p: PagesPanelProps) {
  const { pid, drawings, pages, current } = p;
  const [view, setView] = useState<'list' | 'grid'>(() => (localStorage.getItem(VIEW_KEY) === 'grid' ? 'grid' : 'list'));
  const [flagFilter, setFlagFilter] = useState('');
  const [bookmarkedOnly, setBookmarkedOnly] = useState(false);
  const [marksOnly, setMarksOnly] = useState(false);
  const [query, setQuery] = useState('');
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [menu, setMenu] = useState<{ x: number; y: number; row: PageRow } | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [tick, setTick] = useState(0);
  const [progress, setProgressState] = useState<Progress>(progressNow);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(400);
  const [dragOver, setDragOver] = useState(false);
  const scroller = useRef<HTMLDivElement>(null);
  const fileInput = useRef<HTMLInputElement>(null);
  const latest = useRef(p);
  useEffect(() => { latest.current = p; });

  const countOf = (d: Drawing) => d.page_count || knownCounts.get(d.id) || 0;

  useEffect(() => {
    progressListeners.add(setProgressState);
    return () => { progressListeners.delete(setProgressState); };
  }, []);

  // Page counts for newly added drawings.
  useEffect(() => {
    for (const d of drawings) {
      if (d.page_count > 0 || knownCounts.has(d.id) || counting.has(d.id)) continue;
      counting.add(d.id);
      pageCount(d)
        .then(async (n) => {
          knownCounts.set(d.id, n); setTick((t) => t + 1);
          await api(`/drawings/${d.id}`, { method: 'PATCH', json: { page_count: n } });
          latest.current.onPagesChanged();
        })
        .catch((e: unknown) => setError(`Could not open ${d.filename}: ${message(e)}`))
        .finally(() => counting.delete(d.id));
    }
  }, [drawings]);

  // Sheet names for drawings that have none yet. Delayed a little so the open page renders first.
  useEffect(() => {
    const timer = setTimeout(() => {
      for (const d of drawings) {
        const n = d.page_count || knownCounts.get(d.id) || 0;
        if (!n || !isPdf(d) || namesTried.has(d.id)) continue;
        if (pages.names.some((x) => x.drawing_id === d.id && x.sheet_number)) continue;
        queueDetect(d, n, () => latest.current.onPagesChanged());
      }
    }, 1200);
    return () => clearTimeout(timer);
  }, [drawings, pages, tick]);

  const lookups = useMemo(() => ({
    names: new Map(pages.names.map((n) => [pageKey(n.drawing_id, n.page), n])),
    marks: new Map(pages.counts.map((c) => [pageKey(c.drawing_id, c.page), c.n])),
    scales: new Map(pages.scaled.map((s) => [pageKey(s.drawing_id, s.page), s.label || 'Scale set'])),
  }), [pages]);

  const filtering = !!(flagFilter || bookmarkedOnly || marksOnly || query.trim());
  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    const out: Row[] = [];
    for (const d of drawings) {
      const n = d.page_count || knownCounts.get(d.id) || 0;
      const fileHit = !!q && d.filename.toLowerCase().includes(q);
      const mine: PageRow[] = [];
      for (let page = 1; page <= n; page++) {
        const key = pageKey(d.id, page);
        const name = lookups.names.get(key);
        const marks = lookups.marks.get(key) ?? 0;
        if (flagFilter && name?.flag !== flagFilter) continue;
        if (bookmarkedOnly && !name?.bookmarked) continue;
        if (marksOnly && !marks) continue;
        const sheet = name?.sheet_number ?? ''; const title = name?.title ?? '';
        if (q && !fileHit && String(page) !== q && !sheet.toLowerCase().includes(q) && !title.toLowerCase().includes(q)) continue;
        const label = sheet && title ? `${sheet} · ${title}` : sheet || title || `${d.filename} p.${page}`;
        mine.push({ type: 'page', key, d, page, name, marks, scale: lookups.scales.get(key), label });
      }
      if (drawings.length > 1 && (mine.length || !filtering)) out.push({ type: 'head', key: `h${d.id}`, d, count: n });
      out.push(...mine);
    }
    return out;
  // `tick` changes when a page count arrives.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [drawings, lookups, flagFilter, bookmarkedOnly, marksOnly, query, filtering, tick]);
  const rowsRef = useRef(rows);
  useEffect(() => { rowsRef.current = rows; });

  const totalPages = drawings.reduce((t, d) => t + countOf(d), 0);
  const bookmarkCount = pages.names.filter((n) => n.bookmarked).length;
  const usedFlags = new Set(pages.names.map((n) => n.flag).filter(Boolean));
  const currentKey = current.drawingId === null ? '' : pageKey(current.drawingId, current.page);

  useEffect(() => { localStorage.setItem(VIEW_KEY, view); }, [view]);

  useEffect(() => {
    const el = scroller.current;
    if (!el) return undefined;
    const ro = new ResizeObserver(() => setViewH(el.clientHeight));
    ro.observe(el); setViewH(el.clientHeight);
    return () => ro.disconnect();
  }, [view]);

  // Keep the open page in view.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !currentKey) return;
    if (view === 'grid') {
      el.querySelector(`[data-key="${currentKey}"]`)?.scrollIntoView({ block: 'nearest' });
      return;
    }
    const i = rowsRef.current.findIndex((r) => r.key === currentKey);
    if (i < 0) return;
    const top = i * ROW_H;
    if (top < el.scrollTop) el.scrollTop = top;
    else if (top + ROW_H > el.scrollTop + el.clientHeight) el.scrollTop = top + ROW_H - el.clientHeight;
  }, [currentKey, view]);

  useEffect(() => {
    if (!menu) return undefined;
    const close = () => setMenu(null);
    const onKey = (e: globalThis.KeyboardEvent) => { if (e.key === 'Escape') close(); };
    window.addEventListener('mousedown', close);
    window.addEventListener('resize', close);
    window.addEventListener('keydown', onKey);
    return () => { window.removeEventListener('mousedown', close); window.removeEventListener('resize', close); window.removeEventListener('keydown', onKey); };
  }, [menu]);

  const putPage = async (row: PageRow, body: Partial<Pick<PageName, 'sheet_number' | 'title' | 'flag'>> & { bookmarked?: boolean }) => {
    try {
      setError('');
      await api(`/drawings/${row.d.id}/pages/${row.page}`, { method: 'PUT', json: body });
      p.onPagesChanged();
    } catch (e) { setError(message(e)); }
  };

  const upload = async (files: File[]) => {
    const ok = files.filter((f) => /^(application\/pdf|image\/(png|jpeg|webp))$/.test(f.type) || /\.(pdf|png|jpe?g|webp)$/i.test(f.name));
    if (!ok.length) { setError('Only PDF, PNG, JPG and WEBP files can be added.'); return; }
    setError('');
    try {
      let list: Drawing[] = [];
      for (let i = 0; i < ok.length; i += 20) {
        const batch = ok.slice(i, i + 20);
        setBusy(ok.length === 1 ? `Uploading ${ok[0].name}…` : `Uploading files ${i + 1}-${i + batch.length} of ${ok.length}…`);
        const form = new FormData();
        for (const f of batch) form.append('files', f);
        list = await api<Drawing[]>(`/projects/${pid}/drawings`, { method: 'POST', body: form });
      }
      p.onUploaded(list);
    } catch (e) { setError(`Upload failed: ${message(e)}`); } finally { setBusy(''); }
  };

  const removeDrawing = async (d: Drawing) => {
    if (!window.confirm(`Remove "${d.filename}" from this project?\n\nIts marks, scales and page names are removed with it. This cannot be undone.`)) return;
    try {
      setError('');
      detectAborts.get(d.id)?.abort();
      await api(`/drawings/${d.id}`, { method: 'DELETE' });
      releaseDrawing(d.id); knownCounts.delete(d.id);
      for (const k of [...thumbCache.keys()]) if (k.startsWith(`${d.id}:`)) thumbCache.delete(k);
      p.onDeleteDrawing(d.id);
    } catch (e) { setError(message(e)); }
  };

  const redetect = (d: Drawing) => {
    const n = countOf(d);
    if (!n || !isPdf(d) || detectAborts.has(d.id)) return;
    queueDetect(d, n, () => latest.current.onPagesChanged());
  };

  const onKeyDown = (e: KeyboardEvent<HTMLDivElement>) => {
    if (e.key !== 'ArrowUp' && e.key !== 'ArrowDown') return;
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    const list = rows.filter((r): r is PageRow => r.type === 'page');
    if (!list.length) return;
    e.preventDefault();
    const i = list.findIndex((r) => r.key === currentKey);
    const next = i < 0 ? 0 : Math.max(0, Math.min(list.length - 1, i + (e.key === 'ArrowDown' ? 1 : -1)));
    if (list[next].key !== currentKey) p.onOpen(list[next].d.id, list[next].page);
  };

  const openMenu = (e: MouseEvent, row: PageRow) => {
    e.preventDefault(); e.stopPropagation();
    setMenu({ x: Math.min(e.clientX, window.innerWidth - 200), y: Math.min(e.clientY, window.innerHeight - 190), row });
  };
  const saveRename = (row: PageRow, sheet: string, title: string) => {
    setRenaming(null);
    if (sheet !== (row.name?.sheet_number ?? '') || title !== (row.name?.title ?? '')) void putPage(row, { sheet_number: sheet, title });
  };

  const onDrop = (e: DragEvent) => {
    e.preventDefault(); setDragOver(false);
    if (e.dataTransfer.files.length && !busy) void upload([...e.dataTransfer.files]);
  };

  const headRow = (r: HeadRow, style?: CSSProperties) => (
    <div key={r.key} className="pg-head-row" style={style} title={r.d.filename}>
      <span className="pg-head-name">{r.d.filename}</span>
      <span className="pg-head-count">{r.count ? `${r.count} p` : 'opening…'}</span>
      <button type="button" className="pg-ib pg-x" title="Remove this file" aria-label={`Remove ${r.d.filename}`} onClick={() => void removeDrawing(r.d)}>×</button>
    </div>
  );
  const indicators = (r: PageRow) => (
    <>
      {!!r.name?.bookmarked && <span className="pg-mark pg-bm" title="Bookmarked">★</span>}
      {r.marks > 0 && <span className="pg-mark pg-has-marks" title={`${r.marks} mark${r.marks === 1 ? '' : 's'} on this page`} />}
      {r.scale && <span className="pg-mark pg-has-scale" title={`Scale: ${r.scale}`} />}
    </>
  );
  const rowStyle = (r: PageRow, base?: CSSProperties): CSSProperties => ({ ...base, '--pg-flag': flagColor(r.name?.flag) || 'transparent' } as CSSProperties);

  const listRow = (r: PageRow, style: CSSProperties) => (
    <div
      key={r.key} data-key={r.key} style={rowStyle(r, style)} title={r.label}
      className={`pg-row${r.key === currentKey ? ' cur' : ''}${r.name?.flag ? ' flagged' : ''}`}
      onClick={() => p.onOpen(r.d.id, r.page)} onContextMenu={(e) => openMenu(e, r)}
    >
      <span className="pg-num">{r.page}</span>
      {renaming === r.key
        ? <RenameForm row={r} onSave={(s, t) => saveRename(r, s, t)} onCancel={() => setRenaming(null)} />
        : <span className={`pg-label${r.name?.sheet_number || r.name?.title ? '' : ' unnamed'}`}>{r.label}</span>}
      {indicators(r)}
      <button type="button" className="pg-ib pg-more" title="Page options" aria-label="Page options" onClick={(e) => openMenu(e, r)}>⋯</button>
    </div>
  );

  const first = Math.max(0, Math.floor(scrollTop / ROW_H) - 6);
  const last = Math.min(rows.length, Math.ceil((scrollTop + viewH) / ROW_H) + 6);

  return (
    <div
      className={`pg-panel${dragOver ? ' drop' : ''}`}
      onDragOver={(e) => { if (e.dataTransfer.types.includes('Files')) { e.preventDefault(); setDragOver(true); } }}
      onDragLeave={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setDragOver(false); }}
      onDrop={onDrop}
    >
      <div className="pg-top">
        <span className="pg-title">Pages</span>
        <span className="pg-total">{totalPages}</span>
        <span className="spacer" />
        <button type="button" className={`pg-ib${view === 'list' ? ' on' : ''}`} title="List view" aria-label="List view" onClick={() => setView('list')}>☰</button>
        <button type="button" className={`pg-ib${view === 'grid' ? ' on' : ''}`} title="Thumbnail view" aria-label="Thumbnail view" onClick={() => setView('grid')}>▦</button>
        <button type="button" className="pg-ib" title="Add drawings (PDF, PNG, JPG, WEBP)" aria-label="Add drawings" disabled={!!busy} onClick={() => fileInput.current?.click()}>+</button>
        <button type="button" className="pg-ib" title="Hide pages panel" aria-label="Hide pages panel" onClick={() => p.onCollapse()}>«</button>
        <input
          ref={fileInput} type="file" multiple hidden accept="application/pdf,image/png,image/jpeg,image/webp,.pdf,.png,.jpg,.jpeg,.webp"
          onChange={(e) => { const files = [...(e.target.files ?? [])]; e.target.value = ''; if (files.length) void upload(files); }}
        />
      </div>

      <div className="pg-filters">
        {FLAGS.map((f) => (
          <button
            key={f.id} type="button" title={flagFilter === f.id ? 'Show all pages' : `Show ${f.id} pages`} aria-label={`${f.id} flag filter`} aria-pressed={flagFilter === f.id}
            className={`pg-dot${flagFilter === f.id ? ' on' : ''}${usedFlags.has(f.id) ? '' : ' unused'}`} style={{ background: f.color }}
            onClick={() => setFlagFilter(flagFilter === f.id ? '' : f.id)}
          />
        ))}
        <span className="spacer" />
        <button type="button" className={`pg-chip${bookmarkedOnly ? ' on' : ''}`} aria-pressed={bookmarkedOnly} title="Show bookmarked pages only" onClick={() => setBookmarkedOnly(!bookmarkedOnly)}>★ {bookmarkCount}</button>
        <button type="button" className={`pg-chip${marksOnly ? ' on' : ''}`} aria-pressed={marksOnly} title="Show only pages that have marks" onClick={() => setMarksOnly(!marksOnly)}>Has marks</button>
      </div>
      <div className="pg-search">
        <input type="search" placeholder="Search sheet, title, page or file" value={query} onChange={(e) => setQuery(e.target.value)} aria-label="Search pages" />
      </div>

      {busy && <div className="pg-status"><span className="pg-spin" /> {busy}</div>}
      {progress && <div className="pg-status"><span className="pg-spin" /> Reading sheet names… {progress.done}/{progress.total}</div>}
      {error && <div className="pg-status pg-status-err" onClick={() => setError('')} title="Dismiss">{error}</div>}

      {drawings.length === 0 ? (
        <div className="pg-empty">
          <div>No drawings yet.</div>
          <div>Add PDF or image files with the + button, or drop them here.</div>
        </div>
      ) : rows.length === 0 ? (
        <div className="pg-empty">{filtering ? 'No pages match these filters.' : 'Opening drawings…'}</div>
      ) : view === 'list' ? (
        <div ref={scroller} className="pg-scroll" tabIndex={0} onKeyDown={onKeyDown} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}>
          <div style={{ height: rows.length * ROW_H, position: 'relative' }}>
            {rows.slice(first, last).map((r, i) => {
              const style: CSSProperties = { position: 'absolute', top: (first + i) * ROW_H, left: 0, right: 0, height: ROW_H };
              return r.type === 'head' ? headRow(r, style) : listRow(r, style);
            })}
          </div>
        </div>
      ) : (
        <div ref={scroller} className="pg-scroll pg-grid" tabIndex={0} onKeyDown={onKeyDown}>
          {rows.map((r) => (r.type === 'head' ? headRow(r) : (
            <div
              key={r.key} data-key={r.key} style={rowStyle(r)} title={r.label}
              className={`pg-cell${r.key === currentKey ? ' cur' : ''}${r.name?.flag ? ' flagged' : ''}`}
              onClick={() => p.onOpen(r.d.id, r.page)} onContextMenu={(e) => openMenu(e, r)}
            >
              <Thumb key={r.key} drawing={r.d} page={r.page} />
              <div className="pg-cap">
                <span className="pg-num">{r.page}</span>
                {renaming === r.key
                  ? <RenameForm row={r} onSave={(s, t) => saveRename(r, s, t)} onCancel={() => setRenaming(null)} />
                  : <span className="pg-label">{r.name?.sheet_number || r.name?.title || `p.${r.page}`}</span>}
                {indicators(r)}
                <button type="button" className="pg-ib pg-more" title="Page options" aria-label="Page options" onClick={(e) => openMenu(e, r)}>⋯</button>
              </div>
            </div>
          )))}
        </div>
      )}

      {menu && (
        <div className="pg-menu" style={{ left: menu.x, top: menu.y }} onMouseDown={(e) => e.stopPropagation()} onContextMenu={(e) => e.preventDefault()}>
          <div className="pg-menu-flags">
            <button type="button" className={`pg-dot pg-dot-none${menu.row.name?.flag ? '' : ' on'}`} title="No flag" aria-label="No flag" onClick={() => { void putPage(menu.row, { flag: '' }); setMenu(null); }} />
            {FLAGS.map((f) => (
              <button
                key={f.id} type="button" className={`pg-dot${menu.row.name?.flag === f.id ? ' on' : ''}`} style={{ background: f.color }} title={`Flag ${f.id}`} aria-label={`Flag ${f.id}`}
                onClick={() => { void putPage(menu.row, { flag: f.id }); setMenu(null); }}
              />
            ))}
          </div>
          <button type="button" onClick={() => { void putPage(menu.row, { bookmarked: !menu.row.name?.bookmarked }); setMenu(null); }}>
            {menu.row.name?.bookmarked ? 'Remove bookmark' : 'Bookmark this page'}
          </button>
          <button type="button" onClick={() => { setRenaming(menu.row.key); setMenu(null); }}>Rename…</button>
          <button type="button" disabled={!isPdf(menu.row.d) || detectAborts.has(menu.row.d.id)} onClick={() => { redetect(menu.row.d); setMenu(null); }}>
            Detect sheet names
          </button>
          <button type="button" className="pg-menu-danger" onClick={() => { const d = menu.row.d; setMenu(null); void removeDrawing(d); }}>Remove this file…</button>
        </div>
      )}
    </div>
  );
}
