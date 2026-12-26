/**
 * Right panel of the Studio workspace. Properties: the selected mark(s) with every editable field, or (nothing
 * selected) the active label and a summary of the open sheet. Sheet: scale, viewports and sheet-level actions.
 */
import { useEffect, useState } from 'react';
import type { Condition, MarkStatus, Measurement, PageData, Tag, Viewport } from '../api';
import { REVIEW } from './review';
import { Icon } from './icons';
import { KindIcon, Popover, Stepper, StylePicker, Toggle, anchorOf, type LabelStyle, type PopAnchor } from './StudioUI';
import { REVIEW_COLOR, labelSpec, plural, reportedQty, unitQty, type Format } from './studio';

const signed = (m: Measurement) => (m.deduct ? -1 : 1) * m.value * (m.multiplier || 1);

export interface InspectorProps {
  tab: 'props' | 'sheet'; onTab(t: 'props' | 'sheet'): void;
  onClose(): void;
  conditions: Condition[]; condById: Map<number, Condition>; tags: Tag[];
  fmt: Format; colorOf(c: Condition): string;
  data: PageData | null;
  selection: number[];
  spaceOf(m: Measurement): string;
  activeLabel: Condition | null;
  onUpdate(ids: number[], fields: Partial<Measurement>, action: string, summary: string): Promise<void>;
  onDeleteSelection(): void;
  onSelectIds(ids: number[]): void;
  onPatchLabel(ids: number[], s: LabelStyle): Promise<void>;
  onEditLabel(id: number): void;
  // sheet tab
  sheetName: string; drawingName: string; page: number; pageCount: number;
  scaleLabel: string | null;
  onScale(): void; onCalibrate(): void;
  viewports: Viewport[];
  compareOn: boolean; onCompare(): void;
  splitOn: boolean; onSplit(): void;
  onExport(): void; onPush(): Promise<void>; onCalc(): void;
}

export default function Inspector(p: InspectorProps) {
  return (
    <>
      <div className="st-rtabs">
        <button className={p.tab === 'props' ? 'on' : ''} onClick={() => p.onTab('props')}>Properties</button>
        <button className={p.tab === 'sheet' ? 'on' : ''} onClick={() => p.onTab('sheet')}>Sheet &amp; scale</button>
        <button className="st-ib" title="Hide this panel" onClick={p.onClose}><Icon name="panel" size={16} /></button>
      </div>
      <div className="st-insp">{p.tab === 'props' ? <Props {...p} /> : <SheetTab {...p} />}</div>
    </>
  );
}

function Props(p: InspectorProps) {
  const marks = (p.data?.measurements ?? []).filter((m) => p.selection.includes(m.id));
  if (marks.length === 1) return <OneMark key={marks[0].id} {...p} m={marks[0]} />;
  if (marks.length > 1) return <ManyMarks {...p} marks={marks} />;
  return (
    <>
      {p.activeLabel ? <ActiveLabel {...p} c={p.activeLabel} /> : (
        <div className="st-ih"><div className="st-t"><b>Nothing selected</b><small>Click a mark on the sheet to see and edit it here, or pick a label to draw with.</small></div></div>
      )}
      <SheetSummary {...p} />
    </>
  );
}

/** The server stores UTC ("2026-12-05 21:23:10"); show it in the user's own time zone. */
function localTime(s?: string | null) {
  if (!s) return '';
  const d = new Date(/[zZ]|[+-]\d\d:?\d\d$/.test(s) ? s : `${s.replace(' ', 'T')}Z`);
  if (Number.isNaN(d.getTime())) return s.slice(0, 16).replace('T', ' ');
  const p2 = (n: number) => String(n).padStart(2, '0');
  return `${d.getFullYear()}-${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function Field({ label, children, title }: { label: string; children: React.ReactNode; title?: string }) {
  return <div className="st-fr" title={title}><span>{label}</span><span className="st-v">{children}</span></div>;
}

/** Text that saves on Enter or when it loses focus. */
function TextField({ value, placeholder, onSave, area }: { value: string; placeholder?: string; onSave(v: string): void; area?: boolean }) {
  const [v, setV] = useState(value);
  useEffect(() => setV(value), [value]);
  const save = () => { if (v !== value) onSave(v); };
  const common = {
    value: v, placeholder,
    onChange: (e: React.ChangeEvent<HTMLInputElement | HTMLTextAreaElement>) => setV(e.target.value),
    onBlur: save,
    onKeyDown: (e: React.KeyboardEvent) => { e.stopPropagation(); if (e.key === 'Enter' && !(area && e.shiftKey)) { e.preventDefault(); (e.target as HTMLElement).blur(); /* onBlur saves once */ } if (e.key === 'Escape') setV(value); },
  };
  return area ? <textarea {...common} /> : <input {...common} style={{ width: '100%', maxWidth: 180 }} />;
}

function ReviewButtons({ marks, onSet }: { marks: Measurement[]; onSet(s: MarkStatus): void }) {
  return (
    <div className="st-rev3">
      {(Object.keys(REVIEW) as Exclude<MarkStatus, ''>[]).map((k) => {
        const on = marks.every((m) => m.status === k);
        return (
          <button key={k} className={`${k}${on ? ' on' : ''}`} title={REVIEW[k].hint} onClick={() => onSet(on ? '' : k)}>
            <Icon name={k === 'checked' ? 'check' : k === 'question' ? 'question' : 'alert'} size={14} />{REVIEW[k].name}
          </button>
        );
      })}
    </div>
  );
}

function OneMark(p: InspectorProps & { m: Measurement }) {
  const { m, fmt } = p;
  const c = p.condById.get(m.condition_id);
  const [pop, setPop] = useState<PopAnchor | null>(null);
  if (!c) return null;
  const mult = m.multiplier || 1;
  const qty = m.value * mult;
  const space = p.spaceOf(m);
  const up = (fields: Partial<Measurement>, action: string, summary: string) => void p.onUpdate([m.id], fields, action, summary);
  const sameKind = p.conditions.filter((x) => x.kind === c.kind);
  return (
    <>
      <div className="st-ih">
        <button className="st-kic" style={{ color: p.colorOf(c), cursor: 'pointer' }} title="Label colour and style" onClick={(e) => setPop(anchorOf(e.currentTarget))}><KindIcon c={c} color={p.colorOf(c)} /></button>
        <div className="st-t">
          <b>{m.name || c.name}</b>
          <small>{c.subject ? `${c.subject} · ` : ''}{labelSpec(c, fmt)}</small>
        </div>
      </div>
      <div className="st-big">
        {m.deduct ? '−' : ''}{fmt.qty(c.kind, qty)}
        <small>{mult !== 1 ? `${fmt.qty(c.kind, m.value)} × ${mult}` : m.deduct ? 'deduct' : c.kind === 'linear' && c.height_ft > 0 ? `${fmt.area(qty * c.height_ft)} wall` : ''}</small>
      </div>
      <div className="st-sec">
        <h4>Measure</h4>
        <Field label="Label">
          <select value={c.id} onChange={(e) => { const to = p.condById.get(Number(e.target.value)); if (to) up({ condition_id: to.id }, 'relabel', `Moved 1 mark to ${to.name}`); }}>
            {sameKind.map((x) => <option key={x.id} value={x.id}>{x.subject ? `${x.subject} / ` : ''}{x.name}</option>)}
          </select>
        </Field>
        {c.kind === 'linear' && <Field label="Length"><span className="st-fld">{fmt.len(m.value)}</span></Field>}
        {c.kind === 'linear' && c.height_ft > 0 && <Field label="Height" title="Set on the label"><span className="st-fld">{fmt.len(c.height_ft)}</span></Field>}
        {c.kind === 'linear' && c.height_ft > 0 && <Field label="Wall area"><span className="st-fld">{fmt.area(qty * c.height_ft)}</span></Field>}
        {c.kind === 'area' && <Field label="Area"><span className="st-fld">{fmt.area(m.value)}</span></Field>}
        {c.kind === 'area' && m.perimeter > 0 && <Field label="Perimeter"><span className="st-fld">{fmt.len(m.perimeter)}</span></Field>}
        {c.kind === 'area' && (m.holes?.length ?? 0) > 0 && <Field label="Cutouts"><span className="st-fld">{m.holes.length}</span></Field>}
        <Field label="Repeat" title="Multiplier for identical floors or units">
          <Stepper integer value={mult} min={1} onChange={(v) => up({ multiplier: v }, 'repeat', `Set 1 mark to repeat ×${v}`)} />
        </Field>
        {c.kind !== 'count' && (
          <Field label="Deduct" title="Subtracts from the label total">
            <Toggle on={!!m.deduct} onChange={(v) => up({ deduct: v ? 1 : 0 }, 'deduct', `${v ? 'Made' : 'Unmade'} 1 deduct`)} />
          </Field>
        )}
        <Field label="Tag">
          <select value={m.tag_id ?? ''} onChange={(e) => { const id = e.target.value ? Number(e.target.value) : null; up({ tag_id: id }, 'retag', `Tagged 1 mark ${id ? p.tags.find((t) => t.id === id)?.name : 'none'}`); }}>
            <option value="">No tag</option>
            {p.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field label="Space" title="Typed text overrides the space the mark was drawn in">
          <TextField value={m.space || ''} placeholder={space || 'Not in a space'} onSave={(v) => up({ space: v.trim() }, 'edit', v.trim() ? `Set the space of 1 mark to "${v.trim()}"` : 'Cleared the typed space of 1 mark')} />
        </Field>
      </div>
      <div className="st-sec">
        <h4>Review</h4>
        <ReviewButtons marks={[m]} onSet={(s) => up({ status: s }, 'review', s ? `Marked ${REVIEW[s].name.toLowerCase()}: 1 mark` : 'Cleared review on 1 mark')} />
        {m.status && <div className="st-hint2">{REVIEW[m.status].name} by {m.status_by || 'someone'}{m.status_at ? ` · ${localTime(m.status_at)}` : ''}</div>}
      </div>
      <div className="st-sec">
        <h4>Details</h4>
        <Field label="Name"><TextField value={m.name || ''} placeholder={c.name} onSave={(v) => up({ name: v.trim() }, 'edit', 'Renamed 1 mark')} /></Field>
        <div style={{ marginTop: 6 }}><TextField area value={m.notes || ''} placeholder="Notes for the estimator or reviewer…" onSave={(v) => up({ notes: v }, 'edit', 'Edited the notes of 1 mark')} /></div>
        <Field label="Drawn by"><span>{m.author || '—'}</span></Field>
        <Field label="Created"><span className="num">{localTime(m.created_at)}</span></Field>
      </div>
      <div className="st-sec">
        <div className="st-acts2">
          <button className="st-btn" onClick={() => p.onSelectIds((p.data?.measurements ?? []).filter((x) => x.condition_id === c.id).map((x) => x.id))}><Icon name="select" size={15} />All of this label</button>
          <button className="st-btn" onClick={() => p.onEditLabel(c.id)}><Icon name="gear" size={15} />Label settings</button>
          <button className="st-btn danger" onClick={p.onDeleteSelection}><Icon name="trash" size={15} />Delete mark</button>
        </div>
      </div>
      {pop && (
        <Popover at={pop} onClose={() => setPop(null)} wide>
          <StylePicker labels={[c]} colorOf={p.colorOf} onApply={(s) => void p.onPatchLabel([c.id], s)} />
        </Popover>
      )}
    </>
  );
}

function ManyMarks(p: InspectorProps & { marks: Measurement[] }) {
  const { marks, fmt } = p;
  const ids = marks.map((m) => m.id);
  const kinds = new Set(marks.map((m) => p.condById.get(m.condition_id)?.kind));
  const kind = kinds.size === 1 ? [...kinds][0] : null;
  const by = new Map<string, number>();
  for (const m of marks) { const c = p.condById.get(m.condition_id); if (c) by.set(c.kind, (by.get(c.kind) ?? 0) + signed(m)); }
  const n = marks.length;
  const up = (fields: Partial<Measurement>, action: string, summary: string) => void p.onUpdate(ids, fields, action, summary);
  const labels = new Set(marks.map((m) => m.condition_id));
  return (
    <>
      <div className="st-ih">
        <div className="st-kic" style={{ color: 'var(--accent)' }}><Icon name="select" size={18} /></div>
        <div className="st-t"><b>{plural(n, 'mark')} selected</b><small>{plural(labels.size, 'label')}{kind ? ` · all ${kind}` : ' · mixed types'}</small></div>
      </div>
      <div className="st-big" style={{ fontSize: 18 }}>
        {[...by.entries()].map(([k, v]) => fmt.qty(k as Condition['kind'], v, true)).join(' · ') || '—'}
      </div>
      <div className="st-sec">
        <h4>Change all</h4>
        {kind && (
          <Field label="Label">
            <select value="" onChange={(e) => { const to = p.condById.get(Number(e.target.value)); if (to) up({ condition_id: to.id }, 'relabel', `Moved ${n} marks to ${to.name}`); }}>
              <option value="">Move to label…</option>
              {p.conditions.filter((x) => x.kind === kind).map((x) => <option key={x.id} value={x.id}>{x.subject ? `${x.subject} / ` : ''}{x.name}</option>)}
            </select>
          </Field>
        )}
        <Field label="Tag">
          <select value="" onChange={(e) => {
            const v = e.target.value; if (!v) return; const id = v === 'none' ? null : Number(v);
            up({ tag_id: id }, 'retag', `Tagged ${n} marks ${id ? p.tags.find((t) => t.id === id)?.name : 'none'}`);
          }}>
            <option value="">Set tag…</option><option value="none">No tag</option>
            {p.tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
        </Field>
        <Field label="Repeat" title="Blank when the selected marks have different repeats"><Stepper integer value={marks.every((m) => (m.multiplier || 1) === (marks[0].multiplier || 1)) ? marks[0].multiplier || 1 : NaN} min={1}
          onChange={(v) => up({ multiplier: v }, 'repeat', `Set ${n} marks to repeat ×${v}`)} /></Field>
        {!kinds.has('count') && (
          <Field label="Deduct"><Toggle on={marks.every((m) => m.deduct)} onChange={(v) => up({ deduct: v ? 1 : 0 }, 'deduct', `${v ? 'Made' : 'Unmade'} ${n} deducts`)} /></Field>
        )}
      </div>
      <div className="st-sec">
        <h4>Review</h4>
        <ReviewButtons marks={marks} onSet={(s) => up({ status: s }, 'review', s ? `Marked ${REVIEW[s].name.toLowerCase()}: ${n} marks` : `Cleared review on ${n} marks`)} />
      </div>
      <div className="st-sec">
        <div className="st-acts2">
          <button className="st-btn" onClick={() => p.onSelectIds([])}><Icon name="x" size={15} />Clear selection</button>
          <button className="st-btn danger" onClick={p.onDeleteSelection}><Icon name="trash" size={15} />Delete {n}</button>
        </div>
      </div>
    </>
  );
}

function ActiveLabel(p: InspectorProps & { c: Condition }) {
  const { c, fmt } = p;
  const [pop, setPop] = useState<PopAnchor | null>(null);
  const here = (p.data?.measurements ?? []).filter((m) => m.condition_id === c.id);
  const u = c.report_unit || c.unit;
  const total = u === 'SF' ? fmt.area(c.report_qty) : u === 'LF' ? fmt.lf(c.report_qty) : u === 'EA' ? fmt.count(c.report_qty) : `${fmt.nf(c.report_qty, 2)} ${u}`;
  return (
    <>
      <div className="st-ih">
        <button className="st-kic" style={{ color: p.colorOf(c), cursor: 'pointer' }} title="Colour and style" onClick={(e) => setPop(anchorOf(e.currentTarget))}><KindIcon c={c} color={p.colorOf(c)} /></button>
        <div className="st-t"><b>{c.name}</b><small>Drawing with this label · {c.subject || 'No subject'} · {labelSpec(c, fmt)}</small></div>
      </div>
      <div className="st-big">{total}<small>project · {plural(c.measurements, 'mark')}</small></div>
      <div className="st-sec">
        <h4>On this sheet</h4>
        <Field label="Marks"><span className="num">{here.length}</span></Field>
        <Field label="Measured"><span className="num">{fmt.qty(c.kind, here.reduce((t, m) => t + signed(m), 0), true)}</span></Field>
        {(() => {
          const r = reportedQty(c, here.reduce((t, m) => t + signed(m), 0));
          const differs = r.unit !== c.unit || (c.waste_pct || 0) !== 0;
          return differs ? <Field label="Reported" title="With waste and the label's measure-by, as in the estimate"><span className="num">{unitQty(fmt, r.qty, r.unit)}</span></Field> : null;
        })()}
        <div className="st-acts2" style={{ marginTop: 6 }}>
          <button className="st-btn" disabled={!here.length} onClick={() => p.onSelectIds(here.map((m) => m.id))}><Icon name="select" size={15} />Select its marks</button>
          <button className="st-btn" onClick={() => p.onEditLabel(c.id)}><Icon name="gear" size={15} />Settings</button>
          <button className="st-btn" onClick={(e) => setPop(anchorOf(e.currentTarget))}><Icon name="palette" size={15} />Style</button>
          <button className="st-btn" onClick={() => void p.onPatchLabel([c.id], { locked: c.locked ? 0 : 1 } as LabelStyle)}><Icon name={c.locked ? 'unlock' : 'lock'} size={15} />{c.locked ? 'Unlock' : 'Lock'}</button>
        </div>
      </div>
      {pop && (
        <Popover at={pop} onClose={() => setPop(null)} wide>
          <StylePicker labels={[c]} colorOf={p.colorOf} onApply={(s) => void p.onPatchLabel([c.id], s)} />
        </Popover>
      )}
    </>
  );
}

function SheetSummary(p: InspectorProps) {
  const { fmt } = p;
  const marks = (p.data?.measurements ?? []).filter((m) => p.condById.has(m.condition_id));
  if (!marks.length) return <div className="st-sec"><h4>This sheet</h4><div className="st-hint2" style={{ marginTop: 0 }}>No marks on this sheet yet.</div></div>;
  const rev = { checked: 0, question: 0, fix: 0, none: 0 };
  for (const m of marks) rev[(m.status || 'none') as keyof typeof rev] += 1;
  const subj = new Map<string, Map<number, number>>();
  for (const m of marks) {
    const c = p.condById.get(m.condition_id)!; const k = c.subject || 'No subject';
    const l = subj.get(k) ?? new Map<number, number>(); l.set(c.id, (l.get(c.id) ?? 0) + signed(m)); subj.set(k, l);
  }
  const tot = new Map<string, number>(); const ded = new Map<string, number>();
  for (const m of marks) { const c = p.condById.get(m.condition_id)!; const t = m.deduct ? ded : tot; t.set(c.kind, (t.get(c.kind) ?? 0) + m.value * (m.multiplier || 1)); }
  const list = (t: Map<string, number>) => [...t.entries()].map(([k, v]) => fmt.qty(k as Condition['kind'], v, true)).join(' · ');
  return (
    <>
      <div className="st-sec">
        <h4>This sheet</h4>
        <Field label="Marks"><span className="num">{marks.length}</span></Field>
        <Field label="Adds"><span className="num">{list(tot) || '—'}</span></Field>
        {ded.size > 0 && <Field label="Deducts"><span className="num">−{list(ded)}</span></Field>}
      </div>
      <div className="st-sec">
        <h4>Review progress</h4>
        <div className="st-revbar">
          {(['checked', 'question', 'fix', 'none'] as const).map((k) => <i key={k} style={{ width: `${(rev[k] / marks.length) * 100}%`, background: REVIEW_COLOR[k] }} />)}
        </div>
        <div className="st-revleg">
          {(['checked', 'question', 'fix', 'none'] as const).map((k) => <span key={k}><i style={{ background: REVIEW_COLOR[k] }} />{k === 'none' ? 'Not reviewed' : REVIEW[k].name} {rev[k]}</span>)}
        </div>
      </div>
      <div className="st-sec">
        <h4>By subject</h4>
        {[...subj.entries()].map(([s, labels]) => {
          const rows = [...labels.entries()].map(([id, v]) => ({ c: p.condById.get(id)!, v })).sort((a, b) => Math.abs(b.v) - Math.abs(a.v));
          const max = Math.max(...rows.map((r) => Math.abs(r.v)), 1e-9);
          return (
            <div key={s} className="st-scard">
              <div className="st-hd"><b>{s}</b><span>{plural(rows.length, 'label')}</span></div>
              <div className="st-bars">
                {rows.map(({ c, v }) => (
                  <div key={c.id} className="st-b" title={`${c.name}: select its marks`} onClick={() => p.onSelectIds(marks.filter((m) => m.condition_id === c.id).map((m) => m.id))}>
                    <span className="st-n">{c.name}</span>
                    <span className="st-tr"><i style={{ width: `${(Math.abs(v) / max) * 100}%`, background: p.colorOf(c) }} /></span>
                    <span className="num">{fmt.qty(c.kind, v, true)}</span>
                  </div>
                ))}
              </div>
            </div>
          );
        })}
      </div>
    </>
  );
}

function SheetTab(p: InspectorProps) {
  return (
    <>
      <div className="st-ih">
        <div className="st-kic" style={{ color: 'var(--accent)' }}><Icon name="sheet" size={18} /></div>
        <div className="st-t"><b>{p.sheetName || `Page ${p.page}`}</b><small>{p.drawingName} · page {p.page} of {p.pageCount}</small></div>
      </div>
      <div className="st-sec">
        <h4>Scale</h4>
        <Field label="Sheet scale">
          <button className={`st-scale${p.scaleLabel ? '' : ' unset'}`} onClick={p.onScale}><Icon name="ruler" size={14} />{p.scaleLabel ?? 'Not set'}</button>
        </Field>
        <div className="st-acts2" style={{ marginTop: 6 }}>
          <button className="st-btn" onClick={p.onScale}><Icon name="ruler" size={15} />Set or copy scale…</button>
          <button className="st-btn" onClick={p.onCalibrate}><Icon name="dimension" size={15} />Calibrate from a dimension</button>
        </div>
        {!p.scaleLabel && <div className="st-hint2">Marks on a sheet without a scale show "No scale" and count as zero. Set the scale before measuring.</div>}
      </div>
      <div className="st-sec">
        <h4>Viewports<button onClick={p.onScale}>Add…</button></h4>
        {p.viewports.length ? p.viewports.map((v) => (
          <Field key={v.id} label={v.label || 'Viewport'}><span className="num">{Math.round(v.rect[2] - v.rect[0])} × {Math.round(v.rect[3] - v.rect[1])} pt</span></Field>
        )) : <div className="st-vplist">No detail viewports. Add one where a detail is drawn at another scale.</div>}
      </div>
      <div className="st-sec">
        <h4>Sheet tools</h4>
        <div className="st-acts2">
          <button className={`st-btn${p.compareOn ? ' on' : ''}`} onClick={p.onCompare}><Icon name="compare" size={15} />{p.compareOn ? 'Stop comparing' : 'Compare with a sheet…'}</button>
          <button className={`st-btn${p.splitOn ? ' on' : ''}`} onClick={p.onSplit}><Icon name="split" size={15} />{p.splitOn ? 'Single view' : 'Split view'}</button>
          <button className="st-btn" onClick={p.onExport}><Icon name="download" size={15} />Export marked PDF…</button>
          <button className="st-btn" onClick={() => void p.onPush()}><Icon name="push" size={15} />Push quantities to estimate</button>
          <button className="st-btn" onClick={p.onCalc}><Icon name="calc" size={15} />Quick calculator</button>
        </div>
      </div>
    </>
  );
}
