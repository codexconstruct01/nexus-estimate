import { useState } from 'react';
import { api, CSI, money, type PricingItem } from '../api';
import { useAsync } from '../useAsync';

/** Minimal CSV parser that handles quoted fields. */
function parseCsv(text: string): string[][] {
  const rows: string[][] = []; let row: string[] = []; let cell = ''; let q = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i];
    if (q) { if (ch === '"' && text[i + 1] === '"') { cell += '"'; i++; } else if (ch === '"') q = false; else cell += ch; }
    else if (ch === '"') q = true;
    else if (ch === ',') { row.push(cell); cell = ''; }
    else if (ch === '\n' || ch === '\r') { if (ch === '\r' && text[i + 1] === '\n') i++; row.push(cell); rows.push(row); row = []; cell = ''; }
    else cell += ch;
  }
  if (cell || row.length) { row.push(cell); rows.push(row); }
  return rows.filter((r) => r.some((c) => c.trim()));
}

export default function Pricing() {
  const [q, setQ] = useState('');
  const { data, error, reload } = useAsync(() => api<PricingItem[]>(`/pricing?q=${encodeURIComponent(q)}`), [q]);
  const [form, setForm] = useState({ division: '09', description: '', unit: 'SF', material_rate: 0, labor_rate: 0, region: 'Default', source: 'history' });
  const [msg, setMsg] = useState('');

  const importCsv = async (file: File | undefined) => {
    if (!file) return;
    const rows = parseCsv(await file.text());
    const head = rows[0].map((h) => h.trim().toLowerCase().replace(/[^a-z]/g, ''));
    const col = (...names: string[]) => head.findIndex((h) => names.includes(h));
    const ix = { division: col('division', 'csi', 'div'), description: col('description', 'item', 'name'), unit: col('unit', 'uom'),
      material_rate: col('materialrate', 'material', 'mat'), labor_rate: col('laborrate', 'labor', 'lab'), region: col('region', 'market') };
    if (ix.description < 0 || ix.unit < 0) { setMsg('CSV needs at least "description" and "unit" columns.'); return; }
    const items = rows.slice(1).map((r) => ({
      division: ix.division >= 0 ? r[ix.division] : '01', description: r[ix.description], unit: r[ix.unit],
      material_rate: ix.material_rate >= 0 ? Number(r[ix.material_rate]?.replace(/[$,]/g, '')) || 0 : 0,
      labor_rate: ix.labor_rate >= 0 ? Number(r[ix.labor_rate]?.replace(/[$,]/g, '')) || 0 : 0,
      region: ix.region >= 0 ? r[ix.region] : 'Default', source: 'history',
    }));
    const res = await api<{ imported: number }>('/pricing', { method: 'POST', json: items });
    setMsg(`Imported ${res.imported} items.`); void reload();
  };

  return (
    <>
      <div className="page-head">
        <div><h1>Pricing library</h1><p>Your own cost history comes first; market and manual rates fill the gaps.</p></div>
        <label className="btn">Import CSV<input type="file" accept=".csv,text/csv" hidden onChange={(e) => void importCsv(e.target.files?.[0])} /></label>
      </div>
      {error && <div className="error">{error}</div>}
      {msg && <div className="card card-pad small" style={{ marginBottom: 12 }}>{msg} <span className="muted">Columns recognised: division, description, unit, material, labor, region.</span></div>}

      <div className="card card-pad" style={{ marginBottom: 12 }}>
        <div className="row" style={{ alignItems: 'flex-end' }}>
          <label className="field">Div<select value={form.division} onChange={(e) => setForm({ ...form, division: e.target.value })}>{Object.keys(CSI).map((k) => <option key={k}>{k}</option>)}</select></label>
          <label className="field" style={{ flex: 1, minWidth: 220 }}>Description<input value={form.description} onChange={(e) => setForm({ ...form, description: e.target.value })} /></label>
          <label className="field" style={{ width: 70 }}>Unit<input value={form.unit} onChange={(e) => setForm({ ...form, unit: e.target.value })} /></label>
          <label className="field" style={{ width: 100 }}>Material $<input type="number" step="any" value={form.material_rate} onChange={(e) => setForm({ ...form, material_rate: Number(e.target.value) })} /></label>
          <label className="field" style={{ width: 100 }}>Labor $<input type="number" step="any" value={form.labor_rate} onChange={(e) => setForm({ ...form, labor_rate: Number(e.target.value) })} /></label>
          <label className="field" style={{ width: 110 }}>Region<input value={form.region} onChange={(e) => setForm({ ...form, region: e.target.value })} /></label>
          <label className="field">Source<select value={form.source} onChange={(e) => setForm({ ...form, source: e.target.value })}><option>history</option><option>market</option><option>manual</option></select></label>
          <button className="btn primary" disabled={!form.description.trim()} onClick={async () => { await api('/pricing', { method: 'POST', json: form }); setForm({ ...form, description: '' }); void reload(); }}>Add</button>
        </div>
      </div>

      <div className="card">
        <div className="pane-head"><input placeholder="Search description or division…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, maxWidth: 360 }} /><span className="muted small">{data?.length ?? 0} items</span></div>
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Div</th><th>Description</th><th>Unit</th><th className="num">Material</th><th className="num">Labor</th><th className="num">Total / unit</th><th>Region</th><th>Source</th><th /></tr></thead>
            <tbody>
              {data?.map((p) => (
                <tr key={p.id}>
                  <td>{p.division}</td><td>{p.description}</td><td>{p.unit}</td>
                  <td className="num"><input className="cell num" type="number" step="any" defaultValue={p.material_rate} style={{ width: 90 }} onBlur={async (e) => { await api(`/pricing/${p.id}`, { method: 'PATCH', json: { material_rate: Number(e.target.value) } }); void reload(); }} /></td>
                  <td className="num"><input className="cell num" type="number" step="any" defaultValue={p.labor_rate} style={{ width: 90 }} onBlur={async (e) => { await api(`/pricing/${p.id}`, { method: 'PATCH', json: { labor_rate: Number(e.target.value) } }); void reload(); }} /></td>
                  <td className="num" style={{ fontWeight: 600 }}>{money(p.material_rate + p.labor_rate, 2)}</td>
                  <td>{p.region}</td>
                  <td><span className={`badge ${p.source === 'history' ? 'ok' : p.source === 'market' ? 'accent' : ''}`}>{p.source}</span></td>
                  <td><button className="btn icon sm" onClick={async () => { await api(`/pricing/${p.id}`, { method: 'DELETE' }); void reload(); }}>×</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
