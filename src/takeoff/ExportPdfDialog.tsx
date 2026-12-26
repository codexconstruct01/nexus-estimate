import { useEffect, useMemo, useRef, useState } from 'react';
import type { Condition, Drawing, PagesInfo, Tag } from '../api';
import { downloadBlob, exportMarkedPdf, parsePageRange } from './exportPdf';
import './drawer.css';

export interface ExportPdfDialogProps {
  open: boolean;
  onClose(): void;
  pid: number;
  drawings: Drawing[];
  pages: PagesInfo;
  conditions: Condition[];
  tags: Tag[];
  current: { drawingId: number | null; page: number };
  hiddenLabels: Set<number>;
}

type PageMode = 'current' | 'marked' | 'range';
const LARGE_EXPORT = 40;

export default function ExportPdfDialog(p: ExportPdfDialogProps) {
  const { open, onClose, pid, drawings, pages, conditions, current, hiddenLabels } = p;
  const [drawingId, setDrawingId] = useState<number | null>(null);
  const [mode, setMode] = useState<PageMode>('current');
  const [range, setRange] = useState('');
  const [withMarks, setWithMarks] = useState(true);
  const [withAnnotations, setWithAnnotations] = useState(true);
  const [labelQty, setLabelQty] = useState(true);
  const [legend, setLegend] = useState(true);
  const [respectHidden, setRespectHidden] = useState(true);
  const [busy, setBusy] = useState(false);
  const [progress, setProgress] = useState({ done: 0, total: 0 });
  const [error, setError] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);
  const abortRef = useRef<AbortController | null>(null);

  // Start every opening from the page the user is looking at.
  useEffect(() => {
    if (!open) return;
    const id = current.drawingId ?? drawings[0]?.id ?? null;
    setDrawingId(id);
    setMode(current.drawingId != null ? 'current' : 'marked');
    setError(null); setDone(null); setProgress({ done: 0, total: 0 });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open]);
  useEffect(() => () => abortRef.current?.abort(), []);

  const drawing = drawings.find((d) => d.id === drawingId) ?? null;
  const isPdfFile = drawing?.mime === 'application/pdf';
  const onCurrent = drawing != null && drawing.id === current.drawingId;
  const markedPages = useMemo(
    () => pages.counts.filter((c) => c.drawing_id === drawingId && c.n > 0).map((c) => c.page).sort((a, b) => a - b),
    [pages.counts, drawingId]);
  const effectiveMode: PageMode = !isPdfFile ? 'current' : mode === 'current' && !onCurrent ? 'marked' : mode;
  const maxPage = drawing && drawing.page_count > 0 ? drawing.page_count : 100000;
  const rangePages = useMemo(() => parsePageRange(range, maxPage), [range, maxPage]);
  const chosen: number[] | null = !drawing ? null
    : !isPdfFile ? [1]
    : effectiveMode === 'current' ? [current.page]
    : effectiveMode === 'marked' ? markedPages
    : rangePages;
  const rangeError = effectiveMode === 'range' && range.trim() !== '' && rangePages === null;
  const hiddenCount = hiddenLabels.size;
  const canRun = !busy && drawing != null && chosen != null && chosen.length > 0 && (withMarks || withAnnotations);

  if (!open) return null;

  const close = () => { abortRef.current?.abort(); onClose(); };
  async function run() {
    if (!drawing || !chosen?.length) return;
    const ctl = new AbortController();
    abortRef.current = ctl;
    setBusy(true); setError(null); setDone(null); setProgress({ done: 0, total: chosen.length });
    try {
      const out = await exportMarkedPdf({
        pid, drawing, pages: chosen, conditions,
        includeMeasurements: withMarks, includeAnnotations: withAnnotations, labelQuantities: labelQty, legend,
        hiddenLabels: respectHidden ? hiddenLabels : new Set<number>(),
        pageTitles: Object.fromEntries(pages.names.filter((n) => n.drawing_id === drawing.id && (n.sheet_number || n.title))
          .map((n) => [n.page, [n.sheet_number, n.title].filter(Boolean).join(' – ')])),
        author: (() => { try { return JSON.parse(localStorage.getItem('ne.author') ?? '""') as string; } catch { return ''; } })(),
        onProgress: (d, t) => setProgress({ done: d, total: t }),
        signal: ctl.signal,
      });
      downloadBlob(out.blob, out.filename);
      setDone(`Saved ${out.filename} (${out.pageCount} page${out.pageCount === 1 ? '' : 's'}).`);
    } catch (e) {
      if ((e as Error).name !== 'AbortError') setError((e as Error).message || 'The export failed.');
    } finally {
      if (abortRef.current === ctl) abortRef.current = null;
      setBusy(false);
    }
  }

  const pct = progress.total ? Math.round((progress.done / progress.total) * 100) : 0;
  return (
    <div className="dr-modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) close(); }}>
      <div className="dr-modal" role="dialog" aria-modal="true" aria-label="Export marked PDF"
        onKeyDown={(e) => { if (e.key === 'Escape' && !busy) close(); }}>
        <div className="dr-modal-head">
          <h2>Export marked PDF</h2>
          <span className="spacer" />
          <button className="btn sm icon" onClick={close} aria-label="Close">✕</button>
        </div>
        <div className="dr-modal-body">
          {drawings.length === 0 ? <div className="empty">This project has no drawings yet.</div> : (
            <>
              <label className="field">Drawing
                <select value={drawingId ?? ''} disabled={busy} onChange={(e) => setDrawingId(Number(e.target.value))}>
                  {drawings.map((d) => <option key={d.id} value={d.id}>{d.filename}</option>)}
                </select>
              </label>

              <fieldset className="dr-fieldset" disabled={busy}>
                <legend>Pages</legend>
                {!isPdfFile ? <div className="muted small">Image drawings have a single page.</div> : (
                  <>
                    <label className="dr-check">
                      <input type="radio" name="dr-pages" checked={effectiveMode === 'current'} disabled={!onCurrent} onChange={() => setMode('current')} />
                      Current page{onCurrent ? ` (${current.page})` : ''}
                    </label>
                    <label className="dr-check">
                      <input type="radio" name="dr-pages" checked={effectiveMode === 'marked'} onChange={() => setMode('marked')} />
                      All pages with marks <span className="muted">({markedPages.length})</span>
                    </label>
                    <label className="dr-check">
                      <input type="radio" name="dr-pages" checked={effectiveMode === 'range'} onChange={() => setMode('range')} />
                      Page range
                      <input className="dr-range" placeholder="1-4, 9" value={range} aria-invalid={rangeError}
                        onFocus={() => setMode('range')} onChange={(e) => setRange(e.target.value)} />
                    </label>
                    {rangeError && <div className="dr-warn-text small">Use page numbers and ranges separated by commas, like 1-4, 9.</div>}
                    {effectiveMode === 'marked' && markedPages.length === 0 && <div className="muted small">No page of this drawing has marks yet.</div>}
                  </>
                )}
              </fieldset>

              <fieldset className="dr-fieldset" disabled={busy}>
                <legend>Include</legend>
                <label className="dr-check"><input type="checkbox" checked={withMarks} onChange={(e) => setWithMarks(e.target.checked)} /> Measurements</label>
                <label className="dr-check"><input type="checkbox" checked={withAnnotations} onChange={(e) => setWithAnnotations(e.target.checked)} /> Annotations</label>
                <label className="dr-check"><input type="checkbox" checked={labelQty} disabled={!withMarks} onChange={(e) => setLabelQty(e.target.checked)} /> Write each mark's quantity next to it</label>
                <label className="dr-check"><input type="checkbox" checked={legend} disabled={!withMarks} onChange={(e) => setLegend(e.target.checked)} /> Legend box on each page (colour, label, page total)</label>
                <label className="dr-check">
                  <input type="checkbox" checked={respectHidden} disabled={!withMarks} onChange={(e) => setRespectHidden(e.target.checked)} />
                  Leave out hidden labels <span className="muted">({hiddenCount} hidden)</span>
                </label>
              </fieldset>

              {chosen != null && chosen.length > LARGE_EXPORT && (
                <div className="dr-warn">
                  {chosen.length} pages selected. A large export runs in your browser and can take a while and use a lot of memory; keep this tab open until it finishes.
                </div>
              )}
              {busy && (
                <div>
                  <div className="dr-progress" role="progressbar" aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct}><div style={{ width: `${pct}%` }} /></div>
                  <div className="muted small">{progress.done < progress.total || progress.total === 0 ? `Drawing page ${Math.min(progress.done + 1, Math.max(progress.total, 1))} of ${Math.max(progress.total, 1)}…` : 'Writing the file…'}</div>
                </div>
              )}
              {error && <div className="dr-error">{error}</div>}
              {done && !busy && <div className="dr-ok">{done}</div>}
            </>
          )}
        </div>
        <div className="dr-modal-foot">
          <span className="muted small">{chosen ? `${chosen.length} page${chosen.length === 1 ? '' : 's'}` : ''}{drawing ? ` · ${drawing.filename.replace(/\.[^.]+$/, '')}-marked.pdf` : ''}</span>
          <span className="spacer" />
          {busy
            ? <button className="btn" onClick={() => abortRef.current?.abort()}>Cancel</button>
            : <button className="btn" onClick={close}>Close</button>}
          <button className="btn primary" disabled={!canRun} onClick={() => void run()}>{busy ? 'Exporting…' : 'Export PDF'}</button>
        </div>
      </div>
    </div>
  );
}
