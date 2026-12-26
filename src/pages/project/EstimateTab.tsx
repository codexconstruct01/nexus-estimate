import { useState } from 'react';
import { api, CSI, money, num, type Condition, type Estimate, type EstimateLine, type PricingItem } from '../../api';
import { useAsync } from '../../useAsync';
import { PageActions } from '../../desk/ui';

const EDIT_NUM = ['qty', 'material_rate', 'labor_rate', 'equipment_rate', 'sub_amount', 'markup_pct'] as const;

export default function EstimateTab({ pid }: { pid: number }) {
  const est = useAsync(() => api<Estimate>(`/projects/${pid}/estimate`), [pid]);
  const conds = useAsync(() => api<Condition[]>(`/projects/${pid}/conditions`), [pid]);
  const [lib, setLib] = useState<PricingItem[] | null>(null);
  const [libQuery, setLibQuery] = useState('');

  const save = async (l: EstimateLine, field: string, value: string | number | null) => {
    await api(`/estimate/lines/${l.id}`, { method: 'PATCH', json: { [field]: value } });
    void est.reload();
  };
  const add = async (json: Record<string, unknown> = {}) => est.setData(await api<Estimate>(`/projects/${pid}/estimate/lines`, { method: 'POST', json }));
  const fromTakeoff = async () => est.setData(await api<Estimate>(`/projects/${pid}/estimate/from-takeoff`, { method: 'POST' }));
  const openLib = async (q = '') => { setLibQuery(q); setLib(await api<PricingItem[]>(`/pricing?q=${encodeURIComponent(q)}`)); };

  if (est.error) return <div className="error">{est.error}</div>;
  if (!est.data) return <div className="empty">Loading…</div>;
  const { lines, summary } = est.data;
  const divisions = [...new Set(lines.map((l) => l.division))];

  return (
    <>
      <PageActions>
        <button className="btn" onClick={() => window.print()}>Print or PDF</button>
        <a className="btn" href={`/api/projects/${pid}/estimate.csv`}>Export to Excel</a>
        <button className="btn" onClick={() => void openLib('')}>Pricing library</button>
        <button className="btn" onClick={() => void add()}>Add line</button>
        <button className="btn primary" onClick={() => void fromTakeoff()}>Pull quantities from takeoff</button>
      </PageActions>

      {lib && (
        <div className="card card-pad no-print" style={{ marginBottom: 12 }}>
          <div className="row" style={{ marginBottom: 8 }}>
            <h3>Pricing library</h3>
            <input placeholder="Search…" value={libQuery} onChange={(e) => void openLib(e.target.value)} style={{ flex: 1, maxWidth: 320 }} />
            <span className="spacer" /><button className="btn sm" onClick={() => setLib(null)}>Close</button>
          </div>
          <div className="table-wrap" style={{ maxHeight: 240 }}>
            <table className="tbl">
              <thead><tr><th>Div</th><th>Description</th><th>Unit</th><th className="num">Mat</th><th className="num">Lab</th><th>Source</th><th /></tr></thead>
              <tbody>{lib.map((p) => (
                <tr key={p.id}><td>{p.division}</td><td>{p.description}</td><td>{p.unit}</td><td className="num">{money(p.material_rate, 2)}</td><td className="num">{money(p.labor_rate, 2)}</td>
                  <td><span className="badge">{p.source}</span></td>
                  <td><button className="btn sm" onClick={() => void add({ division: p.division, description: p.description, unit: p.unit, material_rate: p.material_rate, labor_rate: p.labor_rate, price_source: p.source })}>Add</button></td></tr>
              ))}</tbody>
            </table>
          </div>
        </div>
      )}

      <div className="card table-wrap">
        <table className="tbl est-grid">
          <thead><tr>
            <th style={{ width: 72 }}>Div</th><th>Description and takeoff label</th><th className="num" style={{ width: 72 }}>Qty</th><th style={{ width: 52 }}>Unit</th>
            <th className="num" style={{ width: 84 }}>Mat $/u</th><th className="num" style={{ width: 84 }}>Lab $/u</th><th className="num" style={{ width: 74 }}>Eq $/u</th>
            <th className="num" style={{ width: 88 }}>Sub $</th><th className="num" style={{ width: 58 }}>Mk %</th><th className="num" style={{ width: 100 }}>Total</th><th style={{ width: 84 }}>Source</th><th className="no-print" style={{ width: 48 }} />
          </tr></thead>
          <tbody>
            {divisions.map((div) => (
              <FragmentRows key={div} div={div} lines={lines.filter((l) => l.division === div)} conds={conds.data ?? []} onSave={save}
                onDelete={async (l) => { await api(`/estimate/lines/${l.id}`, { method: 'DELETE' }); void est.reload(); }} />
            ))}
            {lines.length === 0 && <tr><td colSpan={12} className="empty">No lines yet. Measure conditions on the Takeoff tab, then pull quantities.</td></tr>}
          </tbody>
        </table>
      </div>

      <div className="grid" style={{ gridTemplateColumns: 'minmax(0,1fr) 340px', marginTop: 14 }}>
        <div />
        <div className="card card-pad">
          {[['Direct cost', summary.direct], ['Subtotal (with line markups)', summary.subtotal], ['Overhead', summary.overhead], ['Contingency', summary.contingency], ['Profit', summary.profit], ['Bond', summary.bond]].map(([k, v]) => (
            <div key={k as string} className="row" style={{ justifyContent: 'space-between', padding: '3px 0' }}><span className="muted">{k}</span><span className="num">{money(v as number)}</span></div>
          ))}
          <div className="row" style={{ justifyContent: 'space-between', borderTop: '1px solid var(--border)', marginTop: 6, paddingTop: 8 }}>
            <b>Bid total</b><b className="num" style={{ fontSize: 18 }}>{money(summary.total)}</b>
          </div>
          <div className="small muted" style={{ marginTop: 6 }}>Overhead, profit, contingency and bond rates are set on the Settings tab.</div>
        </div>
      </div>
    </>
  );
}

function FragmentRows({ div, lines: ls, conds: cs, onSave, onDelete }: {
    div: string; lines: EstimateLine[]; conds: Condition[];
    onSave: (l: EstimateLine, f: string, v: string | number | null) => Promise<void>; onDelete: (l: EstimateLine) => Promise<void>;
  }) {
    const subtotal = ls.reduce((t, l) => t + l.total, 0);
    return (
      <>
        <tr className="group"><td colSpan={9}>{div} — {CSI[div] ?? 'Other'}</td><td className="num">{money(subtotal)}</td><td colSpan={2} /></tr>
        {ls.map((l) => (
          <tr key={l.id}>
            <td><select value={l.division} onChange={(e) => void onSave(l, 'division', e.target.value)} style={{ padding: 3 }}>
              {Object.keys(CSI).map((k) => <option key={k}>{k}</option>)}</select></td>
            <td><input className="cell" defaultValue={l.description} title={l.description} aria-label="Description" onBlur={(e) => e.target.value !== l.description && void onSave(l, 'description', e.target.value)} />
              <select className="est-link" aria-label="Takeoff label" value={l.condition_id ?? ''} onChange={(e) => void onSave(l, 'condition_id', e.target.value ? Number(e.target.value) : null)} >
              <option value="">Quantity typed by hand</option>{cs.map((c) => <option key={c.id} value={c.id}>{c.name}</option>)}</select></td>
            {EDIT_NUM.map((f, i) => {
              const cell = (
                <td key={f} className="num">
                  {f === 'qty' && l.linked
                    ? <span title={`From takeoff: ${l.condition_name}`} style={{ fontWeight: 600, color: 'var(--accent)' }}>{num(l.qty, 1)}</span>
                    : <input className="cell num" type="number" step="any" defaultValue={l[f]} onBlur={(e) => Number(e.target.value) !== l[f] && void onSave(l, f, Number(e.target.value))} />}
                </td>
              );
              return i === 0 ? [cell, <td key="unit"><input className="cell" defaultValue={l.unit} onBlur={(e) => e.target.value !== l.unit && void onSave(l, 'unit', e.target.value)} /></td>] : cell;
            })}
            <td className="num" style={{ fontWeight: 600 }}>{money(l.total)}</td>
            <td><span className={`badge ${l.price_source === 'history' ? 'ok' : l.price_source === 'sub-bid' ? 'accent' : ''}`}>{l.price_source}</span></td>
            <td className="no-print"><button className="btn icon sm" title="Delete line" onClick={() => void onDelete(l)}>×</button></td>
          </tr>
        ))}
      </>
    );
}
