import { useEffect, useMemo, useState } from 'react';
import type { Drawing, PageScale, Viewport } from '../api';
import { fmtFeet, parseFeet } from '../../shared/geometry';
import { isPdf } from './pdfSource';
import { SCALE_PRESETS, describeScale, detectScales, ftPerUnitFromPaper, normalizeScaleText, parseScaleText } from './scaleDetect';
import type { DetectedScale, ParsedScale } from './scaleDetect';
import './pages.css';

export interface ScaleDialogProps {
  open: boolean; onClose(): void;
  drawing: Drawing; page: number; pageCount: number;
  current: PageScale | null; viewports: Viewport[];
  /** Apply to the whole page. */
  onApplyPage(ftPerUnit: number, ftPerUnitY: number | null, label: string): Promise<void>;
  /** Close the dialog and let the user click two points of a known length on the canvas. */
  onStartCalibrate(): void;
  /** Close the dialog and let the user drag a rectangle for a viewport with this scale. */
  onStartViewport(ftPerUnit: number, ftPerUnitY: number | null, label: string): void;
  onDeleteViewport(id: number): Promise<void>;
  onCopyToPages(pages: number[]): Promise<void>;
}

const GROUPS = ['Architectural', 'Engineering', 'Metric'] as const;
const same = (a: number, b: number) => Math.abs(a - b) <= 1e-6 * Math.max(a, b);
const message = (e: unknown) => (e instanceof Error ? e.message : String(e));

/** Paper length in inches from `1/4`, `1 1/2"`, `0.25 in`, `10 mm`, `2 cm`. */
function parsePaperInches(s: string): number | null {
  const t = normalizeScaleText(s).trim();
  const frac = t.match(/^(?:(\d+)[\s-]+)?(\d+)\s*\/\s*(\d+)\s*(?:"|''|IN(?:CH(?:ES)?)?\.?)?$/);
  if (frac) {
    const den = Number(frac[3]);
    return den > 0 ? Number(frac[1] ?? 0) + Number(frac[2]) / den : null;
  }
  const dec = t.match(/^(\d*\.?\d+)\s*(MM|CM|"|''|IN(?:CH(?:ES)?)?\.?)?$/);
  if (!dec) return null;
  const v = Number(dec[1]);
  if (!Number.isFinite(v)) return null;
  return dec[2] === 'MM' ? v / 25.4 : dec[2] === 'CM' ? v / 2.54 : v;
}

/** Real length in feet: anything `parseFeet` reads, or metres (`3 m`, `2.5m`). */
function parseRealFeet(s: string): number | null {
  const t = normalizeScaleText(s).trim();
  const metres = t.match(/^(\d*\.?\d+)\s*M$/);
  if (metres) return Number(metres[1]) * 3.280839895;
  return parseFeet(t);
}

/** Page numbers from `1-5, 8`, kept inside 1..max, without duplicates. Null when the text cannot be read. */
export function parsePageRanges(text: string, max: number): number[] | null {
  const out = new Set<number>();
  for (const part of text.split(/[,;\s]+/).filter(Boolean)) {
    const m = part.match(/^(\d+)(?:\s*[-–]\s*(\d+))?$/);
    if (!m) return null;
    const a = Number(m[1]); const b = Number(m[2] ?? m[1]);
    for (let n = Math.min(a, b); n <= Math.max(a, b) && n <= max; n++) if (n >= 1) out.add(n);
  }
  return [...out].sort((a, b) => a - b);
}

function ScaleChooser({ value, onChange }: { value: ParsedScale | null; onChange(v: ParsedScale | null): void }) {
  const [filter, setFilter] = useState('');
  const [paper, setPaper] = useState('');
  const [real, setReal] = useState('');
  const [free, setFree] = useState('');
  const needle = normalizeScaleText(filter).replace(/\s/g, '');
  const shown = useMemo(
    () => SCALE_PRESETS.filter((p) => !needle || p.label.replace(/\s/g, '').includes(needle) || p.group.toUpperCase().includes(needle)),
    [needle],
  );

  const pairState = (() => {
    if (!paper.trim() && !real.trim()) return 'empty';
    const p = parsePaperInches(paper); const r = parseRealFeet(real);
    return p && p > 0 && r && r > 0 ? 'ok' : paper.trim() && real.trim() ? 'bad' : 'partial';
  })();
  const usePair = (paperText: string, realText: string) => {
    setPaper(paperText); setReal(realText); setFree('');
    const p = parsePaperInches(paperText); const r = parseRealFeet(realText);
    if (p && p > 0 && r && r > 0) {
      const shownPaper = normalizeScaleText(paperText).trim().replace(/\s*(?:"|''|IN(?:CH(?:ES)?)?\.?)$/, '');
      const unit = /MM$|CM$/.test(shownPaper) ? '' : '"';
      onChange({ label: `${shownPaper.toLowerCase()}${unit} = ${fmtFeet(r)}`, ftPerUnit: ftPerUnitFromPaper(p, r) });
    } else onChange(null);
  };
  const useFree = (text: string) => {
    setFree(text); setPaper(''); setReal('');
    onChange(text.trim() ? parseScaleText(text) : null);
  };

  return (
    <div className="pg-chooser">
      <input className="pg-wide" placeholder="Filter standard scales" value={filter} onChange={(e) => setFilter(e.target.value)} />
      <div className="pg-presets">
        {GROUPS.map((g) => {
          const items = shown.filter((p) => p.group === g);
          if (!items.length) return null;
          return (
            <div key={g}>
              <div className="pg-group-name">{g}</div>
              <div className="pg-chips">
                {items.map((p) => (
                  <button
                    key={p.label} type="button"
                    className={`btn sm${value && same(value.ftPerUnit, p.ftPerUnit) ? ' on' : ''}`}
                    onClick={() => { setPaper(''); setReal(''); setFree(''); onChange({ label: p.label, ftPerUnit: p.ftPerUnit }); }}
                  >{p.label}</button>
                ))}
              </div>
            </div>
          );
        })}
        {!shown.length && <div className="muted small">No standard scale matches that filter.</div>}
      </div>
      <div className="pg-group-name">Custom</div>
      <div className="row">
        <input className="pg-len" placeholder="On paper, e.g. 1/4 in" value={paper} onChange={(e) => usePair(e.target.value, real)} aria-label="Length on paper" />
        <span>=</span>
        <input className="pg-len" placeholder="Real, e.g. 1 ft" value={real} onChange={(e) => usePair(paper, e.target.value)} aria-label="Real length" />
        <span className="muted small">or</span>
        <input className="pg-free" placeholder={'Type a scale: 1/8" = 1\'-0" or 1:100'} value={free} onChange={(e) => useFree(e.target.value)} aria-label="Scale as text" />
      </div>
      {pairState === 'bad' && <div className="pg-err small">Enter the paper length as inches (1/4, 0.5 in) or mm, and the real length as feet and inches (10', 2'-6") or metres.</div>}
      {free.trim() && !value && <div className="pg-err small">That is not a scale this app can read yet.</div>}
    </div>
  );
}

export default function ScaleDialog(p: ScaleDialogProps) {
  const { open, onClose, drawing, page, pageCount, current, viewports } = p;
  const [detected, setDetected] = useState<DetectedScale[] | null>(null);
  const [detectError, setDetectError] = useState('');
  const [picked, setPicked] = useState<ParsedScale | null>(null);
  const [splitY, setSplitY] = useState(false);
  const [pickedY, setPickedY] = useState<ParsedScale | null>(null);
  const [target, setTarget] = useState<'page' | 'viewport'>('page');
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState('');
  const [copyText, setCopyText] = useState('');
  const [copyNote, setCopyNote] = useState('');
  const pdf = isPdf(drawing);

  useEffect(() => {
    if (!open) return undefined;
    setPicked(null); setPickedY(null); setSplitY(false); setTarget('page'); setError(''); setCopyText(''); setCopyNote('');
    setDetected(null); setDetectError('');
    let live = true;
    detectScales(drawing, page)
      .then((found) => { if (live) setDetected(found); })
      .catch((e: unknown) => { if (live) { setDetected([]); setDetectError(message(e)); } });
    return () => { live = false; };
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, drawing.id, page]);

  useEffect(() => {
    if (!open) return undefined;
    const onKey = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', onKey, true);
    return () => window.removeEventListener('keydown', onKey, true);
  }, [open, onClose]);

  if (!open) return null;

  const needsY = splitY && !pickedY;
  const apply = async (s: ParsedScale) => {
    if (needsY) { setError('Pick the vertical scale too, or untick "Different vertical scale".'); return; }
    const fy = splitY && pickedY ? pickedY.ftPerUnit : null;
    const label = fy && pickedY ? `${s.label} across / ${pickedY.label} up` : s.label;
    setError('');
    if (target === 'viewport') { p.onStartViewport(s.ftPerUnit, fy, label); return; }
    setSaving(true);
    try { await p.onApplyPage(s.ftPerUnit, fy, label); onClose(); } catch (e) { setError(message(e)); } finally { setSaving(false); }
  };
  const removeViewport = async (id: number) => {
    setSaving(true); setError('');
    try { await p.onDeleteViewport(id); } catch (e) { setError(message(e)); } finally { setSaving(false); }
  };
  const copyPages = parsePageRanges(copyText, pageCount)?.filter((n) => n !== page) ?? null;
  const copy = async () => {
    if (!copyPages?.length) return;
    setSaving(true); setError(''); setCopyNote('');
    try {
      await p.onCopyToPages(copyPages);
      setCopyNote(`Copied to ${copyPages.length} page${copyPages.length === 1 ? '' : 's'}.`); setCopyText('');
    } catch (e) { setError(message(e)); } finally { setSaving(false); }
  };
  const scaleName = (s: { label: string; ft_per_unit: number; ft_per_unit_y: number | null }) =>
    s.label || (s.ft_per_unit_y ? `${describeScale(s.ft_per_unit)} across / ${describeScale(s.ft_per_unit_y)} up` : describeScale(s.ft_per_unit));

  return (
    <div className="pg-overlay" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="pg-modal" role="dialog" aria-modal="true" aria-label="Page scale">
        <div className="pg-modal-head">
          <div>
            <h2>Scale for page {page}</h2>
            <div className="small muted">
              Current: {current ? <span className="badge ok">{scaleName(current)}</span> : <span className="badge warn">Not set</span>}
            </div>
          </div>
          <span className="spacer" />
          <button type="button" className="btn icon" onClick={onClose} aria-label="Close">×</button>
        </div>

        <div className="pg-modal-body">
          {error && <div className="pg-err">{error}</div>}

          <section>
            <h3>Apply to</h3>
            <div className="row">
              <label className="pg-check"><input type="radio" name="pg-target" checked={target === 'page'} onChange={() => setTarget('page')} /> The whole page</label>
              <label className="pg-check"><input type="radio" name="pg-target" checked={target === 'viewport'} onChange={() => setTarget('viewport')} /> A viewport area on this sheet</label>
            </div>
            {target === 'viewport' && <div className="small muted">After you choose a scale, drag a rectangle around the detail that uses it.</div>}
          </section>

          {pdf ? (
            <>
              <section>
                <h3>Found on this sheet</h3>
                {detected === null && <div className="row small muted"><span className="pg-spin" /> Reading the sheet text…</div>}
                {detected !== null && detected.length === 0 && (
                  <div className="small muted">
                    {detectError
                      ? `The sheet text could not be read (${detectError}).`
                      : 'No scale text was found on this sheet. It may be a scanned drawing; choose a scale below or calibrate from a known dimension.'}
                  </div>
                )}
                {detected?.map((d) => (
                  <div key={d.label} className={`pg-found${picked && same(picked.ftPerUnit, d.ftPerUnit) ? ' on' : ''}`} onClick={() => setPicked({ label: d.label, ftPerUnit: d.ftPerUnit })}>
                    <span className="pg-found-label">{d.label}</span>
                    {current && same(current.ft_per_unit, d.ftPerUnit) && <span className="badge ok">in use</span>}
                    <span className="spacer" />
                    <button type="button" className="btn sm primary" disabled={saving} onClick={(e) => { e.stopPropagation(); void apply({ label: d.label, ftPerUnit: d.ftPerUnit }); }}>
                      {target === 'viewport' ? 'Draw area' : 'Apply'}
                    </button>
                  </div>
                ))}
              </section>

              <section>
                <h3>Standard and custom scales</h3>
                <ScaleChooser key={`x${page}`} value={picked} onChange={setPicked} />
              </section>

              <section>
                <label className="pg-check">
                  <input type="checkbox" checked={splitY} onChange={(e) => setSplitY(e.target.checked)} /> Different vertical scale
                </label>
                {splitY && (
                  <>
                    <div className="small muted">The scale chosen above is used left to right. Choose the scale used top to bottom:</div>
                    <ScaleChooser key={`y${page}`} value={pickedY} onChange={setPickedY} />
                  </>
                )}
              </section>
            </>
          ) : (
            <section>
              <h3>Image sheet</h3>
              <div className="small muted">Images have no paper size, so a printed scale cannot be applied directly. Calibrate from a known dimension instead.</div>
            </section>
          )}

          <section>
            <h3>Calibrate</h3>
            <div className="row">
              <button type="button" className="btn" disabled={saving} onClick={() => p.onStartCalibrate()}>Calibrate from a known dimension</button>
              <span className="small muted">Click the two ends of a dimension line, then type its length.</span>
            </div>
          </section>

          <section>
            <h3>Viewports on this sheet</h3>
            {viewports.length === 0 && <div className="small muted">None. Use a viewport when one detail is drawn at a different scale from the rest of the sheet.</div>}
            {viewports.map((v, i) => (
              <div key={v.id} className="pg-found">
                <span className="pg-found-label">{v.label || `Viewport ${i + 1}`}</span>
                <span className="small muted">{scaleName({ ...v, label: '' })}</span>
                <span className="spacer" />
                <button type="button" className="btn sm danger" disabled={saving} onClick={() => void removeViewport(v.id)}>Delete</button>
              </div>
            ))}
          </section>

          <section>
            <h3>Copy this page&apos;s scale to…</h3>
            <div className="row">
              <input
                className="pg-free" placeholder={`Pages, e.g. 1-5, 8 (of ${pageCount})`} value={copyText} disabled={!current}
                onChange={(e) => { setCopyText(e.target.value); setCopyNote(''); }}
                onKeyDown={(e) => { if (e.key === 'Enter') void copy(); }}
              />
              <button type="button" className="btn" disabled={!current || saving || !copyPages?.length} onClick={() => void copy()}>
                Copy{copyPages?.length ? ` to ${copyPages.length}` : ''}
              </button>
              <button type="button" className="btn sm" disabled={!current || pageCount < 2} onClick={() => { setCopyText(`1-${pageCount}`); setCopyNote(''); }}>All pages</button>
            </div>
            {!current && <div className="small muted">Set a scale on this page first.</div>}
            {current && copyText.trim() && copyPages === null && <div className="pg-err small">Use page numbers and ranges, such as 1-5, 8.</div>}
            {copyNote && <div className="small pg-ok">{copyNote}</div>}
          </section>
        </div>

        <div className="pg-modal-foot">
          <span className="small muted">
            {picked ? <>Selected: <strong>{picked.label}</strong>{splitY && pickedY ? <> across, <strong>{pickedY.label}</strong> up</> : null}</> : 'No scale selected'}
          </span>
          <span className="spacer" />
          <button type="button" className="btn" onClick={onClose}>Cancel</button>
          <button type="button" className="btn primary" disabled={!picked || saving || needsY} onClick={() => { if (picked) void apply(picked); }}>
            {saving ? 'Saving…' : target === 'viewport' ? 'Draw viewport area' : 'Apply to page'}
          </button>
        </div>
      </div>
    </div>
  );
}
