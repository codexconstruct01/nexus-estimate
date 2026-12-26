import { useState } from 'react';
import { Link } from 'react-router-dom';
import { money, num } from '../api';
import { useAsync } from '../useAsync';
import { del, desk, post, put, today, type Comparison, type QuoteColumn, type Supplier, type Vendor } from './desk';
import { Dialog, Stats, useAction } from './ui';

/** Supplier quotes side by side, per package, with the chosen prices sent to the estimate and to purchase orders. */
export default function CompareQuotes({ pid, vendors, onChanged }: { pid: number; vendors: Vendor[]; onChanged: () => void }) {
  const all = useAsync(() => desk<Comparison[]>(`/projects/${pid}/quotes`), [pid]);
  const reload = () => { void all.reload(); onChanged(); };
  if (all.error) return <div className="error">{all.error}</div>;
  if (!all.data) return <div className="empty">Loading…</div>;
  if (!all.data.length) return <div className="card empty">Add a material package first.</div>;
  return <>{all.data.map((c) => <PackageQuotes key={c.package.id} c={c} pid={pid} vendors={vendors.filter((v) => v.package_id === c.package.id)} reload={reload} />)}</>;
}

function PackageQuotes({ c, pid, vendors, reload }: { c: Comparison; pid: number; vendors: Vendor[]; reload: () => void }) {
  const [choice, setChoice] = useState<Record<number, number>>({});
  const [editing, setEditing] = useState<QuoteColumn | 'new' | null>(null);
  const act = useAction();
  const best = c.columns.length ? c.columns.reduce((a, b) => (b.leveled < a.leveled ? b : a)) : null;
  const takeAll = (q: QuoteColumn) => setChoice(Object.fromEntries(c.rows.filter((_, i) => c.rows[i].prices[c.columns.indexOf(q)] !== null).map((r) => [r.id, q.id])));
  const takeLowest = () => setChoice(Object.fromEntries(c.rows.flatMap((r) => { const i = r.prices.findIndex((p) => p !== null && p === r.low); return i < 0 ? [] : [[r.id, c.columns[i].id]]; })));
  const used = c.columns.filter((q) => Object.values(choice).includes(q.id));
  const materials = c.rows.reduce((t, r) => { const i = c.columns.findIndex((q) => q.id === choice[r.id]); return t + (i < 0 ? 0 : (r.prices[i] ?? 0) * r.qty); }, 0);
  const freight = used.reduce((t, q) => t + q.freight, 0);
  const picked = c.rows.filter((r) => choice[r.id]).length;
  const late = (q: QuoteColumn) => q.valid_until && q.valid_until < today();
  return (
    <section style={{ marginBottom: 22 }}>
      <div className="row" style={{ marginBottom: 10 }}><h2 style={{ flex: 1 }}>{c.package.name}</h2><button className="btn" disabled={!c.rows.length} onClick={() => setEditing('new')}>Enter a quote</button></div>
      {act.view}
      {!c.columns.length ? <div className="card empty">{c.rows.length ? 'No quotes entered yet. When one arrives, type its unit prices here to compare it.' : 'This package has no materials yet.'}</div> : (
        <>
          <Stats items={[['Lowest supplier, like for like', money(best!.leveled), best!.company], ['Lowest price per item', money(c.split_total), 'Split across suppliers, before freight'], ['Not priced by anyone', c.unpriced.length, c.unpriced.slice(0, 2).join(', ') || 'Every item has a price']]} />
          <div className="card">
            <div className="table-wrap"><table className="tbl dk-quotes">
              <thead><tr><th>Material</th><th className="num">Quantity</th>{c.columns.map((q) => <th key={q.id} className="num"><button className="dk-link" onClick={() => setEditing(q)}>{q.company}</button><small>{[q.quote_no, q.lead_days !== null && `${q.lead_days} days lead`].filter(Boolean).join(' · ')}{late(q) && <span style={{ color: 'var(--danger)' }}> Expired</span>}</small></th>)}</tr></thead>
              <tbody>
                {c.rows.map((r) => <tr key={r.id}><td>{r.description}{!r.estimate_line_id && <span className="small muted"> · not linked to the estimate</span>}</td><td className="num">{num(r.qty, r.qty % 1 ? 1 : 0)} {r.unit}</td>
                  {r.prices.map((p, i) => { const q = c.columns[i]; return p === null ? <td key={q.id} className="num gap-cell">Not priced</td>
                    : <td key={q.id} className={`num pick${p === r.low && r.prices.filter((x) => x !== null).length > 1 ? ' low-cell' : ''}${choice[r.id] === q.id ? ' chosen' : ''}`} onClick={() => setChoice((x) => { const n = { ...x }; if (n[r.id] === q.id) delete n[r.id]; else n[r.id] = q.id; return n; })}>
                      <label style={{ cursor: 'pointer', whiteSpace: 'nowrap' }}><input type="radio" style={{ marginRight: 6 }} aria-label={`${r.description} from ${q.company}`} checked={choice[r.id] === q.id} onChange={() => setChoice((x) => ({ ...x, [r.id]: q.id }))} onClick={(e) => e.stopPropagation()} />{money(p, 2)}</label></td>; })}</tr>)}
                <tr className="group"><td colSpan={2}>Quoted materials</td>{c.columns.map((q) => <td key={q.id} className="num">{money(q.base)}</td>)}</tr>
                <tr><td colSpan={2}>Freight</td>{c.columns.map((q) => <td key={q.id} className="num">{money(q.freight)}</td>)}</tr>
                <tr className="group"><td colSpan={2}>Like-for-like total</td>{c.columns.map((q) => <td key={q.id} className={`num${q === best ? ' low-cell' : ''}`}>{money(q.leveled)}</td>)}</tr>
                <tr><td colSpan={2} className="muted">Missing items</td>{c.columns.map((q) => <td key={q.id} className="num">{q.missing.length ? <span className="badge danger" title={q.missing.join(', ')}>{q.missing.length} missing</span> : <span className="badge ok">Complete</span>}</td>)}</tr>
                <tr><td colSpan={2} className="muted">Exclusions</td>{c.columns.map((q) => <td key={q.id} className="small muted">{q.exclusions || 'None noted'}</td>)}</tr>
                <tr><td colSpan={2} />{c.columns.map((q) => <td key={q.id} className="num"><button className="btn sm" onClick={() => takeAll(q)}>Choose all</button></td>)}</tr>
              </tbody></table></div>
            <div className="small muted" style={{ padding: '8px 12px' }}>The like-for-like total fills a missing price with the average of the other quotes, so an incomplete quote does not look cheapest.</div>
            <div className="row" style={{ padding: '12px', borderTop: '1px solid var(--border)' }}>
              <button className="btn" onClick={takeLowest}>Choose lowest per item</button>
              <span style={{ flex: 1 }}>{picked ? <><b>{money(materials + freight)}</b> <span className="muted">for {picked} of {c.rows.length} items from {used.map((q) => q.company).join(', ')}{freight > 0 && `, with ${money(freight)} freight`}</span></> : <span className="muted">Choose prices to use them.</span>}</span>
              <button className="btn" disabled={!picked || act.busy} onClick={() => void act.run(async () => { const r = await post<{ number: string }[]>(`/packages/${c.package.id}/purchase-orders`, { choice }); return `Draft ${r.map((p) => p.number).join(', ')} made. Open Purchasing to check and place ${r.length > 1 ? 'them' : 'it'}.`; })}>Draft purchase order</button>
              <button className="btn primary" disabled={!picked || act.busy} onClick={() => void act.run(async () => { const r = await post<{ updated: number; freight: number; skipped: string[] }>(`/packages/${c.package.id}/apply`, { choice }); reload();
                return `${r.updated} material rate${r.updated === 1 ? '' : 's'} updated in the estimate${r.freight ? `, plus ${money(r.freight)} freight` : ''}.${r.skipped.length ? ` Not updated: ${r.skipped.join('; ')}.` : ''}`; })}>Use in estimate</button>
            </div>
          </div>
        </>)}
      {editing && <QuoteForm c={c} quote={editing === 'new' ? null : editing} vendors={vendors} onClose={() => setEditing(null)} onDone={() => { setEditing(null); setChoice({}); reload(); }} />}
      <div className="small" style={{ marginTop: 6 }}><Link to={`/projects/${pid}/estimate`}>Open the estimate</Link></div>
    </section>
  );
}

function QuoteForm({ c, quote, vendors, onClose, onDone }: { c: Comparison; quote: QuoteColumn | null; vendors: Vendor[]; onClose: () => void; onDone: () => void }) {
  const suppliers = useAsync(() => desk<Supplier[]>('/suppliers'), []);
  const have = new Set(c.columns.map((q) => q.supplier_id));
  const [sid, setSid] = useState<number>(quote?.supplier_id ?? 0);
  const [f, setF] = useState({ quote_no: quote?.quote_no ?? '', received_on: quote?.received_on || today(), valid_until: quote?.valid_until ?? '', lead_days: String(quote?.lead_days ?? ''), freight: String(quote?.freight ?? ''), exclusions: quote?.exclusions ?? '' });
  const [prices, setPrices] = useState<Record<string, string>>(Object.fromEntries(c.rows.map((r) => [r.id, String(quote?.prices[r.id] ?? '')])));
  const act = useAction();
  const asked = new Set(vendors.map((v) => v.supplier_id));
  const options = (suppliers.data ?? []).filter((s) => !have.has(s.id)).sort((a, b) => Number(asked.has(b.id)) - Number(asked.has(a.id)));
  const total = c.rows.reduce((t, r) => t + (Number(prices[r.id]) || 0) * r.qty, 0) + (Number(f.freight) || 0);
  /** A column copied from Excel fills the rows downwards. */
  const paste = (e: React.ClipboardEvent, from: number) => {
    const rows = e.clipboardData.getData('text').replace(/\r/g, '').replace(/\n$/, '').split('\n');
    if (rows.length < 2) return;
    e.preventDefault();
    setPrices((p) => { const n = { ...p }; rows.forEach((v, i) => { const r = c.rows[from + i]; const clean = v.split('\t')[0].replace(/[$,\s]/g, ''); if (r) n[r.id] = clean !== '' && Number.isFinite(Number(clean)) ? clean : ''; }); return n; });
  };
  const field = (k: keyof typeof f, label: string, type = 'text') => <label className="field">{label}<input type={type} min={0} step="any" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} /></label>;
  return (
    <Dialog wide title={quote ? `Quote from ${quote.company}` : `Quote for ${c.package.name}`} onClose={onClose} footer={<>
      {quote && <button className="btn danger" onClick={() => { if (confirm('Delete this quote?')) void act.run(async () => { await del(`/quotes/${quote.id}`); onDone(); }); }}>Delete quote</button>}
      <span style={{ flex: 1 }} /><b>{money(total, 2)}</b><button className="btn primary" disabled={!sid || act.busy} onClick={() => void act.run(async () => { await put(`/packages/${c.package.id}/quotes/${sid}`, { ...f, prices }); onDone(); })}>Save quote</button></>}>
      {act.view}
      <div className="dk-form" style={{ marginBottom: 14 }}>
        {!quote && <label className="field">Supplier<select value={sid} onChange={(e) => setSid(Number(e.target.value))}><option value={0}>Choose…</option>{options.map((s) => <option key={s.id} value={s.id}>{s.company}{asked.has(s.id) ? ' (asked)' : ''}</option>)}</select></label>}
        {field('quote_no', 'Quote number')}{field('received_on', 'Received', 'date')}{field('valid_until', 'Valid until', 'date')}{field('lead_days', 'Lead time, days', 'number')}{field('freight', 'Freight, $', 'number')}
        <label className="field full">Exclusions and substitutions<input value={f.exclusions} onChange={(e) => setF({ ...f, exclusions: e.target.value })} /></label>
      </div>
      <div className="table-wrap"><table className="tbl"><thead><tr><th>Material</th><th className="num">Quantity</th><th className="num" style={{ width: 130 }}>Unit price, $</th><th className="num" style={{ width: 110 }}>Total</th></tr></thead>
        <tbody>{c.rows.map((r, i) => <tr key={r.id}><td>{r.description}</td><td className="num">{num(r.qty, r.qty % 1 ? 1 : 0)} {r.unit}</td><td><input className="num" style={{ width: '100%' }} type="number" min={0} step="any" aria-label={`Unit price for ${r.description}`} value={prices[r.id]} onPaste={(e) => paste(e, i)} onChange={(e) => setPrices({ ...prices, [r.id]: e.target.value })} /></td><td className="num">{prices[r.id] === '' ? <span className="muted">Not priced</span> : money((Number(prices[r.id]) || 0) * r.qty)}</td></tr>)}</tbody></table></div>
      <p className="small muted">Leave a price empty if they did not quote the item. You can paste a column of prices copied from Excel into the first box.</p>
    </Dialog>
  );
}
