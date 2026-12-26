import { useMemo, useRef, useState } from 'react';
import { api, money, num, TRADES } from '../api';
import type { Condition, MarkerShape } from '../api';
import { parseFeet } from '../../shared/geometry';
import { MarkerIcon } from './MarkerIcon';
import LabelSettings, { ColorPicker, KIND_LABEL, PALETTE, ShapePicker } from './LabelSettings';
import './subjects.css';

export interface SubjectsPanelProps {
  pid: number;
  conditions: Condition[];
  activeLabelId: number | null;
  onActivate(id: number): void;
  hidden: Set<number>;
  onToggleHidden(ids: number[], hide: boolean): void;
  onChanged(): Promise<void> | void;
  onCollapse(): void;
  /** A label edit was logged in the activity log (so Ctrl+Z can undo it). */
  onLogged?(activityId: number): void;
}

const NONE = '';
const NONE_LABEL = 'No subject';
const DND = 'application/x-ne-label';

interface Group { subject: string; labels: Condition[]; cost: number }

const fmtQty = (c: Condition) => `${num(c.report_qty, c.report_unit === 'EA' ? 0 : 2)} ${c.report_unit || c.unit}`;

export default function SubjectsPanel(p: SubjectsPanelProps) {
  const { pid, conditions, activeLabelId, hidden } = p;
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [editing, setEditing] = useState<Condition | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [error, setError] = useState('');

  const needle = q.trim().toLowerCase();
  const groups = useMemo<Group[]>(() => {
    const m = new Map<string, Condition[]>();
    for (const c of conditions) {
      const hay = `${c.subject} ${c.name} ${c.trade} ${c.notes}`.toLowerCase();
      if (needle && !hay.includes(needle)) continue;
      const k = c.subject || NONE;
      (m.get(k) ?? m.set(k, []).get(k)!).push(c);
    }
    return [...m.entries()]
      .map(([subject, labels]) => ({ subject, labels, cost: labels.reduce((t, c) => t + (c.cost || 0), 0) }))
      .sort((a, b) => (a.subject === NONE ? 1 : b.subject === NONE ? -1 : a.subject.localeCompare(b.subject, undefined, { numeric: true })));
  }, [conditions, needle]);

  const subjectNames = useMemo(() => [...new Set(conditions.map((c) => c.subject).filter(Boolean))].sort(), [conditions]);
  const isOpen = (s: string) => !!needle || !collapsed.has(s);
  const visible = useMemo(() => groups.filter((g) => isOpen(g.subject)).flatMap((g) => g.labels), [groups, collapsed, needle]); // eslint-disable-line react-hooks/exhaustive-deps

  const guard = async (fn: () => Promise<unknown>) => {
    setError('');
    try { await fn(); await p.onChanged(); } catch (e) { setError((e as Error).message); }
  };
  const toggle = (s: string) => setCollapsed((prev) => { const n = new Set(prev); if (n.has(s)) n.delete(s); else n.add(s); return n; });
  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed.has(g.subject));

  const duplicate = (c: Condition) => guard(async () => {
    const r = await api<{ id: number }>(`/conditions/${c.id}/duplicate`, { method: 'POST' });
    await p.onChanged();
    p.onActivate(r.id);
  });
  const remove = (c: Condition) => {
    if (c.locked) { setError(`"${c.name}" is locked. Unlock it in Label settings before deleting it.`); return; }
    const marks = c.measurements ? ` and its ${c.measurements} mark${c.measurements === 1 ? '' : 's'}` : '';
    if (!window.confirm(`Delete label "${c.name}"${marks}? This cannot be undone.`)) return;
    void guard(() => api(`/conditions/${c.id}`, { method: 'DELETE' }));
  };
  const commitRename = () => {
    const from = renaming; const to = renameVal.trim();
    setRenaming(null);
    if (from === null || !to || to === from) return;
    void guard(() => api(`/projects/${pid}/subjects/rename`, { method: 'POST', json: { from, to } }));
  };
  const drop = (subject: string, e: React.DragEvent) => {
    e.preventDefault(); setDragOver(null);
    const id = Number(e.dataTransfer.getData(DND));
    const c = conditions.find((x) => x.id === id);
    if (!c || (c.subject || NONE) === subject) return;
    void guard(() => api(`/projects/${pid}/conditions/regroup`, { method: 'POST', json: { ids: [id], subject } }));
  };
  const onKey = (e: React.KeyboardEvent) => {
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    if ((e.target as HTMLElement).tagName === 'INPUT') return;
    e.preventDefault();
    if (!visible.length) return;
    const i = visible.findIndex((c) => c.id === activeLabelId);
    const n = e.key === 'ArrowDown' ? (i < 0 ? 0 : Math.min(visible.length - 1, i + 1)) : (i < 0 ? visible.length - 1 : Math.max(0, i - 1));
    p.onActivate(visible[n].id);
  };

  return (
    <div className="sj-panel">
      <div className="sj-head">
        <b>Subjects &amp; labels</b><span className="badge">{conditions.length}</span>
        <span className="spacer" />
        <button className="btn sm icon" title={allCollapsed ? 'Expand all' : 'Collapse all'} onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(groups.map((g) => g.subject)))}>
          {allCollapsed ? '▾▾' : '▸▸'}
        </button>
        <button className="btn sm icon" title="Collapse panel" onClick={p.onCollapse}>«</button>
      </div>
      <div className="sj-tools">
        <input placeholder="Search subjects, labels, trades" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1 }}
          onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); }} />
        <button className={`btn sm${creating ? ' on' : ''}`} onClick={() => setCreating((v) => !v)}>+ New subject &amp; label</button>
      </div>
      {error && <div className="sj-err" style={{ margin: '0 8px 6px' }}>{error}</div>}
      {creating && (
        <NewLabelForm pid={pid} subjects={subjectNames} defaultSubject={conditions.find((c) => c.id === activeLabelId)?.subject ?? ''} count={conditions.length}
          onCancel={() => setCreating(false)}
          onCreated={async (id) => { setCreating(false); await p.onChanged(); p.onActivate(id); }} />
      )}
      <div className="sj-tree" tabIndex={0} onKeyDown={onKey} role="tree">
        {groups.length === 0 && <div className="empty">{conditions.length ? 'No labels match your search.' : 'No labels yet. Create one to start measuring.'}</div>}
        {groups.map((g) => {
          const open = isOpen(g.subject);
          const ids = g.labels.map((c) => c.id);
          const allHidden = ids.every((id) => hidden.has(id));
          return (
            <div key={g.subject || '__none'}>
              <div className={`sj-subject${dragOver === g.subject ? ' drop' : ''}`} role="treeitem" aria-expanded={open}
                onClick={() => toggle(g.subject)}
                onDragOver={(e) => { if (e.dataTransfer.types.includes(DND)) { e.preventDefault(); setDragOver(g.subject); } }}
                onDragLeave={() => setDragOver((d) => (d === g.subject ? null : d))}
                onDrop={(e) => drop(g.subject, e)}>
                <span className="sj-caret">{open ? '▾' : '▸'}</span>
                {renaming === g.subject ? (
                  <input autoFocus value={renameVal} onClick={(e) => e.stopPropagation()} onChange={(e) => setRenameVal(e.target.value)} onBlur={commitRename}
                    onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commitRename(); else if (e.key === 'Escape') setRenaming(null); }} style={{ flex: 1, padding: '2px 6px' }} />
                ) : (
                  <span className="sj-sname" title={g.subject === NONE ? NONE_LABEL : `${g.subject} (double-click to rename)`}
                    onDoubleClick={(e) => { if (g.subject === NONE) return; e.stopPropagation(); setRenaming(g.subject); setRenameVal(g.subject); }}>
                    {g.subject === NONE ? NONE_LABEL : g.subject}
                  </span>
                )}
                <span className="badge">{g.labels.length}</span>
                <span className="sj-cost small muted">{money(g.cost)}</span>
                <button className="btn sm icon sj-act" title={allHidden ? 'Show all labels' : 'Hide all labels'}
                  onClick={(e) => { e.stopPropagation(); p.onToggleHidden(ids, !allHidden); }}>{allHidden ? '◌' : '◉'}</button>
              </div>
              {open && g.labels.map((c) => {
                const h = hidden.has(c.id);
                return (
                  <div key={c.id} role="treeitem" aria-selected={c.id === activeLabelId}
                    className={`sj-label${c.id === activeLabelId ? ' active' : ''}${h ? ' off' : ''}`} draggable
                    onDragStart={(e) => { e.dataTransfer.setData(DND, String(c.id)); e.dataTransfer.effectAllowed = 'move'; }}
                    onClick={() => p.onActivate(c.id)} onDoubleClick={() => setEditing(c)}>
                    {c.kind === 'count' ? <MarkerIcon shape={c.marker as MarkerShape} color={c.color} size={14} />
                      : <span className="swatch" style={{ background: c.color, borderRadius: c.kind === 'linear' ? 6 : 3, height: c.kind === 'linear' ? 5 : 12 }} />}
                    <span className="sj-lname" title={`${c.name} (${KIND_LABEL[c.kind]}, ${c.trade})`}>{c.name}</span>
                    {!!c.locked && <span className="sj-lock" title="Locked: marks cannot be drawn, moved, reshaped or deleted" aria-label="Locked">🔒</span>}
                    <span className="sj-qty small">{fmtQty(c)}</span>
                    <span className="badge" title={`${c.measurements} mark${c.measurements === 1 ? '' : 's'}`}>{c.measurements}</span>
                    <span className="sj-acts">
                      <button className="btn sm icon" title="Settings" onClick={(e) => { e.stopPropagation(); setEditing(c); }}>⚙</button>
                      <button className="btn sm icon" title="Duplicate" onClick={(e) => { e.stopPropagation(); void duplicate(c); }}>⧉</button>
                      <button className="btn sm icon" title={h ? 'Show on drawing' : 'Hide from drawing'} onClick={(e) => { e.stopPropagation(); p.onToggleHidden([c.id], !h); }}>{h ? '◌' : '◉'}</button>
                      <button className="btn sm icon danger" title="Delete" onClick={(e) => { e.stopPropagation(); remove(c); }}>✕</button>
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>
      <LabelSettings open={!!editing} condition={editing ? conditions.find((c) => c.id === editing.id) ?? editing : null} pid={pid}
        onClose={() => setEditing(null)} onSaved={(aid) => { if (aid) p.onLogged?.(aid); void p.onChanged(); }} />
    </div>
  );
}

export function NewLabelForm({ pid, subjects, defaultSubject, count, onCancel, onCreated }: {
  pid: number; subjects: string[]; defaultSubject: string; count: number; onCancel(): void; onCreated(id: number): void | Promise<void>;
}) {
  const [subject, setSubject] = useState(defaultSubject);
  const [name, setName] = useState('');
  const [kind, setKind] = useState<Condition['kind']>('area');
  const [trade, setTrade] = useState('General');
  const [color, setColor] = useState(PALETTE[count % PALETTE.length]);
  const [marker, setMarker] = useState<MarkerShape>('circle');
  // Wall labels need a height; asking here saves a second trip into Label settings for every wall type.
  const [height, setHeight] = useState('');
  const [measureBy, setMeasureBy] = useState<'length' | 'wall_area' | null>(null);
  const [err, setErr] = useState('');
  const [busy, setBusy] = useState(false);
  const nameRef = useRef<HTMLInputElement>(null);
  const heightFt = height.trim() ? parseFeet(height) : 0;
  const effMeasure = measureBy ?? ((heightFt ?? 0) > 0 ? 'wall_area' : 'length');

  const submit = async () => {
    if (!name.trim()) { setErr('Give the label a name.'); nameRef.current?.focus(); return; }
    if (kind === 'linear' && (heightFt === null || heightFt < 0)) { setErr(`Height "${height}" is not valid. Try 9, 9'6" or 18'-4 1/8".`); return; }
    if (kind === 'linear' && effMeasure === 'wall_area' && !heightFt) { setErr('Wall area needs a height.'); return; }
    setBusy(true); setErr('');
    try {
      const wall = kind === 'linear' ? { height_ft: heightFt ?? 0, measure_by: effMeasure } : {};
      const r = await api<{ id: number }>(`/projects/${pid}/conditions`, {
        method: 'POST', json: { name: name.trim(), subject: subject.trim(), kind, trade, color, ...(kind === 'count' ? { marker } : {}), ...wall },
      });
      await onCreated(r.id);
    } catch (e) { setErr((e as Error).message); setBusy(false); }
  };
  const listId = `sj-subjects-${pid}`;
  return (
    <div className="sj-form-inline" onKeyDown={(e) => {
      if (e.key === 'Escape') { e.stopPropagation(); onCancel(); }
      else if (e.key === 'Enter' && (e.target as HTMLElement).tagName !== 'BUTTON') { e.preventDefault(); void submit(); }
    }}>
      {err && <div className="sj-err">{err}</div>}
      <label className="field">Subject
        <input list={listId} value={subject} onChange={(e) => setSubject(e.target.value)} placeholder="Pick or type a new subject" autoFocus />
        <datalist id={listId}>{subjects.map((s) => <option key={s} value={s} />)}</datalist>
      </label>
      <label className="field">Label name<input ref={nameRef} value={name} onChange={(e) => setName(e.target.value)} placeholder="e.g. Exterior walls" /></label>
      <div className="row" style={{ flexWrap: 'nowrap' }}>
        <label className="field" style={{ flex: 1 }}>Measurement
          <select value={kind} onChange={(e) => setKind(e.target.value as Condition['kind'])}>
            {(Object.keys(KIND_LABEL) as (keyof typeof KIND_LABEL)[]).map((k) => <option key={k} value={k}>{KIND_LABEL[k]}</option>)}
          </select></label>
        <label className="field" style={{ flex: 1 }}>Trade
          <select value={trade} onChange={(e) => setTrade(e.target.value)}>{TRADES.map((t) => <option key={t}>{t}</option>)}</select></label>
      </div>
      {kind === 'linear' && (
        <div className="row" style={{ flexWrap: 'nowrap' }}>
          <label className="field" style={{ flex: 1 }}>Height (ft-in)
            <input value={height} onChange={(e) => setHeight(e.target.value)} placeholder={`e.g. 18'-4 1/8"`} aria-invalid={heightFt === null} />
            <span className="small muted" style={{ minHeight: 14 }}>
              {height.trim() ? (heightFt === null ? 'Could not read that height' : `= ${heightFt.toFixed(3)} ft`) : 'Leave blank for length only'}
            </span>
          </label>
          <label className="field" style={{ flex: 1 }}>Measure by
            <select value={effMeasure} onChange={(e) => setMeasureBy(e.target.value as 'length' | 'wall_area')}>
              <option value="length">Length (LF)</option>
              <option value="wall_area" title="Length × height">Wall area (SF)</option>
            </select></label>
        </div>
      )}
      <div className="field">Colour<ColorPicker value={color} onChange={setColor} /></div>
      {kind === 'count' && <div className="field">Marker<ShapePicker value={marker} color={color} onChange={setMarker} /></div>}
      <div className="row">
        <span className="spacer" />
        <button className="btn sm" onClick={onCancel}>Cancel</button>
        <button className="btn sm primary" disabled={busy} onClick={() => void submit()}>{busy ? 'Creating…' : 'Create & draw'}</button>
      </div>
    </div>
  );
}
