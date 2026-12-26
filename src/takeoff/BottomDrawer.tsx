/**
 * Bottom drawer of the takeoff workspace: page / subject / tag roll-ups, the activity log, the project-wide
 * measurements table (search, filters, grouping, bulk edits) and the trash. All edits go through `onBulk`.
 */
import { memo, useCallback, useDeferredValue, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import type { CSSProperties, MouseEvent as ReactMouseEvent, PointerEvent as ReactPointerEvent, ReactNode } from 'react';
import { api, money, num } from '../api';
import type { ActivityEntry, Annotation, BulkRequest, BulkResult, Condition, Drawing, MarkStatus, Measurement, PagesInfo, Tag } from '../api';
import { REVIEW, REVIEW_ORDER, reviewName } from './review';
import { FIELD_TYPES, fieldText, fieldValue, type FieldContext, type FieldType, type MarkField } from '../../shared/fields';
import { FORMULA_VARS, formulaError } from '../../shared/formula';
import { fmtFeet } from '../../shared/geometry';
import { MarkerIcon } from './MarkerIcon';
import ExportPdfDialog from './ExportPdfDialog';
import './drawer.css';

export interface BottomDrawerProps {
  pid: number;
  conditions: Condition[]; tags: Tag[]; drawings: Drawing[]; pages: PagesInfo;
  current: { drawingId: number | null; page: number };
  /** Bumped by the parent after any change to marks; refetch project marks / activity / trash when it changes. */
  version: number;
  selectedIds: Set<number>;
  onSelect(ids: number[]): void;
  onOpenMark(m: Measurement): void;
  onBulk(req: Omit<BulkRequest, 'author'>): Promise<BulkResult>;
  onUndoActivity(id: number): Promise<void>; onRedoActivity(id: number): Promise<void>;
  hiddenLabels: Set<number>; hiddenTags: Set<number | 'none'>;
  onToggleHidden(kind: 'label' | 'tag', id: number | 'none'): void;
  onPushToEstimate(): Promise<void>;
  collapsed: boolean; onToggleCollapsed(): void;
  height: number; onResize(h: number): void;
}

type TabId = 'page' | 'subjects' | 'bypage' | 'tags' | 'activity' | 'marks' | 'trash';
type Kind = Condition['kind'];
type BulkReq = Omit<BulkRequest, 'author'>;
type RunBulk = (req: BulkReq, okText: string) => Promise<BulkResult | null>;
interface TrashData { measurements: Measurement[]; annotations: Annotation[] }
interface EyeRef { kind: 'label' | 'tag'; id: number | 'none' }

/** One mark joined with its label, tag and page, with everything the tables sort / filter on precomputed. */
interface Row {
  m: Measurement; c: Condition;
  subject: string; subjectRank: number; condRank: number;
  tagKey: number | 'none'; tagName: string; tagColor: string; tagRank: number;
  pageKey: string; pageLabel: string; pageRank: number;
  /** Space shown for the mark: typed on the mark, else the space it was drawn in ('' = none). */
  space: string; spaceAuto: boolean;
  /** Signed quantity with the repeat multiplier applied. */
  signed: number;
  /** value x multiplier, never negative. */
  net: number;
  /** Area perimeter x multiplier (0 for other types). */
  perim: number;
  hay: string;
}
interface Totals { n: number; lf: number; sf: number; ea: number; perim: number }

const TABS_KEY = 'ne.drawer.tab';
const COLS_KEY = 'ne.drawer.columns';
/** Columns the saved column list already knew about; a column added later shows once (if on by default) instead of staying hidden. */
const COLS_KNOWN_KEY = 'ne.drawer.columns.known';
const ADDED_COLS: string[] = ['review'];
const GROUP_KEY = 'ne.drawer.group';
const ROW_H = 26;
const KIND_RANK: Record<Kind, number> = { area: 0, linear: 1, count: 2 };
const KIND_NAME: Record<Kind, string> = { area: 'Area', linear: 'Linear', count: 'Count' };

// ---------- small helpers ----------
const zero = (): Totals => ({ n: 0, lf: 0, sf: 0, ea: 0, perim: 0 });
function addTo(t: Totals, r: Row) {
  t.n += 1;
  if (r.c.kind === 'linear') t.lf += r.signed;
  else if (r.c.kind === 'area') { t.sf += r.signed; if (!r.m.deduct) t.perim += r.perim; } else t.ea += r.signed;
}
const plural = (n: number, word = 'mark') => `${num(n)} ${word}${n === 1 ? '' : 's'}`;
const dec = (v: number, digits: number) => num(v, Number.isInteger(v) ? 0 : digits);
/** Display text for a quantity of one measurement type, plus the exact decimal value for a tooltip. */
function qtyText(kind: Kind, v: number): { text: string; title: string } {
  if (kind === 'linear') return { text: fmtFeet(v), title: `${num(v, 2)} LF` };
  if (kind === 'area') return { text: num(v, 1), title: `${num(v, 2)} SF` };
  return { text: dec(v, 2), title: `${dec(v, 2)} EA` };
}
function labelTotal(kind: Kind, t: Totals) {
  if (kind === 'linear') return { text: fmtFeet(t.lf), title: `${num(t.lf, 2)} LF` };
  if (kind === 'area') return { text: `${num(t.sf, 1)} SF`, title: `${num(t.sf, 2)} SF` };
  return { text: `${dec(t.ea, 2)} EA`, title: '' };
}
/** SQLite timestamps are UTC without a zone marker. */
function parseStamp(s: string | null | undefined) {
  if (!s) return null;
  const d = new Date(/^\d{4}-\d\d-\d\d \d\d:\d\d(:\d\d)?$/.test(s) ? `${s.replace(' ', 'T')}Z` : s);
  return Number.isNaN(d.getTime()) ? null : d;
}
function relTime(s: string | null | undefined) {
  const d = parseStamp(s);
  if (!d) return '';
  const sec = Math.round((Date.now() - d.getTime()) / 1000);
  if (sec < 45) return 'just now';
  if (sec < 3600) return `${Math.max(1, Math.round(sec / 60))} min ago`;
  if (sec < 86400) return `${Math.round(sec / 3600)} h ago`;
  if (sec < 86400 * 14) return `${Math.round(sec / 86400)} d ago`;
  return d.toLocaleDateString(undefined, { year: 'numeric', month: 'short', day: 'numeric' });
}
const fullTime = (s: string | null | undefined) => parseStamp(s)?.toLocaleString() ?? '';
const shortTime = (s: string) => parseStamp(s)?.toLocaleString(undefined, { month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit' }) ?? s;

function readStored<T>(key: string, fallback: T, valid: (v: unknown) => v is T): T {
  try { const raw = localStorage.getItem(key); if (raw === null) return fallback; const v: unknown = JSON.parse(raw); return valid(v) ? v : fallback; } catch { return fallback; }
}
function writeStored(key: string, value: unknown) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage unavailable */ } }

function pageLabeler(drawings: Drawing[], pages: PagesInfo) {
  const names = new Map(pages.names.map((n) => [`${n.drawing_id}:${n.page}`, n]));
  const files = new Map(drawings.map((d) => [d.id, d.filename]));
  return (drawingId: number, page: number) => {
    const n = names.get(`${drawingId}:${page}`);
    const named = [n?.sheet_number, n?.title].filter(Boolean).join(' · ');
    return named || `${files.get(drawingId) ?? 'Drawing'} p.${page}`;
  };
}

// ---------- icons ----------
function Eye({ off }: { off: boolean }) {
  return (
    <svg width="15" height="15" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      <path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8Z" />
      <circle cx="8" cy="8" r="2" />
      {off && <path d="M2.5 2.5l11 11" />}
    </svg>
  );
}
function Chevron({ open }: { open: boolean }) {
  return (
    <svg width="12" height="12" viewBox="0 0 12 12" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"
      style={{ transform: open ? 'rotate(90deg)' : undefined, transition: 'transform 0.12s' }}>
      <path d="M4.5 2.5 8 6l-3.5 3.5" />
    </svg>
  );
}
function KindIcon({ c }: { c: Condition }) {
  if (c.kind === 'count') return <MarkerIcon shape={c.marker} color={c.color} size={13} />;
  return (
    <svg width="14" height="14" viewBox="0 0 14 14" aria-hidden="true" style={{ flex: 'none' }}>
      {c.kind === 'area'
        ? <path d="M2 4.5 8.5 2 12 6.5 9.5 12 3 11Z" fill={c.color} fillOpacity="0.3" stroke={c.color} strokeWidth="1.3" strokeLinejoin="round" />
        : <path d="M2 11.5 6 5l3 3 3-5.5" fill="none" stroke={c.color} strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" />}
    </svg>
  );
}
function EyeButton({ hidden, what, onClick }: { hidden: boolean; what: string; onClick(): void }) {
  return (
    <button type="button" className={`dr-eye${hidden ? ' off' : ''}`} title={hidden ? `Show ${what} on the plan` : `Hide ${what} on the plan`} aria-pressed={hidden}
      onClick={(e) => { e.stopPropagation(); onClick(); }}>
      <Eye off={hidden} />
    </button>
  );
}
function TotalChips({ t }: { t: Totals }) {
  return (
    <span className="dr-chips">
      {t.lf !== 0 && <span className="dr-chip" title={`${num(t.lf, 2)} LF`}>{fmtFeet(t.lf)}</span>}
      {t.sf !== 0 && <span className="dr-chip" title={`${num(t.sf, 2)} SF`}>{num(t.sf, 1)} sq ft</span>}
      {t.ea !== 0 && <span className="dr-chip">{dec(t.ea, 2)} ea</span>}
      {t.perim !== 0 && <span className="dr-chip dim" title="Perimeter of the area marks">{num(t.perim, 1)} LF perim</span>}
    </span>
  );
}

/** A floating panel anchored to the button that opened it; opens towards whichever side has more room. */
function Popover({ rect, onClose, children }: { rect: DOMRect; onClose(): void; children: ReactNode }) {
  useEffect(() => {
    const key = (e: KeyboardEvent) => { if (e.key === 'Escape') onClose(); };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [onClose]);
  const up = rect.top > window.innerHeight / 2;
  const style = {
    left: Math.max(8, Math.min(rect.left, window.innerWidth - 340)),
    ...(up ? { bottom: window.innerHeight - rect.top + 4, maxHeight: rect.top - 12 } : { top: rect.bottom + 4, maxHeight: window.innerHeight - rect.bottom - 12 }),
  };
  return (
    <>
      <div className="dr-pop-back" onMouseDown={onClose} />
      <div className="dr-pop" style={style}>{children}</div>
    </>
  );
}

// ---------- measurements table ----------
type BaseColId = 'shape' | 'subject' | 'label' | 'name' | 'qty' | 'net' | 'unit' | 'repeat' | 'perimeter' | 'tag' | 'page' | 'space' | 'review' | 'notes' | 'author' | 'created';
/** Custom field columns are `f<fieldId>`. */
type ColId = BaseColId | `f${number}`;
interface ColDef { id: ColId; title: string; w: number; num?: boolean; on: boolean; field?: MarkField; allFields?: MarkField[] }
const COLS: (ColDef & { id: BaseColId })[] = [
  { id: 'shape', title: 'Shape', w: 62, on: true },
  { id: 'subject', title: 'Subject', w: 130, on: true },
  { id: 'label', title: 'Label', w: 170, on: true },
  { id: 'name', title: 'Name', w: 150, on: true },
  { id: 'qty', title: 'Qty', w: 100, num: true, on: true },
  { id: 'net', title: 'Net qty', w: 100, num: true, on: false },
  { id: 'unit', title: 'Unit', w: 54, on: true },
  { id: 'repeat', title: 'Repeat', w: 70, num: true, on: true },
  { id: 'perimeter', title: 'Perimeter', w: 96, num: true, on: false },
  { id: 'tag', title: 'Tag', w: 120, on: true },
  { id: 'page', title: 'Page', w: 170, on: true },
  { id: 'space', title: 'Space', w: 120, on: true },
  { id: 'review', title: 'Review', w: 112, on: true },
  { id: 'notes', title: 'Notes', w: 200, on: true },
  { id: 'author', title: 'Author', w: 110, on: false },
  { id: 'created', title: 'Created', w: 130, on: false },
];
const COL_IDS = new Set<string>(COLS.map((c) => c.id));
const isColList = (v: unknown): v is BaseColId[] => Array.isArray(v) && v.every((x) => typeof x === 'string' && COL_IDS.has(x));

type GroupBy = 'tag' | 'subject' | 'space' | 'page' | 'none';
const GROUPS: { id: GroupBy; title: string }[] = [
  { id: 'tag', title: 'Tag → Subject → Label' },
  { id: 'subject', title: 'Subject → Label' },
  { id: 'space', title: 'Space → Label' },
  { id: 'page', title: 'Page' },
  { id: 'none', title: 'None' },
];
const isGroupBy = (v: unknown): v is GroupBy => typeof v === 'string' && GROUPS.some((g) => g.id === v);

interface Level { key(r: Row): string; cmp(a: Row, b: Row): number; head(r: Row): { title: string; color?: string; eye?: EyeRef } }
const L_TAG: Level = {
  key: (r) => `t${r.tagKey}`, cmp: (a, b) => a.tagRank - b.tagRank,
  head: (r) => ({ title: r.tagName || 'No tag', color: r.tagKey === 'none' ? undefined : r.tagColor, eye: { kind: 'tag', id: r.tagKey } }),
};
const L_SUBJECT: Level = { key: (r) => `s${r.subject}`, cmp: (a, b) => a.subjectRank - b.subjectRank, head: (r) => ({ title: r.subject || 'No subject' }) };
const L_LABEL: Level = { key: (r) => `l${r.c.id}`, cmp: (a, b) => a.condRank - b.condRank, head: (r) => ({ title: r.c.name, color: r.c.color, eye: { kind: 'label', id: r.c.id } }) };
const L_PAGE: Level = { key: (r) => `p${r.pageKey}`, cmp: (a, b) => a.pageRank - b.pageRank, head: (r) => ({ title: r.pageLabel }) };
const spaceCmp = (a: string, b: string) => (a === b ? 0 : a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, undefined, { numeric: true }));
const L_SPACE: Level = { key: (r) => `x${r.space}`, cmp: (a, b) => spaceCmp(a.space, b.space), head: (r) => ({ title: r.space || 'No space' }) };
const LEVELS: Record<GroupBy, Level[]> = { tag: [L_TAG, L_SUBJECT, L_LABEL], subject: [L_SUBJECT, L_LABEL], space: [L_SPACE, L_LABEL], page: [L_PAGE], none: [] };

interface GroupItem { type: 'g'; path: string; depth: number; title: string; color?: string; eye?: EyeRef; totals: Totals; open: boolean }
interface RowItem { type: 'r'; row: Row }
type Item = GroupItem | RowItem;

/** Flattens rows (already sorted by the group levels) into header + mark items, skipping the content of closed groups. */
function buildItems(rows: Row[], levels: Level[], closed: Set<string>): Item[] {
  const items: Item[] = [];
  if (!levels.length) { for (const row of rows) items.push({ type: 'r', row }); return items; }
  const stack: GroupItem[] = [];
  let prev: string[] = [];
  let shut = levels.length; // depth of the first closed group on the current path (levels.length = none)
  for (const row of rows) {
    const keys = levels.map((l) => l.key(row));
    let d = 0;
    while (d < keys.length && prev[d] === keys[d]) d++;
    if (d < levels.length) {
      for (let i = d; i < levels.length; i++) {
        const path = keys.slice(0, i + 1).join('|');
        stack[i] = { type: 'g', path, depth: i, ...levels[i].head(row), totals: zero(), open: !closed.has(path) };
      }
      prev = keys;
      shut = levels.length;
      for (let i = 0; i < levels.length; i++) if (!stack[i].open) { shut = i; break; }
      // A header shows when none of its ancestors is closed.
      for (let i = d; i < levels.length; i++) if (i <= shut) items.push(stack[i]);
    }
    for (let i = 0; i < levels.length; i++) addTo(stack[i].totals, row);
    if (shut === levels.length) items.push({ type: 'r', row });
  }
  return items;
}

const fieldCtx = (r: Row): FieldContext => ({ qty: r.signed, net: r.net, repeat: r.m.multiplier || 1, height: r.c.height_ft || 0, depth: r.c.depth_in || 0, perimeter: r.perim });
function sortValue(col: ColId, r: Row, fields: MarkField[] = []): string | number {
  const f = col.startsWith('f') ? fields.find((x) => `f${x.id}` === col) : undefined;
  if (f) { const v = fieldValue(f, r.m.fields ?? {}, fields, fieldCtx(r)); return typeof v === 'number' ? v : typeof v === 'boolean' ? (v ? 1 : 0) : String(v ?? '').toLowerCase(); }
  switch (col) {
    case 'shape': return KIND_RANK[r.c.kind];
    case 'subject': return r.subjectRank;
    case 'label': return r.condRank;
    case 'name': return r.m.name.toLowerCase();
    case 'qty': return r.signed;
    case 'net': return r.net;
    case 'unit': return r.c.unit;
    case 'repeat': return r.m.multiplier;
    case 'perimeter': return r.perim;
    case 'tag': return r.tagRank;
    case 'page': return r.pageRank;
    case 'space': return r.space.toLowerCase();
    case 'review': return REVIEW_ORDER.indexOf(r.m.status ?? '');
    case 'notes': return r.m.notes.toLowerCase();
    case 'author': return r.m.author.toLowerCase();
    case 'created': return r.m.created_at;
    default: return '';
  }
}

interface Filters { subject: string | null; label: number | null; tag: number | 'none' | null; page: string | null; kind: Kind | null; author: string | null; review?: MarkStatus | null; deducts: boolean }
const NO_FILTERS: Filters = { subject: null, label: null, tag: null, page: null, kind: null, author: null, review: null, deducts: false };

function EditCell({ value, label, onCommit, placeholder, title }: { value: string; label: string; onCommit(v: string): void; placeholder?: string; title?: string }) {
  return (
    <input className="dr-edit" defaultValue={value} aria-label={label} spellCheck={false} placeholder={placeholder} title={title || undefined}
      onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}
      onBlur={(e) => { const v = e.target.value.trim(); if (v !== value) onCommit(v); else e.target.value = value; }}
      onKeyDown={(e) => {
        if (e.key === 'Enter') e.currentTarget.blur();
        else if (e.key === 'Escape') { e.currentTarget.value = value; e.currentTarget.blur(); }
        e.stopPropagation();
      }} />
  );
}

/** One custom-field cell: an editor that suits the field type (formulas are read-only). */
function FieldCell({ f, all, row, onSet }: { f: MarkField; all: MarkField[]; row: Row; onSet(v: string | number | boolean | null): void }) {
  const raw = row.m.fields?.[String(f.id)];
  const stop = { onClick: (e: ReactMouseEvent) => e.stopPropagation(), onMouseDown: (e: ReactMouseEvent) => e.stopPropagation() };
  switch (f.type) {
    case 'formula': {
      const v = fieldValue(f, row.m.fields ?? {}, all, fieldCtx(row));
      return <span title={`= ${f.options.formula ?? ''}`}>{v === null ? <span className="muted">—</span> : fieldText(f, v)}</span>;
    }
    case 'check':
      return <input type="checkbox" checked={raw === true} aria-label={f.name} {...stop} onChange={(e) => onSet(e.target.checked ? true : null)} />;
    case 'choice':
      return (
        <select className="dr-review" value={raw === undefined ? '' : String(raw)} aria-label={f.name} {...stop} onChange={(e) => onSet(e.target.value || null)}>
          <option value="">—</option>
          {(f.options.choices ?? []).map((c) => <option key={c} value={c}>{c}</option>)}
          {raw !== undefined && raw !== '' && !(f.options.choices ?? []).includes(String(raw)) && <option value={String(raw)}>{String(raw)}</option>}
        </select>
      );
    case 'date':
      return <input className="dr-edit" type="date" defaultValue={raw === undefined ? '' : String(raw)} key={`d${String(raw)}`} aria-label={f.name} {...stop}
        onBlur={(e) => { if (e.target.value !== String(raw ?? '')) onSet(e.target.value || null); }} onKeyDown={(e) => e.stopPropagation()} />;
    case 'number':
      return <EditCell key={`n${String(raw)}`} value={raw === undefined ? '' : String(raw)} label={f.name} placeholder={f.options.unit ?? ''}
        onCommit={(v) => { if (!v) { onSet(null); return; } const n = Number(v.replace(/,/g, '')); if (Number.isFinite(n)) onSet(n); }} />;
    default:
      return <EditCell key={`t${String(raw)}`} value={raw === undefined ? '' : String(raw)} label={f.name} onCommit={(v) => onSet(v || null)} />;
  }
}

/** Add, edit and remove the project's custom fields. */
function FieldsManager({ pid, fields, onChanged }: { pid: number; fields: MarkField[]; onChanged(): void }) {
  const [name, setName] = useState(''); const [type, setType] = useState<FieldType>('text');
  const [err, setErr] = useState<string | null>(null);
  const run = async (fn: () => Promise<unknown>) => { setErr(null); try { await fn(); onChanged(); } catch (e) { setErr((e as Error).message || 'That did not work.'); } };
  const save = (f: MarkField, body: Partial<MarkField>) => run(() => api(`/fields/${f.id}`, { method: 'PATCH', json: body }));
  return (
    <div className="dr-fields">
      <div className="dr-pop-title">Custom fields</div>
      <div className="small muted" style={{ maxWidth: 360 }}>Your own columns on every mark of this project. They show in this table and in the Excel export.</div>
      {fields.map((f) => (
        <div key={f.id} className="dr-field">
          <div className="row">
            <input className="dr-field-name" defaultValue={f.name} key={f.name} aria-label="Field name"
              onBlur={(e) => { const v = e.target.value.trim(); if (v && v !== f.name) void save(f, { name: v }); else e.target.value = f.name; }} />
            <span className="badge">{FIELD_TYPES.find((t) => t.id === f.type)?.name}</span>
            <button className="btn sm icon" title="Remove this field (values stay on the marks)"
              onClick={() => { if (window.confirm(`Remove the field "${f.name}"? Its column disappears; the values stay on the marks.`)) void run(() => api(`/fields/${f.id}`, { method: 'DELETE' })); }}>✕</button>
          </div>
          {f.type === 'choice' && (
            <input defaultValue={(f.options.choices ?? []).join(', ')} key={(f.options.choices ?? []).join('|')} placeholder="Choices, comma separated (e.g. R-13, R-19, R-30)"
              onBlur={(e) => { const choices = e.target.value.split(',').map((x) => x.trim()).filter(Boolean); if (choices.join('|') !== (f.options.choices ?? []).join('|')) void save(f, { options: { ...f.options, choices } }); }} />
          )}
          {f.type === 'formula' && (
            <FormulaInput f={f} onSave={(formula) => void save(f, { options: { ...f.options, formula } })} />
          )}
          {(f.type === 'number' || f.type === 'formula') && (
            <div className="row small">
              <label className="dr-inline">Unit <input className="dr-numin" defaultValue={f.options.unit ?? ''} key={`u${f.options.unit ?? ''}`} placeholder="SF"
                onBlur={(e) => { if (e.target.value.trim() !== (f.options.unit ?? '')) void save(f, { options: { ...f.options, unit: e.target.value.trim() } }); }} /></label>
              <label className="dr-inline">Decimals <input className="dr-numin" type="number" min={0} max={6} defaultValue={f.options.decimals ?? 2} key={`d${f.options.decimals ?? 2}`}
                onBlur={(e) => { const d = Math.max(0, Math.min(6, Math.round(Number(e.target.value)))); if (d !== (f.options.decimals ?? 2)) void save(f, { options: { ...f.options, decimals: d } }); }} /></label>
            </div>
          )}
        </div>
      ))}
      <div className="row dr-field-add">
        <input placeholder="New field name (e.g. R-value)" value={name} onChange={(e) => setName(e.target.value)}
          onKeyDown={(e) => { if (e.key === 'Enter' && name.trim()) { void run(() => api(`/projects/${pid}/fields`, { method: 'POST', json: { name: name.trim(), type, options: type === 'formula' ? { formula: 'qty' } : {} } })); setName(''); } }} />
        <select value={type} onChange={(e) => setType(e.target.value as FieldType)} aria-label="Field type">
          {FIELD_TYPES.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
        </select>
        <button className="btn sm" disabled={!name.trim()} onClick={() => { void run(() => api(`/projects/${pid}/fields`, { method: 'POST', json: { name: name.trim(), type, options: type === 'formula' ? { formula: 'qty' } : {} } })); setName(''); }}>Add</button>
      </div>
      {err && <div className="dr-error">{err}</div>}
    </div>
  );
}
function FormulaInput({ f, onSave }: { f: MarkField; onSave(formula: string): void }) {
  const [v, setV] = useState(f.options.formula ?? '');
  useEffect(() => setV(f.options.formula ?? ''), [f.options.formula]);
  const problem = formulaError(v);
  return (
    <div>
      <input value={v} onChange={(e) => setV(e.target.value)} placeholder="e.g. qty * 1.1  or  {Bags per SF} * qty" spellCheck={false}
        className={problem ? 'invalid' : undefined}
        onBlur={() => { if (!problem && v !== (f.options.formula ?? '')) onSave(v); }} onKeyDown={(e) => { if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); }} />
      <div className={`small ${problem ? 'dr-error' : 'muted'}`}>{problem ?? `Names: ${FORMULA_VARS.join(', ')}, other fields as {Name}; round(), ceil(), floor(), min(), max(), abs()`}</div>
    </div>
  );
}

interface MarkRowProps {
  row: Row; cols: ColDef[]; checked: boolean; selected: boolean; onPage: boolean;
  onCheck(id: number, on: boolean): void;
  onRowClick(e: ReactMouseEvent, row: Row): void;
  onEdit(row: Row, field: 'name' | 'space' | 'notes' | 'status', value: string): void;
  onField(row: Row, f: MarkField, value: string | number | boolean | null): void;
}
const MarkRow = memo(function MarkRow({ row, cols, checked, selected, onPage, onCheck, onRowClick, onEdit, onField }: MarkRowProps) {
  const { m, c } = row;
  const cell = (col: ColDef): ReactNode => {
    if (col.field) return <FieldCell f={col.field} all={col.allFields ?? []} row={row} onSet={(v) => onField(row, col.field!, v)} />;
    switch (col.id) {
      case 'shape': return <span className="dr-shape" title={`${KIND_NAME[c.kind]}${m.deduct ? ' (deduct)' : ''}`}><span className="swatch" style={{ background: c.color }} /><KindIcon c={c} /></span>;
      case 'subject': return row.subject;
      case 'label': return c.name;
      case 'name': return <EditCell key={`n${m.name}`} value={m.name} label="Name" onCommit={(v) => onEdit(row, 'name', v)} />;
      case 'qty': { const q = qtyText(c.kind, row.signed); return <span title={q.title} className={row.signed < 0 ? 'dr-neg' : undefined}>{q.text}</span>; }
      case 'net': { const q = qtyText(c.kind, row.net); return <span title={q.title}>{q.text}</span>; }
      case 'unit': return c.unit;
      case 'repeat': return m.multiplier === 1 ? <span className="muted">×1</span> : `×${dec(m.multiplier, 2)}`;
      case 'perimeter': return c.kind === 'area' ? <span title={`${num(row.perim, 2)} LF`}>{fmtFeet(row.perim)}</span> : '';
      case 'tag': return row.tagKey === 'none' ? <span className="muted">—</span> : <span className="dr-tagcell"><span className="swatch" style={{ background: row.tagColor }} />{row.tagName}</span>;
      case 'page': return row.pageLabel;
      case 'space': return <EditCell key={`s${m.space}|${row.space}`} value={m.space} label="Space" placeholder={row.spaceAuto ? row.space : ''}
        title={row.spaceAuto ? `${row.space} (from the space it was drawn in; type to override)` : m.space ? 'Typed on the mark; clear it to use the space it was drawn in' : ''}
        onCommit={(v) => onEdit(row, 'space', v)} />;
      case 'review': {
        const st = m.status ?? '';
        return (
          <select className={`dr-review${st ? ` on ${st}` : ''}`} value={st} aria-label="Review" title={st ? `${reviewName(st)}${m.status_by ? ` by ${m.status_by}` : ''}${m.status_at ? ` · ${fullTime(m.status_at)}` : ''}` : 'Not reviewed'}
            onClick={(e) => e.stopPropagation()} onMouseDown={(e) => e.stopPropagation()}
            onChange={(e) => onEdit(row, 'status', e.target.value)}>
            {REVIEW_ORDER.map((k) => <option key={k || 'none'} value={k}>{k ? `${REVIEW[k].glyph} ${REVIEW[k].name}` : '—'}</option>)}
          </select>
        );
      }
      case 'notes': return <EditCell key={`o${m.notes}`} value={m.notes} label="Notes" onCommit={(v) => onEdit(row, 'notes', v)} />;
      case 'author': return m.author;
      case 'created': return <span title={fullTime(m.created_at)}>{shortTime(m.created_at)}</span>;
    }
  };
  return (
    <div className={`dr-row${selected ? ' sel' : ''}${onPage ? ' here' : ''}${m.deduct ? ' deduct' : ''}`} role="row"
      onMouseDown={(e) => { if (e.shiftKey) e.preventDefault(); }} onClick={(e) => onRowClick(e, row)}>
      <div className="dr-cell check" onClick={(e) => e.stopPropagation()}>
        <input type="checkbox" checked={checked} aria-label="Select mark" onChange={(e) => onCheck(m.id, e.target.checked)} />
      </div>
      {cols.map((col) => {
        const content = cell(col);
        const plain = typeof content === 'string';
        return <div key={col.id} className={`dr-cell${col.num ? ' num' : ''}`} title={plain && content ? content : undefined}>{content}</div>;
      })}
    </div>
  );
});

interface MarksTabProps {
  rows: Row[]; loading: boolean;
  fields: MarkField[]; pid: number; onFieldsChanged(): void;
  conditions: Condition[]; tags: Tag[];
  current: { drawingId: number | null; page: number };
  selectedIds: Set<number>;
  onSelect(ids: number[]): void;
  onOpenMark(m: Measurement): void;
  runBulk: RunBulk;
  hiddenLabels: Set<number>; hiddenTags: Set<number | 'none'>;
  onToggleHidden(kind: 'label' | 'tag', id: number | 'none'): void;
}
function MarksTab(p: MarksTabProps) {
  const { rows, conditions, tags, current, selectedIds, onSelect, onOpenMark, runBulk } = p;
  const [search, setSearch] = useState('');
  const [filters, setFilters] = useState<Filters>(NO_FILTERS);
  const [groupBy, setGroupBy] = useState<GroupBy>(() => readStored(GROUP_KEY, 'tag', isGroupBy));
  const [colIds, setColIds] = useState<ColId[]>(() => {
    const saved = readStored(COLS_KEY, COLS.filter((c) => c.on).map((c) => c.id), isColList);
    const known = readStored(COLS_KNOWN_KEY, COLS.map((c) => c.id).filter((id) => !ADDED_COLS.includes(id)), isColList);
    const fresh = COLS.filter((c) => c.on && !known.includes(c.id) && !saved.includes(c.id)).map((c) => c.id);
    writeStored(COLS_KNOWN_KEY, COLS.map((c) => c.id));
    return fresh.length ? COLS.map((c) => c.id).filter((id) => saved.includes(id) || fresh.includes(id)) : saved;
  });
  const [sort, setSort] = useState<{ col: ColId; dir: 1 | -1 } | null>(null);
  const [closed, setClosed] = useState<Set<string>>(() => new Set());
  const [checked, setChecked] = useState<Set<number>>(() => new Set());
  const [pop, setPop] = useState<{ id: 'filters' | 'columns' | 'fields'; rect: DOMRect } | null>(null);
  const [repeat, setRepeat] = useState('2');
  const [busy, setBusy] = useState(false);
  const anchor = useRef<number | null>(null);
  const scroller = useRef<HTMLDivElement>(null);
  const [scrollTop, setScrollTop] = useState(0);
  const [viewH, setViewH] = useState(320);

  useEffect(() => writeStored(GROUP_KEY, groupBy), [groupBy]);
  useEffect(() => writeStored(COLS_KEY, colIds), [colIds]);
  useLayoutEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const measure = () => setViewH(el.clientHeight);
    measure();
    const ro = new ResizeObserver(measure);
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const cols = useMemo<ColDef[]>(() => {
    const base: ColDef[] = COLS.filter((c) => colIds.includes(c.id));
    const extra: ColDef[] = p.fields.map((f) => ({ id: `f${f.id}` as ColId, title: f.name, w: f.type === 'check' ? 80 : f.type === 'text' ? 150 : 110, num: f.type === 'number' || f.type === 'formula', on: true, field: f, allFields: p.fields }));
    const at = base.findIndex((c) => c.id === 'notes');
    return at < 0 ? [...base, ...extra] : [...base.slice(0, at), ...extra, ...base.slice(at)];
  }, [colIds, p.fields]);
  const query = useDeferredValue(search).trim().toLowerCase();

  const filtered = useMemo(() => {
    const f = filters;
    const words = query.split(/\s+/).filter(Boolean);
    return rows.filter((r) =>
      (f.subject === null || r.subject === f.subject)
      && (f.label === null || r.c.id === f.label)
      && (f.tag === null || r.tagKey === f.tag)
      && (f.page === null || r.pageKey === f.page)
      && (f.kind === null || r.c.kind === f.kind)
      && (f.author === null || r.m.author === f.author)
      && (f.review == null || (r.m.status ?? '') === f.review)
      && (!f.deducts || Boolean(r.m.deduct))
      && words.every((w) => r.hay.includes(w)));
  }, [rows, filters, query]);

  const levels = LEVELS[groupBy];
  const sorted = useMemo(() => {
    const out = [...filtered];
    out.sort((a, b) => {
      for (const l of levels) { const d = l.cmp(a, b); if (d) return d; }
      if (sort) {
        const x = sortValue(sort.col, a, p.fields); const y = sortValue(sort.col, b, p.fields);
        if (x !== y) return (typeof x === 'number' && typeof y === 'number' ? x - y : x < y ? -1 : 1) * sort.dir;
      }
      return a.m.id - b.m.id;
    });
    return out;
  }, [filtered, levels, sort, p.fields]);
  const items = useMemo(() => buildItems(sorted, levels, closed), [sorted, levels, closed]);
  const grand = useMemo(() => { const t = zero(); for (const r of filtered) addTo(t, r); return t; }, [filtered]);

  const checkedRows = useMemo(() => (checked.size ? rows.filter((r) => checked.has(r.m.id)) : []), [rows, checked]);
  const allChecked = useMemo(() => filtered.length > 0 && filtered.every((r) => checked.has(r.m.id)), [filtered, checked]);
  const checkedKinds = useMemo(() => new Set(checkedRows.map((r) => r.c.kind)), [checkedRows]);

  // Options for the filter popover come from the marks that exist, not from every label of the project.
  const options = useMemo(() => {
    const subjects = new Map<string, number>(); const labels = new Map<number, Row>(); const pagesSeen = new Map<string, Row>(); const authors = new Set<string>();
    for (const r of rows) {
      subjects.set(r.subject, r.subjectRank);
      if (!labels.has(r.c.id)) labels.set(r.c.id, r);
      if (!pagesSeen.has(r.pageKey)) pagesSeen.set(r.pageKey, r);
      if (r.m.author) authors.add(r.m.author);
    }
    return {
      subjects: [...subjects.entries()].sort((a, b) => a[1] - b[1]).map(([s]) => s),
      labels: [...labels.values()].sort((a, b) => a.condRank - b.condRank),
      pages: [...pagesSeen.values()].sort((a, b) => a.pageRank - b.pageRank),
      authors: [...authors].sort(),
    };
  }, [rows]);
  const activeFilters = (Object.keys(filters) as (keyof Filters)[]).filter((k) => (k === 'deducts' ? filters.deducts : filters[k] != null)).length;

  const onCheck = useCallback((id: number, on: boolean) => {
    setChecked((prev) => { const next = new Set(prev); if (on) next.add(id); else next.delete(id); return next; });
  }, []);

  // Latest values for the stable row callbacks below (rows are memoised, so their handlers must not change identity).
  const live = useRef({ items, current, selectedIds, onSelect, onOpenMark, runBulk });
  live.current = { items, current, selectedIds, onSelect, onOpenMark, runBulk };

  const onRowClick = useCallback((e: ReactMouseEvent, row: Row) => {
    const s = live.current;
    const here = (r: Row) => r.m.drawing_id === s.current.drawingId && r.m.page === s.current.page;
    if ((e.ctrlKey || e.metaKey) && here(row)) {
      const next = new Set(s.selectedIds);
      if (next.has(row.m.id)) next.delete(row.m.id); else next.add(row.m.id);
      anchor.current = row.m.id;
      s.onSelect([...next]);
      return;
    }
    if (e.shiftKey && here(row) && anchor.current !== null) {
      const list = s.items.filter((it): it is RowItem => it.type === 'r');
      const a = list.findIndex((it) => it.row.m.id === anchor.current);
      const b = list.findIndex((it) => it.row.m.id === row.m.id);
      if (a >= 0 && b >= 0) {
        const next = new Set(s.selectedIds);
        for (const it of list.slice(Math.min(a, b), Math.max(a, b) + 1)) if (here(it.row)) next.add(it.row.m.id);
        s.onSelect([...next]);
        return;
      }
    }
    anchor.current = row.m.id;
    s.onOpenMark(row.m);
  }, []);

  const onEdit = useCallback((row: Row, field: 'name' | 'space' | 'notes' | 'status', value: string) => {
    if (field === 'status') {
      const st = value as MarkStatus;
      void live.current.runBulk({ measurements: { update: [{ id: row.m.id, status: st }] }, action: 'review',
        summary: st ? `Marked a ${row.c.name} mark ${REVIEW[st].name.toLowerCase()}` : `Cleared the review on a ${row.c.name} mark`, drawing_id: row.m.drawing_id, page: row.m.page }, '');
      return;
    }
    const what = field === 'name' ? 'name' : field === 'space' ? 'space' : 'notes';
    const summary = value ? `Set ${what} of a ${row.c.name} mark to "${value.length > 40 ? `${value.slice(0, 39)}…` : value}"` : `Cleared the ${what} of a ${row.c.name} mark`;
    void live.current.runBulk({ measurements: { update: [{ id: row.m.id, [field]: value }] }, action: 'edit', summary, drawing_id: row.m.drawing_id, page: row.m.page }, '');
  }, []);

  /** Page context for the activity log when every affected mark is on one page. */
  const pageOf = (list: Row[]) => {
    const first = list[0];
    return first && list.every((r) => r.m.drawing_id === first.m.drawing_id && r.m.page === first.m.page) ? { drawing_id: first.m.drawing_id, page: first.m.page } : {};
  };
  async function bulk(req: BulkReq, okText: string, clear = false) {
    setBusy(true);
    const res = await runBulk(req, okText);
    setBusy(false);
    if (res && clear) setChecked(new Set());
  }
  const ids = () => checkedRows.map((r) => r.m.id);
  function setReview(value: string) {
    if (!value || !checkedRows.length) return;
    const st = value.slice(1) as MarkStatus; const n = checkedRows.length;
    const summary = st ? `Marked ${plural(n)} ${REVIEW[st].name.toLowerCase()}` : `Cleared the review on ${plural(n)}`;
    void bulk({ measurements: { update: ids().map((id) => ({ id, status: st })) }, action: 'review', summary, ...pageOf(checkedRows) }, summary);
  }
  function setTag(value: string) {
    if (!value || !checkedRows.length) return;
    const tagId = value === 'none' ? null : Number(value);
    const name = tagId === null ? null : tags.find((t) => t.id === tagId)?.name ?? 'tag';
    const n = checkedRows.length;
    const summary = name === null ? `Removed the tag from ${plural(n)}` : `Moved ${plural(n)} to tag ${name}`;
    void bulk({ measurements: { update: ids().map((id) => ({ id, tag_id: tagId })) }, action: 'retag', summary, ...pageOf(checkedRows) }, summary);
  }
  function setLabel(value: string) {
    const target = conditions.find((c) => c.id === Number(value));
    if (!target || !checkedRows.length) return;
    const move = checkedRows.filter((r) => r.c.kind === target.kind && r.c.id !== target.id);
    if (!move.length) return;
    const summary = `Moved ${plural(move.length)} to label ${target.name}`;
    void bulk({ measurements: { update: move.map((r) => ({ id: r.m.id, condition_id: target.id })) }, action: 'relabel', summary, ...pageOf(move) }, summary);
  }
  function applyRepeat() {
    const n = Number(repeat);
    if (!(n > 0) || !checkedRows.length) return;
    const summary = `Set repeat ×${dec(n, 2)} on ${plural(checkedRows.length)}`;
    void bulk({ measurements: { update: ids().map((id) => ({ id, multiplier: n })) }, action: 'repeat', summary, ...pageOf(checkedRows) }, summary);
  }
  function remove() {
    if (!checkedRows.length) return;
    const summary = `Deleted ${plural(checkedRows.length)}`;
    void bulk({ measurements: { remove: ids() }, action: 'delete', summary, ...pageOf(checkedRows) }, `${summary}. Restore them from the Trash tab.`, true);
  }

  const toggleGroup = (path: string) => setClosed((prev) => { const next = new Set(prev); if (next.has(path)) next.delete(path); else next.add(path); return next; });
  const toggleSort = (col: ColId) => setSort((s) => (!s || s.col !== col ? { col, dir: 1 } : s.dir === 1 ? { col, dir: -1 } : null));
  const isHidden = (eye: EyeRef) => (eye.kind === 'label' ? p.hiddenLabels.has(eye.id as number) : p.hiddenTags.has(eye.id));

  const start = Math.max(0, Math.floor(scrollTop / ROW_H) - 8);
  const end = Math.min(items.length, Math.ceil((scrollTop + viewH) / ROW_H) + 8);
  const template = `30px ${cols.map((c, i) => (i === cols.length - 1 ? `minmax(${c.w}px, 1fr)` : `${c.w}px`)).join(' ')}`;
  const minWidth = 30 + cols.reduce((t, c) => t + c.w, 0);
  const onField = useCallback((row: Row, f: MarkField, value: string | number | boolean | null) => {
    const next = { ...(row.m.fields ?? {}) };
    if (value === null || value === '') delete next[String(f.id)]; else next[String(f.id)] = value;
    const shown = value === null || value === '' ? 'blank' : `"${fieldText(f, value)}"`;
    void live.current.runBulk({ measurements: { update: [{ id: row.m.id, fields: next }] }, action: 'edit', summary: `Set ${f.name} of a ${row.c.name} mark to ${shown}`, drawing_id: row.m.drawing_id, page: row.m.page }, '');
  }, []);

  const relabelTargets = checkedKinds.size === 1 ? conditions.filter((c) => checkedKinds.has(c.kind)) : [];
  const relabelSubjects = [...new Set(relabelTargets.map((c) => c.subject || ''))];
  const sel = <T,>(v: T | null, enc: (x: T) => string) => (v === null ? '' : enc(v));

  return (
    <div className="dr-pane">
      <div className="dr-toolbar">
        <input className="dr-search" type="search" placeholder="Search name, subject, label, notes, space, author" value={search} onChange={(e) => setSearch(e.target.value)} />
        <button className={`btn sm${activeFilters ? ' on' : ''}`} onClick={(e) => setPop({ id: 'filters', rect: e.currentTarget.getBoundingClientRect() })}>
          Filters{activeFilters ? ` (${activeFilters})` : ''}
        </button>
        <label className="dr-inline small muted">Group by
          <select className="dr-select" value={groupBy} onChange={(e) => { setGroupBy(e.target.value as GroupBy); setClosed(new Set()); }}>
            {GROUPS.map((g) => <option key={g.id} value={g.id}>{g.title}</option>)}
          </select>
        </label>
        {levels.length > 0 && (
          <>
            <button className="btn sm" title="Expand every group" onClick={() => setClosed(new Set())}>Expand all</button>
            <button className="btn sm" title="Collapse every group" onClick={() => setClosed(new Set(buildItems(sorted, levels, new Set()).filter((it): it is GroupItem => it.type === 'g').map((g) => g.path)))}>Collapse all</button>
          </>
        )}
        <button className="btn sm" onClick={(e) => setPop({ id: 'columns', rect: e.currentTarget.getBoundingClientRect() })}>Columns</button>
        <button className={`btn sm${p.fields.length ? ' on' : ''}`} title="Add your own columns: text, number, choice list, date, checkbox or formula"
          onClick={(e) => setPop({ id: 'fields', rect: e.currentTarget.getBoundingClientRect() })}>Custom fields{p.fields.length ? ` (${p.fields.length})` : ''}</button>
        <span className="spacer" />
        <span className="small muted">{filtered.length === rows.length ? plural(rows.length) : `${num(filtered.length)} of ${plural(rows.length)}`}</span>
        <TotalChips t={grand} />
      </div>

      {checkedRows.length > 0 && (
        <div className="dr-bulk">
          <strong>{plural(checkedRows.length)} checked</strong>
          <select className="dr-select" value="" disabled={busy} onChange={(e) => setTag(e.target.value)} aria-label="Set tag">
            <option value="">Set tag…</option>
            <option value="none">No tag</option>
            {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
          </select>
          <select className="dr-select" value="" disabled={busy || checkedKinds.size !== 1} onChange={(e) => setLabel(e.target.value)} aria-label="Move to label"
            title={checkedKinds.size > 1 ? 'Check marks of one measurement type to move them to another label' : undefined}>
            <option value="">{checkedKinds.size > 1 ? 'Move to label (one type only)' : 'Move to label…'}</option>
            {relabelSubjects.map((s) => (
              <optgroup key={s} label={s || 'No subject'}>
                {relabelTargets.filter((c) => (c.subject || '') === s).map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}
              </optgroup>
            ))}
          </select>
          <select className="dr-select" value="" disabled={busy} onChange={(e) => setReview(e.target.value)} aria-label="Set review">
            <option value="">Review…</option>
            {REVIEW_ORDER.map((k) => <option key={k || 'none'} value={`=${k}`}>{k ? `${REVIEW[k].glyph} ${REVIEW[k].name}` : 'Clear review'}</option>)}
          </select>
          <span className="dr-inline small">Repeat ×
            <input className="dr-numin" type="number" min="0.01" step="1" value={repeat} disabled={busy} onChange={(e) => setRepeat(e.target.value)}
              onKeyDown={(e) => { if (e.key === 'Enter') applyRepeat(); }} aria-label="Repeat multiplier" />
            <button className="btn sm" disabled={busy || !(Number(repeat) > 0)} onClick={applyRepeat}>Apply</button>
          </span>
          <button className="btn sm danger" disabled={busy} onClick={remove}>Delete</button>
          <span className="spacer" />
          <button className="btn sm" onClick={() => setChecked(new Set())}>Clear</button>
        </div>
      )}

      <div className="dr-scroll" ref={scroller} role="table" aria-rowcount={items.length} onScroll={(e) => setScrollTop(e.currentTarget.scrollTop)}
        style={{ '--dr-cols': template } as CSSProperties}>
        <div className="dr-head" role="row" style={{ minWidth }}>
          <div className="dr-cell check">
            <input type="checkbox" checked={allChecked} aria-label="Select all filtered marks" title="Select all (filtered)"
              ref={(el) => { if (el) el.indeterminate = !allChecked && checkedRows.length > 0; }}
              onChange={(e) => setChecked(e.target.checked ? new Set(filtered.map((r) => r.m.id)) : new Set())} />
          </div>
          {cols.map((c) => (
            <button key={c.id} type="button" className={`dr-cell dr-th${c.num ? ' num' : ''}`} onClick={() => toggleSort(c.id)}
              title={`Sort by ${c.title.toLowerCase()}`} aria-sort={sort?.col === c.id ? (sort.dir === 1 ? 'ascending' : 'descending') : undefined}>
              {c.title}{sort?.col === c.id && <span className="dr-sortmark">{sort.dir === 1 ? '▲' : '▼'}</span>}
            </button>
          ))}
        </div>
        {items.length === 0 ? (
          <div className="empty">{p.loading ? 'Loading marks…' : rows.length ? 'No marks match the search and filters.' : 'No marks yet. Marks drawn on the plans appear here.'}</div>
        ) : (
          <div style={{ height: items.length * ROW_H, minWidth, position: 'relative' }}>
            <div style={{ transform: `translateY(${start * ROW_H}px)` }}>
              {items.slice(start, end).map((it) => (it.type === 'g' ? (
                <div key={`g${it.path}`} className={`dr-group d${it.depth}`} role="row" style={{ paddingLeft: 6 + it.depth * 18 }} onClick={() => toggleGroup(it.path)}>
                  <span className="dr-twist"><Chevron open={it.open} /></span>
                  {it.eye && <EyeButton hidden={isHidden(it.eye)} what={it.eye.kind === 'label' ? 'this label' : 'this tag'} onClick={() => p.onToggleHidden(it.eye!.kind, it.eye!.id)} />}
                  {it.color && <span className="swatch" style={{ background: it.color }} />}
                  <span className="dr-gtitle" title={it.title}>{it.title}</span>
                  <span className="badge">{num(it.totals.n)}</span>
                  <TotalChips t={it.totals} />
                </div>
              ) : (
                <MarkRow key={it.row.m.id} row={it.row} cols={cols} checked={checked.has(it.row.m.id)} selected={selectedIds.has(it.row.m.id)}
                  onPage={it.row.m.drawing_id === current.drawingId && it.row.m.page === current.page}
                  onCheck={onCheck} onRowClick={onRowClick} onEdit={onEdit} onField={onField} />
              )))}
            </div>
          </div>
        )}
      </div>

      {pop?.id === 'columns' && (
        <Popover rect={pop.rect} onClose={() => setPop(null)}>
          <div className="dr-pop-title">Columns</div>
          {COLS.map((c) => (
            <label key={c.id} className="dr-check">
              <input type="checkbox" checked={colIds.includes(c.id)}
                onChange={(e) => setColIds((prev) => COLS.map((x) => x.id).filter((id) => (id === c.id ? e.target.checked : prev.includes(id))))} />
              {c.title}
            </label>
          ))}
          <button className="btn sm" style={{ marginTop: 6 }} onClick={() => setColIds(COLS.filter((c) => c.on).map((c) => c.id))}>Reset to default</button>
        </Popover>
      )}
      {pop?.id === 'fields' && (
        <Popover rect={pop.rect} onClose={() => setPop(null)}>
          <FieldsManager pid={p.pid} fields={p.fields} onChanged={p.onFieldsChanged} />
        </Popover>
      )}
      {pop?.id === 'filters' && (
        <Popover rect={pop.rect} onClose={() => setPop(null)}>
          <div className="dr-pop-title">Filters</div>
          <div className="dr-filters">
            <label className="field">Subject
              <select value={sel(filters.subject, (s) => `=${s}`)} onChange={(e) => setFilters({ ...filters, subject: e.target.value ? e.target.value.slice(1) : null })}>
                <option value="">All subjects</option>
                {options.subjects.map((s) => <option key={s} value={`=${s}`}>{s || 'No subject'}</option>)}
              </select>
            </label>
            <label className="field">Label
              <select value={sel(filters.label, String)} onChange={(e) => setFilters({ ...filters, label: e.target.value ? Number(e.target.value) : null })}>
                <option value="">All labels</option>
                {options.labels.map((r) => <option key={r.c.id} value={r.c.id}>{r.subject ? `${r.subject} / ` : ''}{r.c.name}</option>)}
              </select>
            </label>
            <label className="field">Tag
              <select value={sel(filters.tag, String)} onChange={(e) => setFilters({ ...filters, tag: !e.target.value ? null : e.target.value === 'none' ? 'none' : Number(e.target.value) })}>
                <option value="">All tags</option>
                <option value="none">No tag</option>
                {tags.map((t) => <option key={t.id} value={t.id}>{t.name}</option>)}
              </select>
            </label>
            <label className="field">Page
              <select value={sel(filters.page, (s) => s)} onChange={(e) => setFilters({ ...filters, page: e.target.value || null })}>
                <option value="">All pages</option>
                {options.pages.map((r) => <option key={r.pageKey} value={r.pageKey}>{r.pageLabel}</option>)}
              </select>
            </label>
            <label className="field">Measurement type
              <select value={sel(filters.kind, (s) => s)} onChange={(e) => setFilters({ ...filters, kind: (e.target.value || null) as Kind | null })}>
                <option value="">All types</option>
                <option value="area">Area</option>
                <option value="linear">Linear</option>
                <option value="count">Count</option>
              </select>
            </label>
            <label className="field">Review
              <select value={filters.review == null ? '' : `=${filters.review}`} onChange={(e) => setFilters({ ...filters, review: e.target.value ? (e.target.value.slice(1) as MarkStatus) : null })}>
                <option value="">Any</option>
                {REVIEW_ORDER.map((k) => <option key={k || 'none'} value={`=${k}`}>{reviewName(k)}</option>)}
              </select>
            </label>
            <label className="field">Author
              <select value={sel(filters.author, (s) => `=${s}`)} onChange={(e) => setFilters({ ...filters, author: e.target.value ? e.target.value.slice(1) : null })}>
                <option value="">Anyone</option>
                {options.authors.map((a) => <option key={a} value={`=${a}`}>{a}</option>)}
              </select>
            </label>
          </div>
          <label className="dr-check"><input type="checkbox" checked={filters.deducts} onChange={(e) => setFilters({ ...filters, deducts: e.target.checked })} /> Deducts only</label>
          <div className="row" style={{ marginTop: 6 }}>
            <button className="btn sm" disabled={!activeFilters} onClick={() => setFilters(NO_FILTERS)}>Clear filters</button>
            <span className="spacer" />
            <button className="btn sm primary" onClick={() => setPop(null)}>Done</button>
          </div>
        </Popover>
      )}
    </div>
  );
}

// ---------- roll-up tabs ----------
interface LabelSum { c: Condition; t: Totals; ids: number[]; first: Measurement }
function byLabel(rows: Row[]): LabelSum[] {
  const map = new Map<number, LabelSum & { rank: number }>();
  for (const r of rows) {
    let e = map.get(r.c.id);
    if (!e) { e = { c: r.c, t: zero(), ids: [], first: r.m, rank: r.condRank }; map.set(r.c.id, e); }
    addTo(e.t, r); e.ids.push(r.m.id);
  }
  return [...map.values()].sort((a, b) => a.rank - b.rank);
}
const sumTotals = (list: LabelSum[]) => list.reduce((t, l) => ({ n: t.n + l.t.n, lf: t.lf + l.t.lf, sf: t.sf + l.t.sf, ea: t.ea + l.t.ea, perim: t.perim + l.t.perim }), zero());
function LabelCells({ l }: { l: LabelSum }) {
  const q = labelTotal(l.c.kind, l.t);
  return (
    <>
      <td><span className="dr-labelcell"><span className="swatch" style={{ background: l.c.color }} /><KindIcon c={l.c} />{l.c.name}</span></td>
      <td className="num">{num(l.t.n)}</td>
      <td className="num" title={q.title}>{q.text}</td>
      <td className="num muted">{l.c.kind === 'area' && l.t.perim ? `${num(l.t.perim, 1)} LF` : ''}</td>
    </>
  );
}

function CurrentPageTab({ rows, loading, title, selectedIds, onSelect, hiddenLabels, onToggleHidden }: {
  rows: Row[]; loading: boolean; title: string; selectedIds: Set<number>; onSelect(ids: number[]): void;
  hiddenLabels: Set<number>; onToggleHidden(kind: 'label' | 'tag', id: number | 'none'): void;
}) {
  const labels = useMemo(() => byLabel(rows), [rows]);
  if (!rows.length) return <div className="empty">{loading ? 'Loading marks…' : title ? `No marks on ${title} yet.` : 'Open a page to see its marks.'}</div>;
  const subjects = [...new Set(labels.map((l) => l.c.subject || ''))];
  return (
    <div className="dr-tablewrap">
      <table className="tbl dr-tbl">
        <thead><tr><th>{title}</th><th className="num">Marks</th><th className="num">Quantity</th><th className="num">Perimeter</th><th /></tr></thead>
        <tbody>
          {subjects.map((s) => {
            const list = labels.filter((l) => (l.c.subject || '') === s);
            return [
              <tr key={`s${s}`} className="group"><td colSpan={5}><span className="dr-grouprow">{s || 'No subject'}<TotalChips t={sumTotals(list)} /></span></td></tr>,
              ...list.map((l) => (
                <tr key={l.c.id} className={`dr-click${l.ids.every((id) => selectedIds.has(id)) ? ' dr-selrow' : ''}`} title="Select these marks on the plan" onClick={() => onSelect(l.ids)}>
                  <LabelCells l={l} />
                  <td className="dr-eyecell"><EyeButton hidden={hiddenLabels.has(l.c.id)} what="this label" onClick={() => onToggleHidden('label', l.c.id)} /></td>
                </tr>
              )),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function SubjectsTab({ conditions }: { conditions: Condition[] }) {
  if (!conditions.length) return <div className="empty">No labels yet. Create a label to start measuring.</div>;
  const subjects = [...new Set(conditions.map((c) => c.subject || ''))];
  const grand = conditions.reduce((t, c) => t + (c.cost || 0), 0);
  const marks = conditions.reduce((t, c) => t + (c.measurements || 0), 0);
  return (
    <div className="dr-tablewrap">
      <table className="tbl dr-tbl">
        <thead>
          <tr>
            <th>Subject / label</th><th>Type</th><th className="num">Marks</th><th className="num">Measured</th><th className="num">Waste</th>
            <th className="num">With waste</th><th className="num">Reported</th><th>Unit</th><th className="num">Unit cost</th><th className="num">Cost</th>
          </tr>
        </thead>
        <tbody>
          {subjects.map((s) => {
            const list = conditions.filter((c) => (c.subject || '') === s);
            return [
              <tr key={`s${s}`} className="group">
                <td colSpan={2}>{s || 'No subject'}</td>
                <td className="num">{num(list.reduce((t, c) => t + (c.measurements || 0), 0))}</td>
                <td colSpan={6} />
                <td className="num">{money(list.reduce((t, c) => t + (c.cost || 0), 0), 2)}</td>
              </tr>,
              ...list.map((c) => {
                const net = qtyText(c.kind, c.net_qty); const qty = qtyText(c.kind, c.qty);
                const unitCost = (c.material_rate || 0) + (c.labor_rate || 0) + (c.freight_rate || 0);
                return (
                  <tr key={c.id} className={c.measurements ? undefined : 'dr-dimrow'}>
                    <td><span className="dr-labelcell dr-indent"><span className="swatch" style={{ background: c.color }} /><KindIcon c={c} />{c.name}</span></td>
                    <td>{KIND_NAME[c.kind]}</td>
                    <td className="num">{num(c.measurements)}</td>
                    <td className="num" title={net.title}>{net.text} <span className="muted small">{c.unit}</span></td>
                    <td className="num">{c.waste_pct ? `${dec(c.waste_pct, 1)}%` : <span className="muted">—</span>}</td>
                    <td className="num" title={qty.title}>{qty.text} <span className="muted small">{c.unit}</span></td>
                    <td className="num">{num(c.report_qty, 2)}</td>
                    <td>{c.report_unit}</td>
                    <td className="num">{unitCost ? money(unitCost, 2) : <span className="muted">—</span>}</td>
                    <td className="num">{c.cost ? money(c.cost, 2) : <span className="muted">—</span>}</td>
                  </tr>
                );
              }),
            ];
          })}
          <tr className="group dr-grand"><td colSpan={2}>Grand total</td><td className="num">{num(marks)}</td><td colSpan={6} /><td className="num">{money(grand, 2)}</td></tr>
        </tbody>
      </table>
    </div>
  );
}

function ByPageTab({ rows, loading, current, onOpenMark }: { rows: Row[]; loading: boolean; current: { drawingId: number | null; page: number }; onOpenMark(m: Measurement): void }) {
  const groups = useMemo(() => {
    const map = new Map<string, Row[]>();
    for (const r of rows) { const g = map.get(r.pageKey); if (g) g.push(r); else map.set(r.pageKey, [r]); }
    return [...map.values()].sort((a, b) => a[0].pageRank - b[0].pageRank).map((list) => ({ head: list[0], labels: byLabel(list) }));
  }, [rows]);
  if (!groups.length) return <div className="empty">{loading ? 'Loading marks…' : 'No page has marks yet.'}</div>;
  return (
    <div className="dr-tablewrap">
      <table className="tbl dr-tbl">
        <thead><tr><th>Page / label</th><th className="num">Marks</th><th className="num">Quantity</th><th className="num">Perimeter</th></tr></thead>
        <tbody>
          {groups.map((g) => {
            const here = g.head.m.drawing_id === current.drawingId && g.head.m.page === current.page;
            return [
              <tr key={g.head.pageKey} className="group dr-click" title="Open this page" onClick={() => onOpenMark(g.head.m)}>
                <td colSpan={4}>
                  <span className="dr-grouprow">{g.head.pageLabel}{here && <span className="badge accent">Current</span>}<span className="badge">{num(g.labels.reduce((t, l) => t + l.t.n, 0))}</span><TotalChips t={sumTotals(g.labels)} /></span>
                </td>
              </tr>,
              ...g.labels.map((l) => (
                <tr key={`${g.head.pageKey}:${l.c.id}`} className="dr-click" title="Open the first of these marks" onClick={() => onOpenMark(l.first)}>
                  <LabelCells l={l} />
                </tr>
              )),
            ];
          })}
        </tbody>
      </table>
    </div>
  );
}

function TagsTab({ rows, loading, tags, hiddenTags, onToggleHidden }: {
  rows: Row[]; loading: boolean; tags: Tag[]; hiddenTags: Set<number | 'none'>; onToggleHidden(kind: 'label' | 'tag', id: number | 'none'): void;
}) {
  const groups = useMemo(() => {
    const map = new Map<number | 'none', Row[]>();
    for (const r of rows) { const g = map.get(r.tagKey); if (g) g.push(r); else map.set(r.tagKey, [r]); }
    const out: { key: number | 'none'; name: string; color?: string; labels: LabelSum[] }[] = tags.map((t) => ({ key: t.id, name: t.name, color: t.color, labels: byLabel(map.get(t.id) ?? []) }));
    out.push({ key: 'none', name: 'No tag', labels: byLabel(map.get('none') ?? []) });
    return out;
  }, [rows, tags]);
  if (loading && !rows.length) return <div className="empty">Loading marks…</div>;
  return (
    <div className="dr-tablewrap">
      <table className="tbl dr-tbl">
        <thead><tr><th>Tag / label</th><th className="num">Marks</th><th className="num">Quantity</th><th className="num">Perimeter</th></tr></thead>
        <tbody>
          {groups.map((g) => [
            <tr key={`t${g.key}`} className="group">
              <td colSpan={4}>
                <span className="dr-grouprow">
                  <EyeButton hidden={hiddenTags.has(g.key)} what={g.key === 'none' ? 'untagged marks' : 'this tag'} onClick={() => onToggleHidden('tag', g.key)} />
                  {g.color && <span className="swatch" style={{ background: g.color }} />}
                  {g.name}<span className="badge">{num(g.labels.reduce((t, l) => t + l.t.n, 0))}</span><TotalChips t={sumTotals(g.labels)} />
                </span>
              </td>
            </tr>,
            ...(g.labels.length ? g.labels.map((l) => <tr key={`${g.key}:${l.c.id}`}><LabelCells l={l} /></tr>)
              : [<tr key={`${g.key}:empty`}><td colSpan={4} className="muted small dr-indentcell">No marks carry this tag.</td></tr>]),
          ])}
        </tbody>
      </table>
    </div>
  );
}

function ActivityTab({ entries, pageLabel, onUndo, onRedo }: {
  entries: ActivityEntry[] | null; pageLabel(drawingId: number, page: number): string; onUndo(id: number): Promise<void>; onRedo(id: number): Promise<void>;
}) {
  const [busy, setBusy] = useState<number | null>(null);
  if (!entries) return <div className="empty">Loading activity…</div>;
  if (!entries.length) return <div className="empty">Nothing has been changed yet. Every edit to marks and annotations is listed here and can be undone.</div>;
  const act = async (e: ActivityEntry) => { setBusy(e.id); try { await (e.undone ? onRedo(e.id) : onUndo(e.id)); } finally { setBusy(null); } };
  return (
    <div className="dr-tablewrap">
      <table className="tbl dr-tbl">
        <thead><tr><th>When</th><th>Who</th><th>Action</th><th>What changed</th><th>Page</th><th /></tr></thead>
        <tbody>
          {entries.map((e) => (
            <tr key={e.id} className={e.undone ? 'dr-undone' : undefined}>
              <td title={fullTime(e.created_at)} className="dr-nowrap">{relTime(e.created_at)}</td>
              <td>{e.author || <span className="muted">—</span>}</td>
              <td><span className="badge">{e.action}</span></td>
              <td>{e.summary}{e.undone ? <span className="muted small"> (undone)</span> : null}</td>
              <td className="dr-nowrap">{e.drawing_id != null && e.page != null ? pageLabel(e.drawing_id, e.page) : ''}</td>
              <td className="num"><button className="btn sm" disabled={busy !== null} onClick={() => void act(e)}>{busy === e.id ? '…' : e.undone ? 'Redo' : 'Undo'}</button></td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function TrashTab({ trash, conditions, pageLabel, runBulk }: {
  trash: TrashData | null; conditions: Condition[]; pageLabel(drawingId: number, page: number): string; runBulk: RunBulk;
}) {
  const [checked, setChecked] = useState<Set<string>>(() => new Set());
  const [busy, setBusy] = useState(false);
  const condById = useMemo(() => new Map(conditions.map((c) => [c.id, c])), [conditions]);
  const list = useMemo(() => {
    if (!trash) return [];
    const ms = trash.measurements.map((m) => {
      const c = condById.get(m.condition_id);
      return { key: `m${m.id}`, id: m.id, mark: true, color: c?.color, what: c ? `${c.name}${m.name ? ` · ${m.name}` : ''}` : 'Mark of a removed label', type: c ? `${KIND_NAME[c.kind]} mark` : 'Mark',
        page: pageLabel(m.drawing_id, m.page), by: m.deleted_by, at: m.deleted_at };
    });
    const anns = trash.annotations.map((a) => ({ key: `a${a.id}`, id: a.id, mark: false, color: a.color, what: a.text.trim() || '(no text)', type: `${a.kind[0].toUpperCase()}${a.kind.slice(1)} annotation`,
      page: pageLabel(a.drawing_id, a.page), by: a.deleted_by, at: a.deleted_at }));
    return [...ms, ...anns].sort((x, y) => (y.at ?? '').localeCompare(x.at ?? ''));
  }, [trash, condById, pageLabel]);
  if (!trash) return <div className="empty">Loading trash…</div>;
  if (!list.length) return <div className="empty">The trash is empty. Deleted marks and annotations are kept here and can always be restored.</div>;
  const picked = list.filter((x) => checked.has(x.key));
  async function restore(items: typeof list) {
    if (!items.length) return;
    const m = items.filter((x) => x.mark).map((x) => x.id); const a = items.filter((x) => !x.mark).map((x) => x.id);
    const parts = [m.length ? plural(m.length) : '', a.length ? plural(a.length, 'annotation') : ''].filter(Boolean).join(' and ');
    setBusy(true);
    const res = await runBulk({ measurements: { restore: m }, annotations: { restore: a }, action: 'restore', summary: `Restored ${parts}` }, `Restored ${parts}`);
    setBusy(false);
    if (res) setChecked(new Set());
  }
  const all = list.every((x) => checked.has(x.key));
  return (
    <div className="dr-pane">
      <div className="dr-toolbar">
        <span className="small muted">{plural(list.length, 'item')} in the trash. Nothing is removed for good.</span>
        <span className="spacer" />
        <button className="btn sm" disabled={busy || !picked.length} onClick={() => void restore(picked)}>Restore selected{picked.length ? ` (${picked.length})` : ''}</button>
        <button className="btn sm" disabled={busy} onClick={() => void restore(list)}>Restore all</button>
      </div>
      <div className="dr-tablewrap">
        <table className="tbl dr-tbl">
          <thead>
            <tr>
              <th className="dr-checkcol"><input type="checkbox" checked={all} aria-label="Select everything in the trash" onChange={(e) => setChecked(e.target.checked ? new Set(list.map((x) => x.key)) : new Set())} /></th>
              <th>Item</th><th>Type</th><th>Page</th><th>Deleted by</th><th>When</th>
            </tr>
          </thead>
          <tbody>
            {list.map((x) => (
              <tr key={x.key} className="dr-click" onClick={() => setChecked((prev) => { const next = new Set(prev); if (next.has(x.key)) next.delete(x.key); else next.add(x.key); return next; })}>
                <td className="dr-checkcol"><input type="checkbox" checked={checked.has(x.key)} readOnly aria-label="Select item" /></td>
                <td><span className="dr-labelcell">{x.color && <span className="swatch" style={{ background: x.color }} />}<span className="dr-ellip">{x.what}</span></span></td>
                <td>{x.type}</td>
                <td>{x.page}</td>
                <td>{x.by || <span className="muted">—</span>}</td>
                <td title={fullTime(x.at)} className="dr-nowrap">{relTime(x.at)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </div>
  );
}

// ---------- drawer ----------
const TAB_IDS: TabId[] = ['page', 'subjects', 'bypage', 'tags', 'activity', 'marks', 'trash'];
const isTab = (v: unknown): v is TabId => typeof v === 'string' && (TAB_IDS as string[]).includes(v);
const NEEDS_MARKS: TabId[] = ['page', 'bypage', 'tags', 'marks'];

export default function BottomDrawer(p: BottomDrawerProps) {
  const { pid, conditions, tags, drawings, pages, current, version, collapsed } = p;
  const [tab, setTabState] = useState<TabId>(() => readStored(TABS_KEY, 'marks', isTab));
  const [marks, setMarks] = useState<Measurement[] | null>(null);
  const [activity, setActivity] = useState<ActivityEntry[] | null>(null);
  const [trash, setTrash] = useState<TrashData | null>(null);
  const [fields, setFields] = useState<MarkField[]>([]);
  const [fieldsNonce, setFieldsNonce] = useState(0);
  const [loading, setLoading] = useState(false);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [nonce, setNonce] = useState(0);
  const [toast, setToast] = useState<{ ok: boolean; text: string } | null>(null);
  const [pushing, setPushing] = useState(false);
  const [exportOpen, setExportOpen] = useState(false);
  /** What each data set was last loaded for, so switching tabs does not refetch unchanged data. */
  const loaded = useRef({ marks: '', activity: '', trash: '' });

  const setTab = (t: TabId) => { setTabState(t); writeStored(TABS_KEY, t); if (collapsed) p.onToggleCollapsed(); };

  useEffect(() => { setMarks(null); setActivity(null); setTrash(null); loaded.current = { marks: '', activity: '', trash: '' }; }, [pid]);

  useEffect(() => {
    if (collapsed) return;
    const what = tab === 'activity' ? 'activity' : tab === 'trash' ? 'trash' : NEEDS_MARKS.includes(tab) ? 'marks' : null;
    if (!what) return;
    const stamp = `${pid}:${version}:${nonce}`;
    if (loaded.current[what] === stamp) return;
    let dead = false;
    // First load of a data set is immediate; reloads after edits are debounced so a burst of changes costs one request.
    const timer = setTimeout(async () => {
      setLoading(true);
      try {
        if (what === 'marks') { const d = await api<Measurement[]>(`/projects/${pid}/measurements`); if (!dead) setMarks(d); }
        else if (what === 'activity') { const d = await api<ActivityEntry[]>(`/projects/${pid}/activity`); if (!dead) setActivity(d); }
        else { const d = await api<TrashData>(`/projects/${pid}/takeoff/trash`); if (!dead) setTrash(d); }
        if (!dead) { loaded.current[what] = stamp; setLoadError(null); }
      } catch (e) {
        if (!dead) setLoadError((e as Error).message || 'Could not load the takeoff data.');
      } finally { if (!dead) setLoading(false); }
    }, loaded.current[what] === '' ? 0 : 300);
    return () => { dead = true; clearTimeout(timer); };
  }, [pid, version, nonce, tab, collapsed]);

  // Custom fields are few and small: reload them with the project and after any change to them.
  useEffect(() => {
    let dead = false;
    api<MarkField[]>(`/projects/${pid}/fields`).then((f) => { if (!dead) setFields(f); }).catch(() => undefined);
    return () => { dead = true; };
  }, [pid, fieldsNonce]);

  useEffect(() => {
    if (!toast) return;
    const t = setTimeout(() => setToast(null), toast.ok ? 3500 : 7000);
    return () => clearTimeout(t);
  }, [toast]);

  const pageLabel = useMemo(() => pageLabeler(drawings, pages), [drawings, pages]);

  const rows = useMemo<Row[]>(() => {
    if (!marks) return [];
    const condById = new Map(conditions.map((c, i) => [c.id, { c, rank: i }]));
    const subjectRank = new Map([...new Set(conditions.map((c) => c.subject || ''))].sort((a, b) => (a === '' ? 1 : b === '' ? -1 : a.localeCompare(b, undefined, { numeric: true }))).map((s, i) => [s, i]));
    const tagById = new Map(tags.map((t, i) => [t.id, { t, rank: i }]));
    const drawingRank = new Map(drawings.map((d, i) => [d.id, i]));
    const labels = new Map<string, string>();
    const out: Row[] = [];
    for (const raw of marks) {
      const hit = condById.get(raw.condition_id);
      if (!hit) continue;
      const m: Measurement = { ...raw, name: raw.name ?? '', notes: raw.notes ?? '', space: raw.space ?? '', author: raw.author ?? '', multiplier: raw.multiplier > 0 ? raw.multiplier : 1 };
      const c = hit.c;
      const tag = m.tag_id != null ? tagById.get(m.tag_id) : undefined;
      const pageKey = `${m.drawing_id}:${m.page}`;
      let label = labels.get(pageKey);
      if (label === undefined) { label = pageLabel(m.drawing_id, m.page); labels.set(pageKey, label); }
      const net = m.value * m.multiplier;
      const subject = c.subject || '';
      const typed = m.space.trim(); const space = typed || m.space_auto || '';
      out.push({
        m, c, subject, subjectRank: subjectRank.get(subject) ?? 0, condRank: hit.rank,
        tagKey: tag ? tag.t.id : 'none', tagName: tag?.t.name ?? '', tagColor: tag?.t.color ?? '', tagRank: tag ? tag.rank : Number.MAX_SAFE_INTEGER,
        pageKey, pageLabel: label, pageRank: (drawingRank.get(m.drawing_id) ?? drawings.length) * 100000 + m.page,
        space, spaceAuto: !typed && space !== '',
        signed: m.deduct ? -net : net, net, perim: c.kind === 'area' ? (m.perimeter || 0) * m.multiplier : 0,
        hay: `${m.name}\n${subject}\n${c.name}\n${m.notes}\n${space}\n${m.author}`.toLowerCase(),
      });
    }
    return out;
  }, [marks, conditions, tags, drawings, pageLabel]);

  const pageRows = useMemo(() => rows.filter((r) => r.m.drawing_id === current.drawingId && r.m.page === current.page), [rows, current.drawingId, current.page]);
  const markCount = marks ? rows.length : conditions.reduce((t, c) => t + (c.measurements || 0), 0);

  const onBulk = p.onBulk;
  const runBulk = useCallback<RunBulk>(async (req, okText) => {
    try {
      const res = await onBulk(req);
      // Show the result straight away; the parent's version bump then brings the authoritative list.
      const updated = new Map(res.measurements.updated.map((m) => [m.id, m]));
      const removed = new Set(req.measurements?.remove ?? []);
      if (updated.size || removed.size) setMarks((prev) => prev && prev.filter((m) => !removed.has(m.id)).map((m) => updated.get(m.id) ?? m));
      const restoredM = new Set(req.measurements?.restore ?? []); const restoredA = new Set(req.annotations?.restore ?? []);
      if (restoredM.size || restoredA.size) {
        setTrash((prev) => prev && { measurements: prev.measurements.filter((m) => !restoredM.has(m.id)), annotations: prev.annotations.filter((a) => !restoredA.has(a.id)) });
      }
      setNonce((n) => n + 1);
      if (okText) setToast({ ok: true, text: okText });
      return res;
    } catch (e) {
      setToast({ ok: false, text: (e as Error).message || 'That change could not be saved.' });
      setNonce((n) => n + 1);
      return null;
    }
  }, [onBulk]);

  const replay = async (fn: (id: number) => Promise<void>, id: number, okText: string) => {
    try { await fn(id); setToast({ ok: true, text: okText }); } catch (e) { setToast({ ok: false, text: (e as Error).message || 'That did not work.' }); }
    setNonce((n) => n + 1);
  };
  async function push() {
    setPushing(true);
    try { await p.onPushToEstimate(); setToast({ ok: true, text: 'Takeoff quantities were pushed to the estimate.' }); } catch (e) {
      setToast({ ok: false, text: `Push to estimate failed: ${(e as Error).message || 'unknown error'}` });
    } finally { setPushing(false); }
  }
  function startResize(e: ReactPointerEvent) {
    if (collapsed) return;
    e.preventDefault();
    const y0 = e.clientY; const h0 = Math.min(p.height, window.innerHeight * 0.42); const resize = p.onResize;
    const move = (ev: PointerEvent) => resize(Math.round(Math.max(120, Math.min(window.innerHeight * 0.42, h0 + (y0 - ev.clientY)))));
    const up = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); document.body.classList.remove('dr-resizing'); };
    window.addEventListener('pointermove', move);
    window.addEventListener('pointerup', up);
    document.body.classList.add('dr-resizing');
  }

  const tabs: { id: TabId; title: string }[] = [
    { id: 'page', title: 'Current page' },
    { id: 'subjects', title: 'Subjects' },
    { id: 'bypage', title: 'By page' },
    { id: 'tags', title: `Tags (${tags.length})` },
    { id: 'activity', title: 'Activity' },
    { id: 'marks', title: `Measurements (${num(markCount)})` },
    { id: 'trash', title: 'Trash' },
  ];
  const marksLoading = marks === null && (loading || !loadError);
  const currentTitle = current.drawingId != null ? pageLabel(current.drawingId, current.page) : '';

  return (
    <section className={`dr-root${collapsed ? ' collapsed' : ''}`} style={collapsed ? undefined : { height: p.height, maxHeight: '42vh' }} aria-label="Takeoff quantities">
      {!collapsed && <div className="dr-grip" onPointerDown={startResize} title="Drag to resize" />}
      <div className="dr-tabs">
        <button className="btn sm icon dr-collapse" onClick={p.onToggleCollapsed} title={collapsed ? 'Show the panel' : 'Hide the panel'} aria-expanded={!collapsed}>
          <span style={{ display: 'inline-flex', transform: collapsed ? 'rotate(-90deg)' : 'rotate(90deg)' }}><Chevron open={false} /></span>
        </button>
        <div className="dr-tablist" role="tablist">
          {tabs.map((t) => (
            <button key={t.id} role="tab" aria-selected={!collapsed && tab === t.id} className={`dr-tab${!collapsed && tab === t.id ? ' active' : ''}`} onClick={() => setTab(t.id)}>{t.title}</button>
          ))}
        </div>
        <span className="dr-total" title="Marks in this project">{rows.length}</span>
        <span className="spacer" />
        {loading && !collapsed && <span className="dr-spin" aria-label="Loading" />}
        <button className="btn sm dr-push" disabled={pushing} onClick={() => void push()} title="Send the takeoff quantities to the estimate">
          {pushing ? <span className="dr-spin light" /> : <span aria-hidden>→</span>}Push to Estimate
        </button>
        <button className="dr-link" onClick={() => { window.location.href = `/api/projects/${pid}/takeoff.xlsx`; }} title="Download the takeoff as an Excel workbook">Excel</button>
        <button className="dr-link" onClick={() => setExportOpen(true)} title="Export the plans with the marks drawn on them">PDF</button>
      </div>

      {!collapsed && (
        <div className="dr-body">
          {loadError && <div className="dr-error dr-loaderr">{loadError} <button className="btn sm" onClick={() => setNonce((n) => n + 1)}>Try again</button></div>}
          {tab === 'page' && <CurrentPageTab rows={pageRows} loading={marksLoading} title={currentTitle} selectedIds={p.selectedIds} onSelect={p.onSelect} hiddenLabels={p.hiddenLabels} onToggleHidden={p.onToggleHidden} />}
          {tab === 'subjects' && <SubjectsTab conditions={conditions} />}
          {tab === 'bypage' && <ByPageTab rows={rows} loading={marksLoading} current={current} onOpenMark={p.onOpenMark} />}
          {tab === 'tags' && <TagsTab rows={rows} loading={marksLoading} tags={tags} hiddenTags={p.hiddenTags} onToggleHidden={p.onToggleHidden} />}
          {tab === 'activity' && (
            <ActivityTab entries={activity} pageLabel={pageLabel}
              onUndo={(id) => replay(p.onUndoActivity, id, 'Change undone.')} onRedo={(id) => replay(p.onRedoActivity, id, 'Change applied again.')} />
          )}
          {tab === 'marks' && (
            <MarksTab fields={fields} pid={pid} onFieldsChanged={() => setFieldsNonce((n) => n + 1)} rows={rows} loading={marksLoading} conditions={conditions} tags={tags} current={current} selectedIds={p.selectedIds} onSelect={p.onSelect}
              onOpenMark={p.onOpenMark} runBulk={runBulk} hiddenLabels={p.hiddenLabels} hiddenTags={p.hiddenTags} onToggleHidden={p.onToggleHidden} />
          )}
          {tab === 'trash' && <TrashTab trash={trash} conditions={conditions} pageLabel={pageLabel} runBulk={runBulk} />}
        </div>
      )}

      {toast && <div className={`dr-toast${toast.ok ? '' : ' err'}`} role="status" onClick={() => setToast(null)}>{toast.text}</div>}
      <ExportPdfDialog open={exportOpen} onClose={() => setExportOpen(false)} pid={pid} drawings={drawings} pages={pages} conditions={conditions} tags={tags}
        current={current} hiddenLabels={p.hiddenLabels} />
    </section>
  );
}
