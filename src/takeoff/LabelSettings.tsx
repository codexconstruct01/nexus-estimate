import { useEffect, useMemo, useState } from 'react';
import { api, num, TRADES } from '../api';
import type { Condition, MarkerShape } from '../api';
import { parseFeet } from '../../shared/geometry';
import { MarkerIcon } from './MarkerIcon';
import './subjects.css';

export const PALETTE = ['#e03131', '#f76707', '#f59f00', '#82c91e', '#2f9e44', '#0ca678', '#1098ad', '#1c7ed6', '#4263eb', '#7048e8', '#ae3ec9', '#d6336c'];
export const SHAPES: MarkerShape[] = ['circle', 'square', 'triangle', 'diamond', 'cross', 'star'];
export const KIND_LABEL = { area: 'Area (SF)', linear: 'Linear (LF)', count: 'Count (EA)' } as const;

type MeasureOpts = Record<'linear' | 'area' | 'count', { id: string; label: string; unit: string }[]>;
let measureCache: MeasureOpts | null = null;

export function ColorPicker({ value, onChange }: { value: string; onChange(c: string): void }) {
  return (
    <div className="sj-palette">
      {PALETTE.map((c) => (
        <button type="button" key={c} className={`sj-pal${c.toLowerCase() === value.toLowerCase() ? ' on' : ''}`} style={{ background: c }}
          onClick={() => onChange(c)} aria-label={`Colour ${c}`} title={c} />
      ))}
      <label className="sj-pal custom" title="Custom colour">
        <input type="color" value={/^#[0-9a-f]{6}$/i.test(value) ? value : '#1c7ed6'} onChange={(e) => onChange(e.target.value)} />
        <span>+</span>
      </label>
    </div>
  );
}

export function ShapePicker({ value, color, onChange }: { value: MarkerShape; color: string; onChange(s: MarkerShape): void }) {
  return (
    <div className="row" style={{ gap: 4 }}>
      {SHAPES.map((s) => (
        <button type="button" key={s} className={`btn sm icon${s === value ? ' on' : ''}`} onClick={() => onChange(s)} title={s} aria-label={s}>
          <MarkerIcon shape={s} color={color} size={14} />
        </button>
      ))}
    </div>
  );
}

export interface LabelSettingsProps {
  open: boolean; condition: Condition | null; pid: number; onClose(): void;
  /** Called after a save; activityId is the logged change (for Ctrl+Z), or null when nothing that is logged changed. */
  onSaved(activityId: number | null): void;
}

/** The name set with "Set name" in the top bar (stored by useLocal as JSON). */
export function currentAuthor() {
  try { return String(JSON.parse(localStorage.getItem('ne.author') ?? '""') ?? ''); } catch { return ''; }
}

export default function LabelSettings({ open, condition, pid, onClose, onSaved }: LabelSettingsProps) {
  const [f, setF] = useState<Record<string, string>>({});
  const [kind, setKind] = useState<Condition['kind']>('area');
  const [color, setColor] = useState('#1c7ed6');
  const [marker, setMarker] = useState<MarkerShape>('circle');
  const [inc, setInc] = useState(true);
  const [lockMarks, setLockMarks] = useState(false);
  const [opts, setOpts] = useState<MeasureOpts | null>(measureCache);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (!open || !condition) return;
    const c = condition;
    setF({
      name: c.name, subject: c.subject, trade: c.trade, height: c.height_ft ? String(c.height_ft) : '', waste: String(c.waste_pct ?? 0),
      depth: String(c.depth_in ?? 0), pitch: String(c.pitch_rise ?? 0), size: String(c.marker_size || 10), measure_by: c.measure_by ?? '',
      mat: String(c.material_rate ?? 0), lab: String(c.labor_rate ?? 0), fr: String(c.freight_rate ?? 0), notes: c.notes ?? '',
    });
    setKind(c.kind); setColor(c.color); setMarker(c.marker); setInc(!!c.include_export); setLockMarks(!!c.locked); setErr('');
    // Reset only when the dialog opens or a different label is shown. The takeoff page refetches
    // conditions in the background (new object, same label); resetting on that wiped what the
    // estimator was typing - digits in Height vanished and Measure by snapped back.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [open, condition?.id]);

  useEffect(() => {
    if (!open || measureCache) return;
    api<MeasureOpts>('/measure-by').then((m) => { measureCache = m; setOpts(m); }).catch(() => { /* fall back to defaults below */ });
  }, [open]);

  useEffect(() => {
    if (!open) return;
    const h = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', h, true);
    return () => window.removeEventListener('keydown', h, true);
  }, [open, onClose]);

  const set = (k: string, v: string) => setF((p) => ({ ...p, [k]: v }));
  const heightFt = f.height?.trim() ? parseFeet(f.height) : 0;
  const kindOpts = useMemo(() => (opts ? opts[kind] : []), [opts, kind]);
  const sameKind = condition ? kind === condition.kind : true;
  // The effective option: explicit, or the default the server would use.
  const effective = useMemo(() => {
    const found = kindOpts.find((o) => o.id === f.measure_by);
    if (found) return found;
    return kind === 'linear' && (heightFt ?? 0) > 0 ? kindOpts[1] : kindOpts[0];
  }, [kindOpts, f.measure_by, kind, heightFt]);

  if (!open || !condition) return null;
  const c = condition;
  const locked = c.measurements > 0;
  const unit = kind === 'area' ? 'SF' : kind === 'linear' ? 'LF' : 'EA';
  const base = sameKind ? c.qty : 0;

  const preview = (() => {
    if (!effective) return '';
    const q = num(base, 2);
    const h = heightFt ?? 0;
    const pitch = Number(f.pitch) || 0;
    const depth = Number(f.depth) || 0;
    switch (effective.id) {
      case 'wall_area': return `Reported = ${q} LF × ${num(h, 2)} ft = ${num(base * h, 2)} SF`;
      case 'sloped': { const k = Math.sqrt(1 + (pitch / 12) ** 2); return `Reported = ${q} SF × ${k.toFixed(4)} (pitch ${pitch}/12) = ${num(base * k, 2)} SF`; }
      case 'volume': return `Reported = ${q} SF × ${num(depth, 2)} in ÷ 12 ÷ 27 = ${num((base * depth) / 12 / 27, 2)} CY`;
      case 'length': return kind === 'count' ? `Reported = ${q} EA × ${num(h, 2)} ft = ${num(base * h, 2)} LF` : `Reported = ${q} LF`;
      default: return `Reported = ${q} ${unit}`;
    }
  })();

  const save = async () => {
    const errs: string[] = [];
    const name = f.name.trim();
    if (!name) errs.push('Name is required.');
    const numField = (key: string, label: string, min = 0): number => {
      const s = (f[key] ?? '').trim();
      if (s === '') return 0;
      const n = Number(s);
      if (!Number.isFinite(n) || n < min) { errs.push(`${label} must be a number of ${min} or more.`); return 0; }
      return n;
    };
    let height = 0;
    if (kind !== 'area') {
      if (f.height.trim()) { const p = parseFeet(f.height); if (p === null || p < 0) errs.push(`Height "${f.height}" is not valid. Try 9, 9'6" or 108".`); else height = p; }
    } else height = c.height_ft;
    const waste = numField('waste', 'Waste %');
    const depth = kind === 'area' ? numField('depth', 'Depth') : c.depth_in;
    const pitch = kind === 'area' ? numField('pitch', 'Pitch') : c.pitch_rise;
    const size = kind === 'count' ? numField('size', 'Marker size', 2) : c.marker_size;
    const mat = numField('mat', 'Material rate'); const lab = numField('lab', 'Labor rate'); const fr = numField('fr', 'Freight rate');
    if (errs.length) { setErr(errs.join(' ')); return; }

    const next: Record<string, unknown> = {
      name, subject: f.subject.trim(), trade: f.trade, color, marker, marker_size: size, height_ft: height, waste_pct: waste, depth_in: depth,
      pitch_rise: pitch, measure_by: kind !== c.kind ? '' : f.measure_by, material_rate: mat, labor_rate: lab, freight_rate: fr,
      notes: f.notes, include_export: inc ? 1 : 0, kind, locked: lockMarks ? 1 : 0,
    };
    const cur: Record<string, unknown> = {
      name: c.name, subject: c.subject, trade: c.trade, color: c.color, marker: c.marker, marker_size: c.marker_size, height_ft: c.height_ft,
      waste_pct: c.waste_pct, depth_in: c.depth_in, pitch_rise: c.pitch_rise, measure_by: c.measure_by, material_rate: c.material_rate,
      labor_rate: c.labor_rate, freight_rate: c.freight_rate, notes: c.notes, include_export: c.include_export ? 1 : 0, kind: c.kind,
      locked: c.locked ? 1 : 0,
    };
    const diff: Record<string, unknown> = {};
    for (const k of Object.keys(next)) if (next[k] !== cur[k]) diff[k] = next[k];
    if (Object.keys(diff).length === 0) { onClose(); return; }
    setBusy(true); setErr('');
    try {
      const r = await api<{ activity_id?: number | null }>(`/conditions/${c.id}`, { method: 'PATCH', json: { ...diff, author: currentAuthor() } });
      onSaved(r?.activity_id ?? null); onClose();
    } catch (e) { setErr((e as Error).message); } finally { setBusy(false); }
  };
  void pid;

  return (
    <div className="sj-modal-back" onMouseDown={(e) => { if (e.target === e.currentTarget) onClose(); }}>
      <div className="sj-modal" role="dialog" aria-label="Label settings" style={{ width: 560 }}
        onKeyDown={(e) => { if (e.key === 'Enter' && (e.target as HTMLElement).tagName === 'INPUT') { e.preventDefault(); save(); } }}>
        <div className="sj-modal-head"><b>Label settings</b><span className="spacer" />
          <button className="btn sm icon" onClick={onClose} aria-label="Close">✕</button></div>
        <div className="sj-modal-body sj-form">
          {err && <div className="sj-err">{err}</div>}
          <label className="field wide">Name<input value={f.name ?? ''} onChange={(e) => set('name', e.target.value)} autoFocus /></label>
          <label className="field">Subject<input value={f.subject ?? ''} onChange={(e) => set('subject', e.target.value)} placeholder="No subject" /></label>
          <label className="field">Trade
            <select value={f.trade ?? ''} onChange={(e) => set('trade', e.target.value)}>
              {!TRADES.includes(f.trade ?? '') && <option value={f.trade}>{f.trade}</option>}
              {TRADES.map((t) => <option key={t}>{t}</option>)}
            </select></label>
          <label className="field">Measurement type
            <select value={kind} disabled={locked} onChange={(e) => { setKind(e.target.value as Condition['kind']); set('measure_by', ''); }}>
              {(Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
            </select>
            {locked && <span className="small">Locked: this label has {c.measurements} mark{c.measurements === 1 ? '' : 's'}.</span>}
          </label>
          <label className="field">Waste %<input inputMode="decimal" value={f.waste ?? ''} onChange={(e) => set('waste', e.target.value)} /></label>
          <div className="field wide">Colour<ColorPicker value={color} onChange={setColor} /></div>
          {kind === 'count' && <>
            <div className="field">Marker shape<ShapePicker value={marker} color={color} onChange={setMarker} /></div>
            <label className="field">Marker size<input inputMode="decimal" value={f.size ?? ''} onChange={(e) => set('size', e.target.value)} /></label>
          </>}
          {kind !== 'area' && <label className="field">Height (ft or ft-in)<input value={f.height ?? ''} onChange={(e) => set('height', e.target.value)} placeholder={`9 or 9'6"`} /></label>}
          {kind === 'area' && <>
            <label className="field">Depth (in)<input inputMode="decimal" value={f.depth ?? ''} onChange={(e) => set('depth', e.target.value)} /></label>
            <label className="field">Pitch (rise per 12)<input inputMode="decimal" value={f.pitch ?? ''} onChange={(e) => set('pitch', e.target.value)} /></label>
          </>}
          <label className="field wide">Measure by
            <select value={effective?.id ?? ''} onChange={(e) => set('measure_by', e.target.value)} disabled={!opts}>
              {kindOpts.map((o) => <option key={o.id} value={o.id}>{o.label} ({o.unit})</option>)}
            </select>
            {preview && <span className="sj-formula">{preview}</span>}
          </label>
          <label className="field">Material $ / {effective?.unit ?? 'unit'}<input inputMode="decimal" value={f.mat ?? ''} onChange={(e) => set('mat', e.target.value)} /></label>
          <label className="field">Labor $ / {effective?.unit ?? 'unit'}<input inputMode="decimal" value={f.lab ?? ''} onChange={(e) => set('lab', e.target.value)} /></label>
          <label className="field">Freight $ / {effective?.unit ?? 'unit'}<input inputMode="decimal" value={f.fr ?? ''} onChange={(e) => set('fr', e.target.value)} /></label>
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}>
            <input type="checkbox" checked={inc} onChange={(e) => setInc(e.target.checked)} /> Include in export</label>
          <label className="field" style={{ flexDirection: 'row', alignItems: 'center', gap: 8 }}
            title="For a finished or checked label: its marks cannot be drawn, moved, reshaped or deleted until unlocked. Notes and tags stay editable.">
            <input type="checkbox" checked={lockMarks} onChange={(e) => setLockMarks(e.target.checked)} /> Lock marks</label>
          <label className="field wide">Notes<textarea rows={3} value={f.notes ?? ''} onChange={(e) => set('notes', e.target.value)} /></label>
        </div>
        <div className="sj-modal-foot">
          <span className="spacer" />
          <button className="btn" onClick={onClose}>Cancel</button>
          <button className="btn primary" disabled={busy} onClick={save}>{busy ? 'Saving…' : 'Save'}</button>
        </div>
      </div>
    </div>
  );
}
