/** Studio workspace chrome: the sheet legend, the filter popover and the Customise slide-over. */
import { useState } from 'react';
import type { Condition, Tag } from '../api';
import { Icon } from './icons';
import { Seg, Swatch, Toggle } from './StudioUI';
import {
  COLOR_BY, DOCK_TOOLS, SCHEMES, filterCount, makeFormat, precText,
  type ColorBy, type Filters, type Fmt, type Prefs, type ReviewKey, type Scheme,
} from './studio';
import { REVIEW_COLOR } from './studio';

// ---------- legend ----------
export interface LegendRow { key: string; name: string; color: string; swatch: Condition['kind'] | 'space' | 'dot'; deduct?: boolean; marker?: Condition['marker']; qty: string; off?: boolean; onClick?(): void; title?: string }
export function Legend({ title, rows, total, corner, min, onMin, onCorner, onClose }: {
  title: string; rows: LegendRow[]; total: string; corner: Prefs['legendCorner']; min: boolean; onMin(): void; onCorner(): void; onClose(): void;
}) {
  if (!rows.length) return null;
  return (
    <div className={`st-legend ${corner}${min ? ' min' : ''}`} onPointerDown={(e) => e.stopPropagation()} onWheel={(e) => e.stopPropagation()}>
      <div className="st-lh">
        <b>{title}</b>
        <button className="st-ib" title="Move to the next corner" onClick={onCorner}><Icon name="fit" size={13} /></button>
        <button className="st-ib" title={min ? 'Expand' : 'Collapse'} onClick={onMin}><Icon name={min ? 'chevD' : 'chevU'} size={13} /></button>
        <button className="st-ib" title="Hide the legend (G)" onClick={onClose}><Icon name="x" size={13} /></button>
      </div>
      <div className="st-lbody">
        {rows.map((r) => (
          <div key={r.key} className={`st-lr${r.off ? ' off' : ''}`} onClick={r.onClick} title={r.title ?? r.name}>
            <Swatch kind={r.swatch} color={r.color} deduct={r.deduct} marker={r.marker} />
            <span className="st-nm">{r.name}</span>
            <span className="num">{r.qty}</span>
          </div>
        ))}
      </div>
      <div className="st-ltot"><span>Sheet total</span><span className="num" style={{ textAlign: 'right' }}>{total}</span></div>
    </div>
  );
}

// ---------- filters ----------
export function FilterBody({ f, onChange, mode, onMode, subjects, tags, spaces }: {
  f: Filters; onChange(f: Filters): void; mode: Prefs['filterMode']; onMode(m: Prefs['filterMode']): void;
  subjects: string[]; tags: Tag[]; spaces: string[];
}) {
  // Values still ticked but not on this sheet (another sheet's space, a renamed subject) stay listed so they can be unticked.
  const spaceList = [...spaces, ...f.space.filter((s) => s && !spaces.includes(s))];
  const subjectList = [...subjects, ...f.subject.filter((s) => !subjects.includes(s))];
  const tog = <K extends 'kind' | 'review' | 'tag' | 'space' | 'subject'>(k: K, v: Filters[K][number]) => {
    const list = f[k] as unknown[];
    onChange({ ...f, [k]: list.includes(v) ? list.filter((x) => x !== v) : [...list, v] });
  };
  const opt = (on: boolean, label: React.ReactNode, click: () => void, key: string) => (
    <button key={key} className={`st-fopt${on ? ' on' : ''}`} onClick={click}>{label}</button>
  );
  const REV: { id: ReviewKey; name: string }[] = [{ id: 'none', name: 'Not reviewed' }, { id: 'checked', name: 'Checked' }, { id: 'question', name: 'Question' }, { id: 'fix', name: 'Needs fix' }];
  return (
    <>
      <div className="st-ph2">Filter marks
        <button onClick={() => onChange({ kind: [], review: [], tag: [], space: [], subject: [], side: 'all' })} disabled={!filterCount(f)}>Clear all</button>
      </div>
      <div className="st-fgrp"><h5>Type</h5><div className="st-opts">
        {(['linear', 'area', 'count'] as const).map((k) => opt(f.kind.includes(k), <><Swatch kind={k} color="currentColor" /><span>{k === 'linear' ? 'Linear' : k === 'area' ? 'Area' : 'Count'}</span></>, () => tog('kind', k), k))}
      </div></div>
      <div className="st-fgrp"><h5>Adds / deducts</h5><div className="st-opts">
        {opt(f.side === 'all', 'Both', () => onChange({ ...f, side: 'all' }), 'all')}
        {opt(f.side === 'add', 'Adds only', () => onChange({ ...f, side: 'add' }), 'add')}
        {opt(f.side === 'ded', 'Deducts only', () => onChange({ ...f, side: 'ded' }), 'ded')}
      </div></div>
      <div className="st-fgrp"><h5>Review</h5><div className="st-opts">
        {REV.map((r) => opt(f.review.includes(r.id), <><Swatch kind="dot" color={REVIEW_COLOR[r.id]} /><span>{r.name}</span></>, () => tog('review', r.id), r.id))}
      </div></div>
      {tags.length > 0 && (
        <div className="st-fgrp"><h5>Tag</h5><div className="st-opts">
          {opt(f.tag.includes('none'), 'No tag', () => tog('tag', 'none'), 'none')}
          {tags.map((t) => opt(f.tag.includes(t.id), <><Swatch kind="dot" color={t.color} /><span>{t.name}</span></>, () => tog('tag', t.id), String(t.id)))}
        </div></div>
      )}
      {spaceList.length > 0 && (
        <div className="st-fgrp"><h5>Space (this sheet)</h5><div className="st-opts">
          {opt(f.space.includes(''), 'Not in a space', () => tog('space', ''), '__none')}
          {spaceList.map((s) => opt(f.space.includes(s), <span>{s}{!spaces.includes(s) && <small style={{ opacity: 0.65 }}> · not here</small>}</span>, () => tog('space', s), s))}
        </div></div>
      )}
      {(subjectList.length > 1 || f.subject.length > 0) && (
        <div className="st-fgrp"><h5>Subject</h5><div className="st-opts">
          {subjectList.map((s) => opt(f.subject.includes(s), <span>{s || 'No subject'}</span>, () => tog('subject', s), s || '__none'))}
        </div></div>
      )}
      <div className="st-hr" />
      <div className="st-prow"><span>Others</span>
        <Seg value={mode} onChange={onMode} options={[{ id: 'dim', name: 'Dim', title: 'Marks outside the filter stay faded on the sheet' }, { id: 'hide', name: 'Hide', title: 'Marks outside the filter are hidden' }]} />
      </div>
    </>
  );
}

// ---------- customise ----------
export type CustTab = 'layout' | 'toolbar' | 'format' | 'marks';
export interface CustomiseProps {
  prefs: Prefs; set<K extends keyof Prefs>(k: K, v: Prefs[K] | ((old: Prefs[K]) => Prefs[K])): void; reset(): void;
  dark: boolean; onDark(v: boolean): void;
  toggles: { snap: boolean; ortho: boolean; labels: boolean; legend: boolean; spaces: boolean };
  onToggle(k: 'snap' | 'ortho' | 'labels' | 'legend' | 'spaces', v: boolean): void;
  drawer: boolean; onDrawer(v: boolean): void;
  keyLabel(a: string): string;
  onShortcuts(): void;
  onClose(): void;
}

function Opt({ title, hint, children }: { title: string; hint?: string; children: React.ReactNode }) {
  return <div className="st-opt"><div className="st-ol"><b>{title}</b>{hint && <small>{hint}</small>}</div>{children}</div>;
}

export function Customise(p: CustomiseProps) {
  const [tab, setTab] = useState<CustTab>('layout');
  const { prefs, set } = p;
  const fmtSet = (patch: Partial<Fmt>) => set('fmt', (f) => ({ ...f, ...patch }));
  const sample = makeFormat(prefs.fmt);
  const tools = prefs.tools.map((t) => ({ ...t, info: DOCK_TOOLS.find((d) => d.id === t.id)! })).filter((t) => t.info);
  const move = (i: number, d: number) => set('tools', (list) => {
    const n = [...list]; const j = i + d; if (j < 0 || j >= n.length) return list; [n[i], n[j]] = [n[j], n[i]]; return n;
  });
  return (
    <>
      <div className="st-scrim" onPointerDown={p.onClose} />
      <aside ref={(el) => { if (el && !el.contains(document.activeElement)) el.focus(); }} tabIndex={-1} style={{ outline: 'none' }} className="st-cust" role="dialog" aria-label="Customise the workspace" onKeyDown={(e) => { if (e.key === 'Escape') p.onClose(); e.stopPropagation(); }}>
        <div className="st-ch"><Icon name="sliders" size={18} /><h2>Customise</h2><button className="st-ib" onClick={p.onClose} title="Close"><Icon name="x" size={16} /></button></div>
        <div className="st-ctabs">
          {([['layout', 'Layout', 'layout'], ['toolbar', 'Toolbar', 'dots6'], ['format', 'Format', 'hash'], ['marks', 'Marks & colour', 'palette']] as const).map(([id, name, icon]) => (
            <button key={id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}><Icon name={icon} size={14} />{name}</button>
          ))}
        </div>
        <div className="st-cb2">
          {tab === 'layout' && (
            <>
              <Opt title="Theme"><Seg value={p.dark ? 'dark' : 'light'} onChange={(v) => p.onDark(v === 'dark')} options={[{ id: 'light', name: <><Icon name="sun" size={14} />Light</> }, { id: 'dark', name: <><Icon name="moon" size={14} />Dark</> }]} /></Opt>
              <Opt title="Density" hint="Compact fits more labels and table rows on screen."><Seg value={prefs.density} onChange={(v) => set('density', v)} options={[{ id: 'comfortable', name: 'Comfortable' }, { id: 'compact', name: 'Compact' }]} /></Opt>
              <Opt title="Pages & labels panel" hint="The properties panel takes the other side."><Seg value={prefs.panelSide} onChange={(v) => set('panelSide', v)} options={[{ id: 'left', name: 'Left' }, { id: 'right', name: 'Right' }]} /></Opt>
              <Opt title="Properties panel"><Toggle on={prefs.showProps} onChange={(v) => set('showProps', v)} /></Opt>
              <Opt title="Quantities table" hint="The drawer under the sheet with marks, totals, activity and trash."><Toggle on={p.drawer} onChange={p.onDrawer} /></Opt>
              <div className="st-ctitle">Tool dock</div>
              <Opt title="Position"><Seg value={prefs.dockPos} onChange={(v) => set('dockPos', v)} options={[{ id: 'bottom', name: 'Bottom' }, { id: 'left', name: 'Left side' }]} /></Opt>
              <Opt title="Tool names under icons"><Toggle on={prefs.dockNames} onChange={(v) => set('dockNames', v)} /></Opt>
              <div className="st-ctitle">Legend</div>
              <Opt title="Show legend" hint={`Shortcut ${p.keyLabel('legend')}`}><Toggle on={p.toggles.legend} onChange={(v) => p.onToggle('legend', v)} /></Opt>
              <Opt title="Corner">
                <select value={prefs.legendCorner} onChange={(e) => set('legendCorner', e.target.value as Prefs['legendCorner'])}>
                  <option value="tr">Top right</option><option value="tl">Top left</option><option value="br">Bottom right</option><option value="bl">Bottom left</option>
                </select>
              </Opt>
            </>
          )}
          {tab === 'toolbar' && (
            <>
              <div className="st-hint2" style={{ margin: '8px 0' }}>Pick which tools sit in the dock and their order. Hidden tools still work from their keyboard key.</div>
              {tools.map((t, i) => (
                <div key={t.id} className={`st-trow${t.on ? '' : ' off'}`}>
                  <span className="st-ti"><Icon name={t.info.icon} size={17} /></span>
                  <span className="st-tn">{t.info.name}<small>{t.info.group}</small></span>
                  <span className="st-kbd">{p.keyLabel(t.id)}</span>
                  <button className="st-ib sm" disabled={i === 0} onClick={() => move(i, -1)} title="Move up"><Icon name="chevU" size={14} /></button>
                  <button className="st-ib sm" disabled={i === tools.length - 1} onClick={() => move(i, 1)} title="Move down"><Icon name="chevD" size={14} /></button>
                  <Toggle on={t.on} onChange={(v) => set('tools', (list) => list.map((x) => (x.id === t.id ? { ...x, on: v } : x)))} />
                </div>
              ))}
              <div className="st-acts2" style={{ marginTop: 12 }}>
                <button className="st-btn" onClick={p.onShortcuts}><Icon name="keyboard" size={15} />Edit keyboard keys…</button>
                <button className="st-btn" onClick={() => set('tools', DOCK_TOOLS.map((t) => ({ id: t.id, on: t.id !== 'viewport' })))}><Icon name="restore" size={15} />Default tools</button>
              </div>
            </>
          )}
          {tab === 'format' && (
            <>
              <Opt title="Lengths">
                <select value={prefs.fmt.len} onChange={(e) => fmtSet({ len: e.target.value as Fmt['len'] })}>
                  <option value="ftin">Feet-inches (12&apos;-6 1/2&quot;)</option><option value="ft">Decimal feet (12.54&apos;)</option><option value="m">Metres (3.82 m)</option>
                </select>
              </Opt>
              {prefs.fmt.len === 'ftin' ? (
                <Opt title="Round to">
                  <select value={prefs.fmt.prec} onChange={(e) => fmtSet({ prec: Number(e.target.value) as Fmt['prec'] })}>
                    <option value={1}>1&quot;</option><option value={2}>1/2&quot;</option><option value={4}>1/4&quot;</option><option value={8}>1/8&quot;</option><option value={16}>1/16&quot;</option>
                  </select>
                </Opt>
              ) : (
                <Opt title="Decimals">
                  <select value={prefs.fmt.dec} onChange={(e) => fmtSet({ dec: Number(e.target.value) as Fmt['dec'] })}>
                    {[0, 1, 2, 3].map((d) => <option key={d} value={d}>{d}</option>)}
                  </select>
                </Opt>
              )}
              <Opt title="Areas">
                <select value={prefs.fmt.area} onChange={(e) => fmtSet({ area: e.target.value as Fmt['area'] })}>
                  <option value="SF">Square feet (SF)</option><option value="SY">Square yards (SY)</option><option value="m2">Square metres (m²)</option>
                </select>
              </Opt>
              <Opt title="Thousands separator"><Toggle on={prefs.fmt.sep} onChange={(v) => fmtSet({ sep: v })} /></Opt>
              <Opt title="Label name under quantity pills" hint="Shown on the sheet when there is room."><Toggle on={prefs.fmt.pillName} onChange={(v) => fmtSet({ pillName: v })} /></Opt>
              <Opt title="Quantity pills on marks" hint={`Shortcut ${p.keyLabel('labels')}`}><Toggle on={p.toggles.labels} onChange={(v) => p.onToggle('labels', v)} /></Opt>
              <div className="st-preview">
                <span>Wall run</span><b>{sample.len(124.5417)}</b>
                <span>Short run</span><b>{sample.len(3.2604)}</b>
                <span>Area</span><b>{sample.area(12840.6)}</b>
                <span>Linear total</span><b>{sample.lf(1834.25)}</b>
                <span>Count</span><b>{sample.count(48)}</b>
                <span>Precision</span><b>{precText(prefs.fmt)}</b>
              </div>
              <div className="st-hint2">Formats change what you see in this workspace. Saved quantities, the estimate and Excel exports are not rounded by them.</div>
            </>
          )}
          {tab === 'marks' && (
            <>
              <Opt title="Colour marks by">
                <select value={prefs.colorBy} onChange={(e) => set('colorBy', e.target.value as ColorBy)}>{COLOR_BY.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
              </Opt>
              <Opt title="Label colours" hint={SCHEMES.find((s) => s.id === prefs.scheme)?.hint}>
                <select value={prefs.scheme} onChange={(e) => set('scheme', e.target.value as Scheme)}>{SCHEMES.map((s) => <option key={s.id} value={s.id}>{s.name}</option>)}</select>
              </Opt>
              <Opt title="Focus ticked labels" hint="While labels are ticked in the Labels panel, other marks fade."><Toggle on={prefs.focusSelected} onChange={(v) => set('focusSelected', v)} /></Opt>
              <Opt title="Marks outside a filter"><Seg value={prefs.filterMode} onChange={(v) => set('filterMode', v)} options={[{ id: 'dim', name: 'Dim' }, { id: 'hide', name: 'Hide' }]} /></Opt>
              <div className="st-ctitle">Drawing</div>
              <Opt title="Selection colour"><input type="color" value={prefs.selColor} onChange={(e) => set('selColor', e.target.value)} /></Opt>
              <Opt title="Line weight" hint={`× ${prefs.weight.toFixed(2)} of each label's weight`}><input type="range" min={0.5} max={2.5} step={0.25} value={prefs.weight} onChange={(e) => set('weight', Number(e.target.value))} /></Opt>
              <Opt title="Marker size" hint={`× ${prefs.markerSize.toFixed(2)}`}><input type="range" min={0.5} max={2.5} step={0.25} value={prefs.markerSize} onChange={(e) => set('markerSize', Number(e.target.value))} /></Opt>
              <Opt title="Area fill" hint={prefs.fillOp == null ? "Each label's own fill" : `${Math.round(prefs.fillOp * 100)}% for every area`}>
                <Toggle on={prefs.fillOp != null} onChange={(v) => set('fillOp', v ? 0.25 : null)} />
              </Opt>
              {prefs.fillOp != null && <Opt title="Fill strength"><input type="range" min={0} max={0.8} step={0.05} value={prefs.fillOp} onChange={(e) => set('fillOp', Number(e.target.value))} /></Opt>}
              <div className="st-ctitle">Drawing aids</div>
              <Opt title="Snap to corners and edges" hint={`Shortcut ${p.keyLabel('snap')} · hold Alt to suspend`}><Toggle on={p.toggles.snap} onChange={(v) => p.onToggle('snap', v)} /></Opt>
              <Opt title="Angle lock 0° / 45° / 90°" hint={`Shortcut ${p.keyLabel('ortho')} · or hold Shift`}><Toggle on={p.toggles.ortho} onChange={(v) => p.onToggle('ortho', v)} /></Opt>
              <Opt title="Show spaces" hint={`Shortcut ${p.keyLabel('spaces')}`}><Toggle on={p.toggles.spaces} onChange={(v) => p.onToggle('spaces', v)} /></Opt>
            </>
          )}
        </div>
        <div className="st-cf">
          <button className="st-btn" onClick={() => { if (window.confirm('Put every workspace setting back to its default? Saved views and subject colours are kept.')) p.reset(); }}><Icon name="restore" size={15} />Reset all</button>
          <span className="st-grow" />
          <button className="st-btn pri" onClick={p.onClose}>Done</button>
        </div>
      </aside>
    </>
  );
}
