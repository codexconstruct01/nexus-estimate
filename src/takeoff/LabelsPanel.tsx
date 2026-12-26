/**
 * Labels panel of the Studio workspace: subjects with their colour family, labels with a type icon, two-line
 * name, quantity and hover actions; tick labels for bulk show / hide / style / move / lock / delete.
 * Clicking a label arms it for drawing (as before); ticking it focuses its marks on the sheet.
 */
import { useMemo, useState } from 'react';
import { api } from '../api';
import type { Condition } from '../api';
import LabelSettings, { currentAuthor } from './LabelSettings';
import LibraryDialog from './LibraryDialog';
import { NewLabelForm } from './SubjectsPanel';
import { FAMILIES, famOf, labelSpec, plural, unitQty, type FamilyId, type Format } from './studio';
import { Icon } from './icons';
import { KindIcon, MenuItem, Popover, StylePicker, anchorOf, type LabelStyle, type PopAnchor } from './StudioUI';

const NONE = '';
const DND = 'application/x-ne-label';

export interface LabelsPanelProps {
  pid: number;
  conditions: Condition[];
  fmt: Format;
  colorOf(c: Condition): string;
  activeLabelId: number | null;
  onActivate(id: number): void;
  hidden: Set<number>;
  onSetHidden(ids: number[], hide: boolean): void;
  /** Ticked labels (bulk actions; their marks are focused on the sheet). */
  selected: Set<number>;
  onSelect(ids: Set<number>): void;
  subjFam: Record<string, FamilyId>;
  onSubjFam(subject: string, f: FamilyId): void;
  /** Marks and quantity of each label on the open sheet. */
  /** Marks of each label on the open sheet; qty is reported the same way as the project total (waste, measure by). */
  sheetQty: Map<number, { n: number; qty: number; net: number }>;
  scope: 'all' | 'sheet'; onScope(s: 'all' | 'sheet'): void;
  sort: 'order' | 'name' | 'qty'; onSort(s: 'order' | 'name' | 'qty'): void;
  /** Saves fields on labels (style, lock …); each change is logged so Ctrl+Z undoes it. */
  onPatch(ids: number[], patch: LabelStyle & { locked?: number }, summary?: string): Promise<void>;
  /** Different style per label in one undo step (a subject family's shades). */
  onPatchEach(items: ({ id: number } & LabelStyle)[]): Promise<void>;
  onSelectMarks(labelIds: number[]): void;
  onChanged(): Promise<void> | void;
  onLogged(activityId: number): void;
  onError(msg: string): void;
}

type Pop =
  | { k: 'style'; ids: number[]; at: PopAnchor }
  | { k: 'fam'; subject: string; at: PopAnchor }
  | { k: 'more'; id: number; at: PopAnchor }
  | { k: 'move'; ids: number[]; at: PopAnchor }
  | { k: 'view'; at: PopAnchor };

export default function LabelsPanel(p: LabelsPanelProps) {
  const { conditions, fmt, hidden, selected } = p;
  const [q, setQ] = useState('');
  const [collapsed, setCollapsed] = useState<Set<string>>(new Set());
  const [creating, setCreating] = useState(false);
  const [library, setLibrary] = useState(false);
  const [editing, setEditing] = useState<number | null>(null);
  const [renaming, setRenaming] = useState<string | null>(null);
  const [renameVal, setRenameVal] = useState('');
  const [dragOver, setDragOver] = useState<string | null>(null);
  const [pop, setPop] = useState<Pop | null>(null);
  const [anchorId, setAnchorId] = useState<number | null>(null);
  const [newSubject, setNewSubject] = useState('');
  const [err, setErr] = useState('');

  const subjects = useMemo(() => [...new Set(conditions.map((c) => c.subject || NONE))], [conditions]);
  const qtyOf = (c: Condition) => (p.scope === 'sheet' ? p.sheetQty.get(c.id)?.qty ?? 0 : c.report_qty);
  const needle = q.trim().toLowerCase();
  const groups = useMemo(() => {
    const m = new Map<string, Condition[]>();
    for (const c of conditions) {
      if (needle && !`${c.subject} ${c.name} ${c.trade} ${c.notes}`.toLowerCase().includes(needle)) continue;
      if (p.scope === 'sheet' && !(p.sheetQty.get(c.id)?.n)) continue;
      const k = c.subject || NONE;
      (m.get(k) ?? m.set(k, []).get(k)!).push(c);
    }
    const sorted = [...m.entries()].sort(([a], [b]) => (a === NONE ? 1 : b === NONE ? -1 : a.localeCompare(b, undefined, { numeric: true })));
    return sorted.map(([subject, labels]) => {
      const list = [...labels];
      if (p.sort === 'name') list.sort((a, b) => a.name.localeCompare(b.name, undefined, { numeric: true }));
      if (p.sort === 'qty') list.sort((a, b) => qtyOf(b) - qtyOf(a));
      return { subject, labels: list };
    });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [conditions, needle, p.scope, p.sheetQty, p.sort]);
  const visible = useMemo(() => groups.filter((g) => !!needle || !collapsed.has(g.subject)).flatMap((g) => g.labels), [groups, collapsed, needle]);
  const byId = useMemo(() => new Map(conditions.map((c) => [c.id, c])), [conditions]);
  const selList = [...selected].map((id) => byId.get(id)).filter((c): c is Condition => !!c);

  const guard = async (fn: () => Promise<unknown>) => {
    setErr('');
    try { await fn(); await p.onChanged(); } catch (e) { setErr((e as Error).message); }
  };
  const tick = (id: number, e: { shiftKey: boolean }) => {
    const n = new Set(selected);
    if (e.shiftKey && anchorId != null) {
      const a = visible.findIndex((c) => c.id === anchorId); const b = visible.findIndex((c) => c.id === id);
      if (a >= 0 && b >= 0) { for (let i = Math.min(a, b); i <= Math.max(a, b); i++) n.add(visible[i].id); p.onSelect(n); return; }
    }
    if (n.has(id)) n.delete(id); else n.add(id);
    setAnchorId(id); p.onSelect(n);
  };
  const tickSubject = (ids: number[]) => {
    const all = ids.every((id) => selected.has(id));
    const n = new Set(selected); for (const id of ids) { if (all) n.delete(id); else n.add(id); }
    p.onSelect(n);
  };
  const solo = (id: number) => {
    const others = conditions.filter((c) => c.id !== id).map((c) => c.id);
    const isSolo = !hidden.has(id) && others.every((o) => hidden.has(o));
    if (isSolo) p.onSetHidden(others, false); else { p.onSetHidden(others, true); p.onSetHidden([id], false); }
  };
  const duplicate = (c: Condition) => guard(async () => {
    const r = await api<{ id: number }>(`/conditions/${c.id}/duplicate`, { method: 'POST' });
    await p.onChanged(); p.onActivate(r.id);
  });
  const remove = (ids: number[]) => {
    const list = ids.map((id) => byId.get(id)).filter((c): c is Condition => !!c);
    const locked = list.filter((c) => c.locked);
    const go = list.filter((c) => !c.locked);
    if (!go.length) { setErr(`${locked.length === 1 ? `"${locked[0].name}" is` : 'These labels are'} locked. Unlock before deleting.`); return; }
    const marks = go.reduce((t, c) => t + (c.measurements || 0), 0);
    const names = go.slice(0, 6).map((c) => `• ${c.name}`).join('\n') + (go.length > 6 ? `\n• …and ${go.length - 6} more` : '');
    const what = go.length === 1 ? `label "${go[0].name}"` : `${go.length} labels:\n${names}\n`;
    if (!window.confirm(`Delete ${what}${marks ? ` and ${plural(marks, 'mark')}` : ''}? This cannot be undone.${locked.length ? `\n${plural(locked.length, 'locked label')} will be kept.` : ''}`)) return;
    void (async () => {
      setErr('');
      const done: number[] = [];
      try { for (const c of go) { await api(`/conditions/${c.id}`, { method: 'DELETE' }); done.push(c.id); } }
      catch (e) { setErr((e as Error).message); }
      finally {
        // Always refresh: labels deleted before a failure must not stay on screen.
        const n = new Set(selected); for (const id of done) n.delete(id); p.onSelect(n);
        try { await p.onChanged(); } catch { /* the list reloads on the next change */ }
      }
    })();
  };
  const moveTo = (ids: number[], subject: string) => {
    if (!ids.length) return;
    void guard(async () => {
      const r = await api<{ activity_id?: number | null }>(`/projects/${p.pid}/conditions/regroup`, { method: 'POST', json: { ids, subject, author: currentAuthor() } });
      if (r.activity_id) p.onLogged(r.activity_id);
    });
  };
  const commitRename = () => {
    const from = renaming; const to = renameVal.trim();
    setRenaming(null);
    if (from === null || !to || to === from) return;
    if (subjects.includes(to) && !window.confirm(`A subject called "${to}" already exists. Merge "${from}" into it?`)) return;
    void guard(async () => {
      const r = await api<{ activity_id?: number | null }>(`/projects/${p.pid}/subjects/rename`, { method: 'POST', json: { from, to, author: currentAuthor() } });
      if (r.activity_id) p.onLogged(r.activity_id);
      // The subject keeps the colour family it had (unless it merged into one that has its own).
      if (p.subjFam[from] && !p.subjFam[to]) p.onSubjFam(to, p.subjFam[from]);
    });
  };
  const applyFamily = (subject: string, f: FamilyId) => {
    p.onSubjFam(subject, f);
    const labels = conditions.filter((c) => (c.subject || NONE) === subject);
    const cols = FAMILIES[f].colors;
    const items = labels.map((c, i) => ({ id: c.id, color: cols[i % cols.length] })).filter((x, i) => labels[i].color.toLowerCase() !== x.color);
    void p.onPatchEach(items); // one undo step for the whole subject
  };
  const onKey = (e: React.KeyboardEvent) => {
    const tag = (e.target as HTMLElement).tagName;
    if (tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT') return;
    if (e.key === 'Escape' && selected.size) { e.stopPropagation(); p.onSelect(new Set()); return; }
    // Arrows and Delete pressed in the list belong to the list, not to the sheet (no nudging or deleting marks by accident).
    if (e.key === 'Delete' || e.key === 'Backspace') { e.stopPropagation(); e.preventDefault(); if (selected.size) remove([...selected]); return; }
    if (e.key !== 'ArrowDown' && e.key !== 'ArrowUp') return;
    e.preventDefault(); e.stopPropagation();
    if (!visible.length) return;
    const i = visible.findIndex((c) => c.id === p.activeLabelId);
    const n = e.key === 'ArrowDown' ? (i < 0 ? 0 : Math.min(visible.length - 1, i + 1)) : (i < 0 ? visible.length - 1 : Math.max(0, i - 1));
    p.onActivate(visible[n].id);
  };
  const qtyText = (c: Condition) => {
    return unitQty(fmt, qtyOf(c), c.report_unit || c.unit);
  };
  // The sheet may be painted with a display scheme; the picker always shows and edits the saved label colours.
  const schemeNote = conditions.some((c) => p.colorOf(c).toLowerCase() !== c.color.toLowerCase())
    ? 'The sheet is using a display colour scheme. These are the saved label colours (used in exports); switch the scheme to "Saved label colours" to see them on the sheet.' : undefined;
  const allCollapsed = groups.length > 0 && groups.every((g) => collapsed.has(g.subject));

  return (
    <div className={`st-lpanel-in${selected.size ? ' st-multi' : ''}`} style={{ display: 'flex', flexDirection: 'column', minHeight: 0, flex: 1 }}>
      <div className="st-ph">
        <h3>Labels</h3><span className="st-c">{conditions.length}</span>
        <span className="st-acts">
          <button className="st-ib" title="View options: scope and sort" onClick={(e) => setPop({ k: 'view', at: anchorOf(e.currentTarget) })}><Icon name="sort" size={16} /></button>
          <button className="st-ib" title={allCollapsed ? 'Expand all subjects' : 'Collapse all subjects'} onClick={() => setCollapsed(allCollapsed ? new Set() : new Set(groups.map((g) => g.subject)))}>
            <Icon name={allCollapsed ? 'expand' : 'collapse'} size={16} />
          </button>
          <button className="st-ib" title="Electrical library: ready-made labels, assemblies and scope checklist" aria-label="Electrical library" onClick={() => setLibrary(true)}><Icon name="layers" size={16} /></button>
          <button className={`st-ib${creating ? ' on' : ''}`} title="New subject or label" onClick={() => setCreating((v) => !v)}><Icon name="plus" size={16} /></button>
        </span>
      </div>
      <div className="st-psearch">
        <Icon name="search" size={14} />
        <input placeholder="Find a label, subject or trade" value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') setQ(''); }} />
        {q && <button className="st-ib sm" onClick={() => setQ('')} title="Clear"><Icon name="x" size={13} /></button>}
      </div>
      <div className="st-tools">
        <span className="st-seg">
          <button className={p.scope === 'all' ? 'on' : ''} onClick={() => p.onScope('all')} title="Every label, project totals">All sheets</button>
          <button className={p.scope === 'sheet' ? 'on' : ''} onClick={() => p.onScope('sheet')} title="Only labels with marks on the open sheet, with this sheet's quantities">This sheet</button>
        </span>
      </div>
      {err && <div className="st-err" onClick={() => setErr('')}>{err}</div>}
      {creating && (
        <div style={{ margin: '0 4px' }}>
          <NewLabelForm key={newSubject || '__any'} pid={p.pid} subjects={subjects.filter(Boolean)} defaultSubject={newSubject || (byId.get(p.activeLabelId ?? -1)?.subject ?? '')} count={conditions.length}
            onCancel={() => { setCreating(false); setNewSubject(''); }}
            onCreated={async (id) => { setCreating(false); setNewSubject(''); await p.onChanged(); p.onActivate(id); }} />
        </div>
      )}
      {selected.size > 0 && (
        <div className="st-bulk">
          <b>{plural(selected.size, 'label')}</b>
          <button title="Show on the sheet" onClick={() => p.onSetHidden([...selected], false)}><Icon name="eye" size={14} /></button>
          <button title="Hide from the sheet" onClick={() => p.onSetHidden([...selected], true)}><Icon name="eyeOff" size={14} /></button>
          <button title="Colour and line style" onClick={(e) => setPop({ k: 'style', ids: [...selected], at: anchorOf(e.currentTarget) })}><Icon name="palette" size={14} />Style</button>
          <button title="Move to another subject" onClick={(e) => setPop({ k: 'move', ids: [...selected], at: anchorOf(e.currentTarget) })}><Icon name="labels" size={14} />Move</button>
          <button title="Select their marks on this sheet" onClick={() => p.onSelectMarks([...selected])}><Icon name="select" size={14} /></button>
          <button title={selList.every((c) => c.locked) ? 'Unlock' : 'Lock (marks cannot be drawn, moved or deleted)'}
            onClick={() => void p.onPatch([...selected], { locked: selList.every((c) => c.locked) ? 0 : 1 })}>
            <Icon name={selList.every((c) => c.locked) ? 'unlock' : 'lock'} size={14} />
          </button>
          <button className="danger" title="Delete" onClick={() => remove([...selected])}><Icon name="trash" size={14} /></button>
          <button title="Clear the selection (Esc)" onClick={() => p.onSelect(new Set())}><Icon name="x" size={14} /></button>
        </div>
      )}
      <div className="st-pscroll" tabIndex={0} onKeyDown={onKey} role="tree">
        {groups.length === 0 && (
          <div className="st-empty">
            {!conditions.length && <p style={{ marginTop: 0 }}><button className="st-btn" onClick={() => setLibrary(true)}><Icon name="layers" size={15} />Open the electrical library</button></p>}
            {conditions.length ? (p.scope === 'sheet' && !needle ? 'No marks on this sheet yet. Switch to All sheets to see every label.' : 'No labels match.') : 'No labels yet. Use + to create a subject and label, then start measuring.'}
          </div>
        )}
        {groups.map((g) => {
          const open = !!needle || !collapsed.has(g.subject);
          const ids = g.labels.map((c) => c.id);
          const allHidden = ids.every((id) => hidden.has(id));
          const fam = famOf(g.subject, subjects, p.subjFam);
          const ticked = ids.filter((id) => selected.has(id)).length;
          const totals = new Map<string, number>();
          for (const c of g.labels) { const u = c.report_unit || c.unit; totals.set(u, (totals.get(u) ?? 0) + qtyOf(c)); }
          const totText = [...totals.entries()].filter(([, v]) => v).map(([u, v]) => (u === 'SF' ? fmt.area(v) : u === 'LF' ? fmt.lf(v) : u === 'EA' ? fmt.count(v) : `${fmt.nf(v, 1)} ${u}`)).join(' · ');
          return (
            <div key={g.subject || '__none'}>
              <div className={`st-sj${open ? '' : ' col'}${dragOver === g.subject ? ' drop' : ''}`} role="treeitem" aria-expanded={open}
                onClick={() => setCollapsed((prev) => { const n = new Set(prev); if (n.has(g.subject)) n.delete(g.subject); else n.add(g.subject); return n; })}
                onDragOver={(e) => { if (e.dataTransfer.types.includes(DND)) { e.preventDefault(); setDragOver(g.subject); } }}
                onDragLeave={() => setDragOver((d) => (d === g.subject ? null : d))}
                onDrop={(e) => {
                  e.preventDefault(); setDragOver(null);
                  const raw = e.dataTransfer.getData(DND); const list = raw.split(',').map(Number).filter((id) => byId.has(id) && (byId.get(id)!.subject || NONE) !== g.subject);
                  moveTo(list, g.subject);
                }}>
                <span className="st-tw"><Icon name="chevD" size={14} /></span>
                <button className={`st-cb${ticked && ticked === ids.length ? ' on' : ticked ? ' mid' : ''}`} style={{ opacity: ticked ? 1 : undefined }} title="Tick every label in this subject"
                  onClick={(e) => { e.stopPropagation(); tickSubject(ids); }} />
                <button className="st-fam" title={`${FAMILIES[fam].name} family · click to change`} style={{ background: `linear-gradient(90deg, ${FAMILIES[fam].colors.slice(0, 4).join(',')})` }}
                  onClick={(e) => { e.stopPropagation(); setPop({ k: 'fam', subject: g.subject, at: anchorOf(e.currentTarget) }); }} />
                <span className="st-sn">
                  {renaming === g.subject ? (
                    <input autoFocus value={renameVal} onClick={(e) => e.stopPropagation()} onChange={(e) => setRenameVal(e.target.value)} onBlur={commitRename}
                      onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commitRename(); else if (e.key === 'Escape') setRenaming(null); }} />
                  ) : (
                    <b title={g.subject ? `${g.subject} · double-click to rename` : 'Labels without a subject'}
                      onDoubleClick={(e) => { if (!g.subject) return; e.stopPropagation(); setRenaming(g.subject); setRenameVal(g.subject); }}>{g.subject || 'No subject'}</b>
                  )}
                  <small>{plural(g.labels.length, 'label')}{totText ? ` · ${totText}` : ''}</small>
                </span>
                <span className="st-la">
                  <button title={allHidden ? 'Show all' : 'Hide all'} onClick={(e) => { e.stopPropagation(); p.onSetHidden(ids, !allHidden); }}><Icon name={allHidden ? 'eyeOff' : 'eye'} size={15} /></button>
                  <button title="Add a label to this subject" onClick={(e) => { e.stopPropagation(); setNewSubject(g.subject); setCreating(true); }}><Icon name="plus" size={15} /></button>
                </span>
              </div>
              {open && g.labels.map((c) => {
                const h = hidden.has(c.id); const sel = selected.has(c.id); const col = p.colorOf(c);
                const sq = p.sheetQty.get(c.id);
                return (
                  <div key={c.id} role="treeitem" aria-selected={sel}
                    className={`st-lb${sel ? ' sel' : ''}${c.id === p.activeLabelId ? ' act' : ''}${h ? ' off' : ''}`} draggable
                    onDragStart={(e) => { e.dataTransfer.setData(DND, String(sel ? [...selected].join(',') : c.id)); e.dataTransfer.effectAllowed = 'move'; }}
                    onClick={(e) => { if (e.ctrlKey || e.metaKey || e.shiftKey) { tick(c.id, e); return; } p.onActivate(c.id); }}
                    onDoubleClick={() => setEditing(c.id)}
                    title={`${c.name}\nClick to draw with it · Ctrl+click to tick · double-click for settings`}>
                    <button className={`st-cb${sel ? ' on' : ''}`} title="Tick (Shift for a range)" onClick={(e) => { e.stopPropagation(); tick(c.id, e); }} />
                    <button className="st-kic" style={{ color: col }} title="Colour and style" onClick={(e) => { e.stopPropagation(); setPop({ k: 'style', ids: sel ? [...selected] : [c.id], at: anchorOf(e.currentTarget) }); }}>
                      <KindIcon c={c} color={col} />
                    </button>
                    <span className="st-lt">
                      <b>{c.name}</b>
                      <small>{labelSpec(c, fmt)}</small>
                    </span>
                    {!!c.locked && <span className="st-lock" title="Locked: marks cannot be drawn, moved, reshaped or deleted"><Icon name="lock" size={13} /></span>}
                    <span className="st-lq num">
                      {qtyText(c)}
                      <small>{plural(p.scope === 'sheet' ? sq?.n ?? 0 : c.measurements, 'mark')}</small>
                    </span>
                    <span className="st-la">
                      <button title={h ? 'Show on the sheet' : 'Hide from the sheet'} onClick={(e) => { e.stopPropagation(); p.onSetHidden([c.id], !h); }}><Icon name={h ? 'eyeOff' : 'eye'} size={15} /></button>
                      <button title="Solo: hide every other label (again to show all)" onClick={(e) => { e.stopPropagation(); solo(c.id); }}><Icon name="solo" size={15} /></button>
                      <button title="Label settings" onClick={(e) => { e.stopPropagation(); setEditing(c.id); }}><Icon name="gear" size={15} /></button>
                      <button title="More" onClick={(e) => { e.stopPropagation(); setPop({ k: 'more', id: c.id, at: anchorOf(e.currentTarget) }); }}><Icon name="more" size={15} /></button>
                    </span>
                  </div>
                );
              })}
            </div>
          );
        })}
      </div>

      {pop?.k === 'style' && (
        <Popover at={pop.at} onClose={() => setPop(null)} wide>
          <StylePicker labels={pop.ids.map((id) => byId.get(id)).filter((c): c is Condition => !!c)} colorOf={(c) => c.color} note={schemeNote}
            onApply={(s) => void p.onPatch(pop.ids, s)} />
        </Popover>
      )}
      {pop?.k === 'fam' && (
        <Popover at={pop.at} onClose={() => setPop(null)} wide>
          <StylePicker labels={conditions.filter((c) => (c.subject || NONE) === pop.subject)} colorOf={(c) => c.color} note={schemeNote}
            family={famOf(pop.subject, subjects, p.subjFam)}
            onFamily={(f) => { applyFamily(pop.subject, f); setPop(null); }}
            onApply={(s) => void p.onPatch(conditions.filter((c) => (c.subject || NONE) === pop.subject).map((c) => c.id), s)} />
          <div className="st-hint2" style={{ padding: '0 8px 4px' }}>Picking a family recolours every label in the subject with its shades. Ctrl+Z undoes it.</div>
        </Popover>
      )}
      {pop?.k === 'more' && (() => {
        const c = byId.get(pop.id); if (!c) return null;
        return (
          <Popover at={pop.at} onClose={() => setPop(null)}>
            <MenuItem icon="pencil" onClick={() => { p.onActivate(c.id); setPop(null); }}>Draw with this label</MenuItem>
            <MenuItem icon="select" onClick={() => { p.onSelectMarks([c.id]); setPop(null); }}>Select its marks on this sheet</MenuItem>
            <MenuItem icon="copy" onClick={() => { void duplicate(c); setPop(null); }}>Duplicate</MenuItem>
            <MenuItem icon="labels" onClick={(): void => setPop({ k: 'move', ids: [c.id], at: pop.at })}>Move to subject…</MenuItem>
            <MenuItem icon={c.locked ? 'unlock' : 'lock'} onClick={() => { void p.onPatch([c.id], { locked: c.locked ? 0 : 1 }); setPop(null); }}>{c.locked ? 'Unlock' : 'Lock'}</MenuItem>
            <MenuItem icon="gear" onClick={() => { setEditing(c.id); setPop(null); }}>Settings…</MenuItem>
            <div className="st-hr" />
            <MenuItem icon="trash" danger onClick={() => { setPop(null); remove([c.id]); }}>Delete</MenuItem>
          </Popover>
        );
      })()}
      {pop?.k === 'move' && (
        <Popover at={pop.at} onClose={() => setPop(null)}>
          <div className="st-ph2">Move to subject</div>
          {(subjects.includes('') ? subjects : [...subjects, '']).map((s) => <MenuItem key={s || '__none'} icon="labels" onClick={() => { moveTo(pop.ids, s); setPop(null); }}>{s || 'No subject'}</MenuItem>)}
          <div className="st-hr" />
          <div className="st-prow">
            <input placeholder="New subject…" style={{ flex: 1 }} onKeyDown={(e) => {
              e.stopPropagation();
              const v = (e.target as HTMLInputElement).value.trim();
              if (e.key === 'Enter' && v) { moveTo(pop.ids, v); setPop(null); }
            }} />
          </div>
        </Popover>
      )}
      {pop?.k === 'view' && (
        <Popover at={pop.at} onClose={() => setPop(null)}>
          <div className="st-ph2">Sort labels</div>
          <MenuItem check={p.sort === 'order'} onClick={() => p.onSort('order')}>Project order</MenuItem>
          <MenuItem check={p.sort === 'name'} onClick={() => p.onSort('name')}>Name</MenuItem>
          <MenuItem check={p.sort === 'qty'} onClick={() => p.onSort('qty')}>Quantity, largest first</MenuItem>
          <div className="st-hr" />
          <div className="st-ph2">Show</div>
          <MenuItem check={p.scope === 'all'} onClick={() => p.onScope('all')}>All labels · project totals</MenuItem>
          <MenuItem check={p.scope === 'sheet'} onClick={() => p.onScope('sheet')}>Labels on this sheet · sheet totals</MenuItem>
          <div className="st-hr" />
          <MenuItem icon="eye" onClick={() => { p.onSetHidden(conditions.map((c) => c.id), false); setPop(null); }}>Show every label</MenuItem>
        </Popover>
      )}
      {library && <LibraryDialog pid={p.pid} conditions={conditions} onClose={() => setLibrary(false)} onChanged={p.onChanged} />}
      <LabelSettings open={editing != null} condition={editing != null ? byId.get(editing) ?? null : null} pid={p.pid}
        onClose={() => setEditing(null)} onSaved={(aid) => { if (aid) p.onLogged(aid); void p.onChanged(); }} />
    </div>
  );
}
