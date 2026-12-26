/** Spaces, Tags and Views panels of the Studio workspace (left rail). */
import { useState } from 'react';
import type { Space, Tag } from '../api';
import { Icon } from './icons';
import { MenuItem, Popover, Swatch, anchorOf, type PopAnchor } from './StudioUI';
import { SPACE_COLORS, TAG_COLORS, emptyFilters, plural, type ColorBy, type Filters, type SavedView } from './studio';

// ---------- spaces ----------
export interface SpacesPanelProps {
  spaces: Space[];
  /** Full path ("Level 1 › Office") of each space on the open sheet. */
  pathOf: Map<number, string>;
  counts: Map<string, number>;
  unassigned: number;
  areaText: Map<number, string>;
  filter: string[];
  onFilter(name: string): void;
  showSpaces: boolean; onShowSpaces(v: boolean): void;
  onDraw(): void;
  onRename(s: Space, name: string): void;
  onColor(s: Space, color: string): void;
  onDelete(s: Space): void;
}
export function SpacesPanel(p: SpacesPanelProps) {
  const [editing, setEditing] = useState<number | null>(null);
  const [val, setVal] = useState('');
  const [pop, setPop] = useState<{ s: Space; at: PopAnchor } | null>(null);
  const sorted = [...p.spaces].sort((a, b) => (p.pathOf.get(a.id) ?? '').localeCompare(p.pathOf.get(b.id) ?? '', undefined, { numeric: true }));
  const commit = (s: Space) => { const v = val.trim(); setEditing(null); if (v && v !== s.name) p.onRename(s, v); };
  return (
    <>
      <div className="st-ph">
        <h3>Spaces</h3><span className="st-c">{p.spaces.length} on this sheet</span>
        <span className="st-acts">
          <button className={`st-ib${p.showSpaces ? ' on' : ''}`} title="Show spaces on the sheet" onClick={() => p.onShowSpaces(!p.showSpaces)}><Icon name={p.showSpaces ? 'eye' : 'eyeOff'} size={16} /></button>
          <button className="st-ib" title="Draw a space (E)" onClick={p.onDraw}><Icon name="plus" size={16} /></button>
        </span>
      </div>
      <div className="st-pscroll">
        {!p.spaces.length && <div className="st-empty">No spaces on this sheet. Draw one around a level, unit or room with the Space tool; marks inside it are assigned to it and can be filtered and totalled by it.</div>}
        {sorted.map((s) => {
          const path = p.pathOf.get(s.id) || s.name || 'Unnamed space';
          const depth = path.split(' › ').length - 1;
          // Same key the filters and space paths use, so an unnamed space is never mixed up with "Not in a space".
          const key = s.name || 'Unnamed space';
          const on = p.filter.includes(key);
          return (
            <div key={s.id} className={`st-row${on ? ' on' : ''}`} style={{ paddingLeft: 10 + depth * 16 }} onClick={() => p.onFilter(key)}
              title="Click to show only marks in this space (again to clear)">
              <span className="st-spsw" style={{ borderColor: s.color, background: `${s.color}1a` }} />
              {editing === s.id ? (
                <input autoFocus value={val} onClick={(e) => e.stopPropagation()} onChange={(e) => setVal(e.target.value)} onBlur={() => commit(s)}
                  onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') commit(s); if (e.key === 'Escape') setEditing(null); }} />
              ) : (
                <span className="st-rn">{s.name || 'Unnamed space'}<small>{plural(p.counts.get(key) ?? 0, 'mark')}{p.areaText.get(s.id) ? ` · ${p.areaText.get(s.id)}` : ''}</small></span>
              )}
              <span className="st-q">{p.counts.get(key) ?? 0}</span>
              <span className="st-la">
                <button title={on ? 'Clear the filter' : 'Only marks in this space'} className={on ? 'on' : ''} onClick={(e) => { e.stopPropagation(); p.onFilter(key); }}><Icon name="filter" size={14} /></button>
                <button title="Rename" onClick={(e) => { e.stopPropagation(); setEditing(s.id); setVal(s.name); }}><Icon name="pencil" size={14} /></button>
                <button title="Colour" onClick={(e) => { e.stopPropagation(); setPop({ s, at: anchorOf(e.currentTarget) }); }}><Icon name="palette" size={14} /></button>
                <button className="danger" title="Delete the space (marks stay)" onClick={(e) => { e.stopPropagation(); p.onDelete(s); }}><Icon name="trash" size={14} /></button>
              </span>
            </div>
          );
        })}
        {p.spaces.length > 0 && (
          <div className={`st-row${p.filter.includes('') ? ' on' : ''}`} onClick={() => p.onFilter('')} title="Marks drawn outside every space">
            <span className="st-spsw" style={{ borderColor: '#94a3b8' }} />
            <span className="st-rn" style={{ color: 'var(--ink-3)' }}>Not in a space</span>
            <span className="st-q">{p.unassigned}</span>
          </div>
        )}
      </div>
      {pop && (
        <Popover at={pop.at} onClose={() => setPop(null)}>
          <div className="st-ph2">Space colour</div>
          <div className="st-ramp">{SPACE_COLORS.map((c) => <button key={c} style={{ background: c }} className={pop.s.color === c ? 'on' : ''} onClick={() => { p.onColor(pop.s, c); setPop(null); }} />)}</div>
        </Popover>
      )}
    </>
  );
}

// ---------- tags ----------
export interface TagsPanelProps {
  tags: Tag[];
  counts: Map<number | 'none', number>;
  activeTagId: number | null; onActive(id: number | null): void;
  hidden: Set<number | 'none'>; onToggleHidden(id: number | 'none'): void;
  filter: (number | 'none')[]; onFilter(id: number | 'none'): void;
  /** Resolves false when the tag could not be added (the input then stays open with the name). */
  onAdd(name: string): Promise<boolean | void>;
  onRename(t: Tag, name: string): Promise<void>;
  onColor(t: Tag, color: string): Promise<void>;
  onDelete(t: Tag): Promise<void>;
}
export function TagsPanel(p: TagsPanelProps) {
  const [adding, setAdding] = useState<string | null>(null);
  const [editing, setEditing] = useState<number | null>(null);
  const [val, setVal] = useState('');
  const [pop, setPop] = useState<{ t: Tag; at: PopAnchor; k: 'color' | 'more' } | null>(null);
  const row = (id: number | 'none', name: string, color: string, t?: Tag) => {
    const active = (id === 'none' ? null : id) === p.activeTagId;
    const h = p.hidden.has(id); const f = p.filter.includes(id);
    return (
      <div key={String(id)} className={`st-row${active ? ' on' : ''}${h ? ' off' : ''}`} onClick={() => p.onActive(id === 'none' ? null : id)}
        title="Click: new marks get this tag">
        <button className="st-tagsw" style={{ background: color, cursor: t ? 'pointer' : 'default' }} title={t ? 'Colour' : undefined}
          onClick={(e) => { if (!t) return; e.stopPropagation(); setPop({ t, at: anchorOf(e.currentTarget), k: 'color' }); }} />
        {t && editing === t.id ? (
          <input autoFocus value={val} onClick={(e) => e.stopPropagation()} onChange={(e) => setVal(e.target.value)}
            onBlur={() => { setEditing(null); if (val.trim() && val.trim() !== t.name) void p.onRename(t, val.trim()); }}
            onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }} />
        ) : (
          <span className="st-rn">{name}{active && <small>New marks get this tag</small>}</span>
        )}
        <span className="st-q">{p.counts.get(id) ?? 0}</span>
        <span className="st-la">
          <button className={f ? 'on' : ''} title={f ? 'Clear the filter' : 'Only marks with this tag'} onClick={(e) => { e.stopPropagation(); p.onFilter(id); }}><Icon name="filter" size={14} /></button>
          <button title={h ? 'Show' : 'Hide'} onClick={(e) => { e.stopPropagation(); p.onToggleHidden(id); }}><Icon name={h ? 'eyeOff' : 'eye'} size={14} /></button>
          {t && <button title="More" onClick={(e) => { e.stopPropagation(); setPop({ t, at: anchorOf(e.currentTarget), k: 'more' }); }}><Icon name="more" size={14} /></button>}
        </span>
      </div>
    );
  };
  return (
    <>
      <div className="st-ph">
        <h3>Tags</h3><span className="st-c">{p.tags.length}</span>
        <span className="st-acts"><button className="st-ib" title="New tag" onClick={() => setAdding('')}><Icon name="plus" size={16} /></button></span>
      </div>
      <div className="st-pscroll">
        <div className="st-empty" style={{ paddingTop: 0 }}>Tags group marks across labels (a floor, a phase, an alternate). Click one so new marks get it; counts are for the open sheet.</div>
        {row('none', 'No tag', '#cbd5e1')}
        {p.tags.map((t) => row(t.id, t.name, t.color, t))}
        {adding !== null && (
          <div className="st-row on">
            <span className="st-tagsw" style={{ background: TAG_COLORS[p.tags.length % TAG_COLORS.length] }} />
            <input autoFocus placeholder="e.g. 2ND FLOOR" value={adding} onChange={(e) => setAdding(e.target.value)}
              onBlur={() => { if (!adding.trim()) setAdding(null); }}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && adding.trim()) void p.onAdd(adding.trim()).then((ok) => { if (ok !== false) setAdding(null); }); if (e.key === 'Escape') setAdding(null); }} />
          </div>
        )}
      </div>
      {pop?.k === 'color' && (
        <Popover at={pop.at} onClose={() => setPop(null)}>
          <div className="st-ph2">Tag colour</div>
          <div className="st-ramp">{TAG_COLORS.map((c) => <button key={c} style={{ background: c }} className={pop.t.color === c ? 'on' : ''} onClick={() => { void p.onColor(pop.t, c); setPop(null); }} />)}</div>
        </Popover>
      )}
      {pop?.k === 'more' && (
        <Popover at={pop.at} onClose={() => setPop(null)}>
          <MenuItem icon="pencil" onClick={() => { setEditing(pop.t.id); setVal(pop.t.name); setPop(null); }}>Rename</MenuItem>
          <MenuItem icon="palette" onClick={() => setPop({ ...pop, k: 'color' })}>Colour…</MenuItem>
          <div className="st-hr" />
          <MenuItem icon="trash" danger onClick={() => { const t = pop.t; setPop(null); if (window.confirm(`Delete tag "${t.name}"? Its marks become untagged.`)) void p.onDelete(t); }}>Delete</MenuItem>
        </Popover>
      )}
    </>
  );
}

// ---------- views ----------
export const PRESET_VIEWS: (Omit<SavedView, 'hiddenLabels' | 'hiddenTags'> & { hint: string })[] = [
  { id: 'p-all', name: 'All marks', hint: 'Everything, coloured by label', colorBy: 'label', filters: emptyFilters() },
  { id: 'p-review', name: 'Review pass', hint: 'Colour by review state', colorBy: 'review', filters: emptyFilters() },
  { id: 'p-unrev', name: 'Not reviewed yet', hint: 'Only marks nobody has checked', colorBy: 'review', filters: { ...emptyFilters(), review: ['none'] } },
  { id: 'p-open', name: 'Questions & fixes', hint: 'Open items before the bid goes out', colorBy: 'review', filters: { ...emptyFilters(), review: ['question', 'fix'] } },
  { id: 'p-ded', name: 'Deducts only', hint: 'Openings and cut-outs', colorBy: 'label', filters: { ...emptyFilters(), side: 'ded' } },
  { id: 'p-lin', name: 'Walls & lines', hint: 'Linear marks only', colorBy: 'label', filters: { ...emptyFilters(), kind: ['linear'] } },
  { id: 'p-area', name: 'Areas', hint: 'Area marks only', colorBy: 'label', filters: { ...emptyFilters(), kind: ['area'] } },
  { id: 'p-cnt', name: 'Counts', hint: 'Count marks only', colorBy: 'label', filters: { ...emptyFilters(), kind: ['count'] } },
  { id: 'p-subj', name: 'By subject', hint: 'One colour per subject family', colorBy: 'subject', filters: emptyFilters() },
  { id: 'p-space', name: 'By space', hint: 'Colour by the space each mark is in', colorBy: 'space', filters: emptyFilters() },
  { id: 'p-tag', name: 'By tag', hint: 'Colour by tag', colorBy: 'tag', filters: emptyFilters() },
];
export interface ViewsPanelProps {
  active: string | null;
  saved: SavedView[];
  onApply(v: { id: string; colorBy: ColorBy; filters: Filters; hiddenLabels?: number[]; hiddenTags?: (number | 'none')[] }): void;
  onSave(name: string): void;
  onUpdate(id: string): void;
  onRename(id: string, name: string): void;
  onDelete(id: string): void;
}
export function ViewsPanel(p: ViewsPanelProps) {
  const [naming, setNaming] = useState<string | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [val, setVal] = useState('');
  return (
    <>
      <div className="st-ph">
        <h3>Views</h3>
        <span className="st-acts"><button className="st-ib" title="Save the current view" onClick={() => setNaming('')}><Icon name="save" size={16} /></button></span>
      </div>
      <div className="st-pscroll">
        <div className="st-sub">Saved views</div>
        {naming !== null && (
          <div className="st-row on">
            <Icon name="views" size={15} />
            <input autoFocus placeholder="Name this view" value={naming} onChange={(e) => setNaming(e.target.value)}
              onBlur={() => { if (!naming.trim()) setNaming(null); }}
              onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter' && naming.trim()) { p.onSave(naming.trim()); setNaming(null); } if (e.key === 'Escape') setNaming(null); }} />
          </div>
        )}
        {!p.saved.length && naming === null && <div className="st-empty" style={{ paddingTop: 2 }}>Set filters, colour-by and hidden labels, then save them here to come back in one click.</div>}
        {p.saved.map((v) => (
          <div key={v.id} className={`st-row${p.active === v.id ? ' on' : ''}`} onClick={() => p.onApply(v)}>
            <Icon name="views" size={15} />
            {editing === v.id ? (
              <input autoFocus value={val} onClick={(e) => e.stopPropagation()} onChange={(e) => setVal(e.target.value)}
                onBlur={() => { setEditing(null); if (val.trim()) p.onRename(v.id, val.trim()); }}
                onKeyDown={(e) => { e.stopPropagation(); if (e.key === 'Enter') (e.target as HTMLInputElement).blur(); if (e.key === 'Escape') setEditing(null); }} />
            ) : <span className="st-rn">{v.name}<small>Colour by {v.colorBy}{v.hiddenLabels.length ? ` · ${plural(v.hiddenLabels.length, 'hidden label')}` : ''}</small></span>}
            <span className="st-la">
              <button title="Update with the current view" onClick={(e) => { e.stopPropagation(); p.onUpdate(v.id); }}><Icon name="save" size={14} /></button>
              <button title="Rename" onClick={(e) => { e.stopPropagation(); setEditing(v.id); setVal(v.name); }}><Icon name="pencil" size={14} /></button>
              <button className="danger" title="Delete" onClick={(e) => { e.stopPropagation(); p.onDelete(v.id); }}><Icon name="trash" size={14} /></button>
            </span>
          </div>
        ))}
        <div className="st-sub">Quick views</div>
        {PRESET_VIEWS.map((v) => (
          <div key={v.id} className={`st-row${p.active === v.id ? ' on' : ''}`} onClick={() => p.onApply({ ...v, hiddenLabels: [], hiddenTags: [] })}>
            <Swatch kind="dot" color={v.colorBy === 'review' ? '#b45309' : v.colorBy === 'subject' ? '#6b21a8' : v.colorBy === 'space' ? '#6d28d9' : v.colorBy === 'tag' ? '#0f766e' : '#2563eb'} />
            <span className="st-rn">{v.name}<small>{v.hint}</small></span>
          </div>
        ))}
      </div>
    </>
  );
}
