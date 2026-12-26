/** Electrical library: adds ready-made labels, turns counted labels into assembly lines on the estimate, and keeps the scope checklist. */
import { useEffect, useMemo, useState } from 'react';
import { api, num, type Condition, type Estimate } from '../api';
import { ADVICE, ASSEMBLIES, ITEM_GROUPS, SCOPE, assemblyFor, labelName, partQty, type LibItem } from './electricalLibrary';
import { CONTRAST, plural } from './studio';
import { Icon } from './icons';
import { KindIcon } from './StudioUI';
import './library.css';

type Tab = 'items' | 'assemblies' | 'scope';
interface Props { pid: number; conditions: Condition[]; onClose(): void; onChanged(): Promise<void> | void }

export default function LibraryDialog(p: Props) {
  const [tab, setTab] = useState<Tab>('items');
  const { onClose } = p;
  useEffect(() => {
    const k = (e: KeyboardEvent) => { if (e.key === 'Escape') { e.stopPropagation(); onClose(); } };
    window.addEventListener('keydown', k, true); return () => window.removeEventListener('keydown', k, true);
  }, [onClose]);
  return (
    <div className="ws-modal-bg" onPointerDown={onClose}>
      <div className="ws-modal lib" role="dialog" aria-label="Electrical library" onPointerDown={(e) => e.stopPropagation()}>
        <div className="ws-modal-head"><h3>Electrical library</h3><button className="btn icon sm" aria-label="Close" onClick={onClose}>×</button></div>
        <div className="lib-tabs" role="tablist">
          {([['items', 'Items'], ['assemblies', 'Assemblies'], ['scope', 'Scope checklist']] as const).map(([id, name]) => (
            <button key={id} role="tab" aria-selected={tab === id} className={tab === id ? 'on' : ''} onClick={() => setTab(id)}>{name}</button>
          ))}
        </div>
        {tab === 'items' && <Items {...p} />}
        {tab === 'assemblies' && <Assemblies {...p} />}
        {tab === 'scope' && <Scope pid={p.pid} />}
      </div>
    </div>
  );
}

// ---------- items ----------
const key = (subject: string, name: string) => `${subject}|${name}`.toLowerCase();

function Items({ pid, conditions, onChanged, onClose }: Props) {
  const [group, setGroup] = useState(ITEM_GROUPS[0].subject);
  const [q, setQ] = useState('');
  const [pick, setPick] = useState<Set<string>>(new Set());
  const [state, setState] = useState<{ busy?: boolean; error?: string }>({});
  const have = useMemo(() => new Set(conditions.map((c) => key(c.subject, c.name))), [conditions]);
  const needle = q.trim().toLowerCase();
  const shown = ITEM_GROUPS.filter((g) => (needle ? true : g.subject === group))
    .map((g) => ({ ...g, items: g.items.filter((i) => !needle || `${labelName(i)} ${g.subject}`.toLowerCase().includes(needle)) })).filter((g) => g.items.length);
  const toggle = (keys: string[], on: boolean) => setPick((s) => { const x = new Set(s); for (const k of keys) { if (on) x.add(k); else x.delete(k); } return x; });

  const add = async () => {
    setState({ busy: true });
    let done = 0;
    const todo: [string, string, LibItem][] = ITEM_GROUPS.flatMap((g) => g.items.filter((i) => pick.has(key(g.subject, labelName(i)))).map((i): [string, string, LibItem] => [g.subject, g.source, i]));
    try {
      for (const [subject, source, i] of todo) {
        await api(`/projects/${pid}/conditions`, { method: 'POST', json: {
          name: labelName(i), subject, kind: i.kind, trade: 'Electrical', color: CONTRAST[(conditions.length + done) % CONTRAST.length],
          ...(i.marker ? { marker: i.marker } : {}), ...(i.line ? { line_style: i.line, measure_by: 'length' } : {}), notes: `Where to look: ${source}`,
        } });
        done += 1;
        toggle([key(subject, labelName(i))], false);
      }
      await onChanged();
      onClose();
    } catch (e) { await onChanged(); setState({ error: `${(e as Error).message}. ${done} of ${todo.length} labels were added.` }); }
  };

  return (
    <>
      <div className="lib-search"><Icon name="search" size={14} /><input autoFocus aria-label="Search items" placeholder="Search all items" value={q} onChange={(e) => setQ(e.target.value)} /></div>
      <div className="lib-body">
        <nav className="lib-nav">
          {ITEM_GROUPS.map((g) => {
            const k = g.items.filter((i) => pick.has(key(g.subject, labelName(i)))).length;
            return <button key={g.subject} className={!needle && g.subject === group ? 'on' : ''} onClick={() => { setQ(''); setGroup(g.subject); }}>{g.subject}{k > 0 && <b>{k}</b>}</button>;
          })}
        </nav>
        <div className="lib-list">
          {shown.length === 0 && <p className="muted">No item matches "{q}". Use + in the Labels panel to make your own.</p>}
          {shown.map((g) => {
            const free = g.items.map((i) => key(g.subject, labelName(i))).filter((k) => !have.has(k));
            const all = free.length > 0 && free.every((k) => pick.has(k));
            return (
              <section key={g.subject}>
                <header><b>{g.subject}</b>{free.length > 0 && <button className="lib-link" onClick={() => toggle(free, !all)}>{all ? 'Clear' : 'Select all'}</button>}</header>
                <p className="small muted">{g.source}</p>
                {g.items.map((i) => {
                  const k = key(g.subject, labelName(i)); const old = have.has(k);
                  return (
                    <label key={k} className={`lib-item${old ? ' old' : ''}`}>
                      <input type="checkbox" disabled={old} checked={old || pick.has(k)} onChange={(e) => toggle([k], e.target.checked)} />
                      <KindIcon c={{ kind: i.kind, marker: i.marker ?? 'circle', line_style: i.line ?? 'solid' }} color="var(--ink-2)" size={17} />
                      <b>{i.code}</b><span>{i.desc}</span><small>{old ? 'In project' : i.kind === 'count' ? 'Count' : 'Length'}</small>
                    </label>
                  );
                })}
              </section>
            );
          })}
        </div>
      </div>
      {state.error && <div className="error">{state.error}</div>}
      <footer className="lib-foot">
        <span className="small muted">Rename each code to match the drawing's own legend or schedule.</span><span className="spacer" />
        <button className="btn primary" disabled={!pick.size || state.busy} onClick={() => void add()}>{state.busy ? 'Adding…' : pick.size ? `Add ${plural(pick.size, 'label')}` : 'Select items to add'}</button>
      </footer>
    </>
  );
}

// ---------- assemblies ----------
const TYPE = { material: 'Material', labor: 'Labor', plant: 'Equipment' } as const;

function Assemblies({ pid, conditions }: Props) {
  // Net quantity, without the label's own waste: waste is added once, on the part.
  const labels = conditions.filter((c) => c.kind !== 'area' && c.net_qty > 0);
  const [aid, setAid] = useState(() => labels.map(assemblyFor).find(Boolean)?.id ?? ASSEMBLIES[0].id);
  const a = ASSEMBLIES.find((x) => x.id === aid)!;
  const fits = labels.filter((c) => c.kind === a.kind);
  const suggested = () => new Set(labels.filter((c) => assemblyFor(c)?.id === aid).map((c) => c.id));
  const [pick, setPick] = useState<Set<number>>(suggested);
  const [per, setPer] = useState<string[]>(() => a.parts.map((x) => (x.per === null ? '' : String(x.per))));
  const [state, setState] = useState<{ busy?: boolean; error?: string; done?: string }>({});
  useEffect(() => {
    setPick(suggested()); setPer(a.parts.map((x) => (x.per === null ? '' : String(x.per)))); setState({});
  }, [aid]); // eslint-disable-line react-hooks/exhaustive-deps

  const total = fits.filter((c) => pick.has(c.id)).reduce((t, c) => t + c.net_qty, 0);
  const rows = a.parts.map((x, i) => {
    const v = per[i]?.trim() ? Number(per[i]) : null;
    return { ...x, bad: v !== null && !(v >= 0), value: v, qty: v !== null && v > 0 ? partQty(total, v, x) : 0 };
  });
  const use = rows.filter((r) => r.qty > 0);

  const send = async () => {
    setState({ busy: true });
    try {
      // The same assembly sent again updates its lines, and keeps the rates typed on them.
      const est = await api<Estimate>(`/projects/${pid}/estimate`);
      let added = 0; let updated = 0;
      for (const r of use) {
        const description = `${a.name} assembly: ${r.name}`;
        const old = est.lines.find((x) => x.price_source === 'assembly' && x.description === description && x.unit === r.unit);
        if (old) { await api(`/estimate/lines/${old.id}`, { method: 'PATCH', json: { qty: r.qty } }); updated += 1; } else {
          await api(`/projects/${pid}/estimate/lines`, { method: 'POST', json: { division: '26', description, qty: r.qty, unit: r.unit, price_source: 'assembly' } }); added += 1;
        }
      }
      // A part left out this time must not keep its old quantity.
      const gone = est.lines.filter((x) => x.price_source === 'assembly' && x.description.startsWith(`${a.name} assembly: `) && x.qty > 0 && !use.some((r) => `${a.name} assembly: ${r.name}` === x.description));
      for (const g of gone) await api(`/estimate/lines/${g.id}`, { method: 'PATCH', json: { qty: 0 } });
      setState({ done: `${added} added, ${updated} updated${gone.length ? `, ${gone.length} set to 0` : ''}. Set the rates on the Estimate tab.` });
    } catch (e) { setState({ error: `${(e as Error).message}. Press the button again to finish; lines already sent are updated, not doubled.` }); }
  };

  return (
    <>
      <div className="lib-body">
        <nav className="lib-nav">{ASSEMBLIES.map((x) => <button key={x.id} className={x.id === aid ? 'on' : ''} onClick={() => setAid(x.id)}>{x.name}</button>)}</nav>
        <div className="lib-list">
          <header><b>For these labels</b><span className="small muted">{num(total, a.kind === 'linear' ? 1 : 0)} {a.kind === 'linear' ? 'LF' : 'EA'} in total</span></header>
          {fits.length === 0 ? <p className="muted">{a.kind === 'linear' ? 'Measure a length first.' : 'Count something first.'} Only labels with marks appear here.</p> : (
            <div className="lib-labels">{fits.map((c) => (
              <label key={c.id} className="lib-item" title={c.name}>
                <input type="checkbox" checked={pick.has(c.id)} onChange={() => { setState({}); setPick((s) => { const x = new Set(s); if (!x.delete(c.id)) x.add(c.id); return x; }); }} />
                <span>{c.name}</span><small>{num(c.net_qty, c.kind === 'linear' ? 1 : 0)} {c.unit}</small>
              </label>
            ))}</div>
          )}
          {a.note && <p className="lib-note">{a.note}</p>}
          <table className="tbl lib-parts">
            <thead><tr><th>Part</th><th>Type</th><th className="num">Per {a.kind === 'linear' ? 'LF' : 'item'}</th><th className="num">Quantity</th><th>Where the ratio comes from</th></tr></thead>
            <tbody>{rows.map((r, i) => (
              <tr key={r.name}>
                <td>{r.name}</td><td>{TYPE[r.type]}</td>
                <td className="num"><input inputMode="decimal" aria-label={`${r.name} per unit`} aria-invalid={r.bad} placeholder="enter" value={per[i] ?? ''} onChange={(e) => { setState({}); setPer((x) => x.map((v, j) => (j === i ? e.target.value : v))); }} /></td>
                <td className="num">{r.value === null ? <span className="muted">left out</span> : `${num(r.qty, r.unit === 'HR' || r.unit === 'CY' ? 2 : 0)} ${r.unit}`}</td>
                <td className="small muted">{per[i] === (a.parts[i].per === null ? '' : String(a.parts[i].per)) ? r.basis : 'Your figure'}</td>
              </tr>
            ))}</tbody>
          </table>
          <p className="small muted">These ratios are allowances from one Australian training video, not measurements. Replace them with your own job history where you have it.
            If a label already carries an all-in labor rate, leave the labor rows blank so the hours are not priced twice.</p>
        </div>
      </div>
      {state.error && <div className="error">{state.error}</div>}
      <footer className="lib-foot">
        <span className="small" role="status">{state.done ?? <span className="muted">Lines start at $0. If the count changes, send the assembly again.</span>}</span><span className="spacer" />
        <button className="btn primary" disabled={!use.length || rows.some((r) => r.bad) || state.busy} onClick={() => void send()}>{state.busy ? 'Sending…' : `Send ${plural(use.length, 'line')} to estimate`}</button>
      </footer>
    </>
  );
}

// ---------- scope ----------
type Answer = 'in' | 'out' | 'ask';
interface Entry { a?: Answer; note?: string }

function Scope({ pid }: { pid: number }) {
  const store = `ne.scope.${pid}`;
  const [data, setData] = useState<Record<string, Entry>>(() => { try { return JSON.parse(localStorage.getItem(store) ?? '{}') as Record<string, Entry>; } catch { return {}; } });
  const [copied, setCopied] = useState('');
  useEffect(() => { try { localStorage.setItem(store, JSON.stringify(data)); } catch { /* storage unavailable */ } }, [store, data]);
  const set = (id: string, patch: Entry) => { setCopied(''); setData((d) => ({ ...d, [id]: { ...d[id], ...patch } })); };
  const left = SCOPE.filter((s) => !data[s.id]?.a).length;
  const copy = async () => {
    const part = (a: Answer, title: string) => {
      const rows = SCOPE.filter((s) => data[s.id]?.a === a);
      return rows.length ? [title, ...rows.map((s) => `- ${s.name}${data[s.id]?.note ? `: ${data[s.id]!.note}` : ''}`), ''] : [];
    };
    const text = [...part('in', 'Included'), ...part('out', 'Not included'), ...part('ask', 'Questions'), ...(left ? [`${left} items not decided yet`] : [])].join('\n').trim();
    try { await navigator.clipboard.writeText(text); setCopied('Copied'); } catch { setCopied('Could not copy'); }
  };
  return (
    <>
      <div className="lib-list lib-scope">
        <ul className="small">{ADVICE.map((x) => <li key={x}>{x}</li>)}</ul>
        {SCOPE.map((s) => (
          <div key={s.id} className="lib-srow">
            <div><b>{s.name}</b><small>{s.items} · {s.source}</small></div>
            <span className="st-seg">{([['in', 'In'], ['out', 'Out'], ['ask', 'Ask']] as const).map(([v, name]) => (
              <button key={v} className={data[s.id]?.a === v ? 'on' : ''} aria-pressed={data[s.id]?.a === v} onClick={() => set(s.id, { a: data[s.id]?.a === v ? undefined : v })}>{name}</button>
            ))}</span>
            <input aria-label={`Note for ${s.name}`} placeholder="Note or question" value={data[s.id]?.note ?? ''} onChange={(e) => set(s.id, { note: e.target.value })} />
          </div>
        ))}
      </div>
      <footer className="lib-foot">
        <span className="small muted">{left ? `${left} of ${SCOPE.length} still to decide.` : 'Every line is decided.'} Saved in this browser for this project.</span><span className="spacer" />
        {copied && <span className="small" role="status">{copied}</span>}
        <button className="btn" disabled={left === SCOPE.length} onClick={() => void copy()}>Copy scope list</button>
      </footer>
    </>
  );
}
