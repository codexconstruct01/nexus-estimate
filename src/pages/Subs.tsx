import { useState } from 'react';
import { api, TRADES, type Sub } from '../api';
import { useAsync } from '../useAsync';

const EMPTY = { company: '', trade: 'Electrical', contact: '', email: '', phone: '', city: '', state: '', license_no: '', rating: 3 };

export default function Subs() {
  const [q, setQ] = useState('');
  const [trade, setTrade] = useState('');
  const { data, error, reload } = useAsync(() => api<Sub[]>(`/subs?q=${encodeURIComponent(q)}&trade=${encodeURIComponent(trade)}`), [q, trade]);
  const [form, setForm] = useState(EMPTY);
  const [adding, setAdding] = useState(false);

  return (
    <>
      <div className="page-head">
        <div><h1>Subcontractors</h1><p>Your bidder directory, with each sub's bid and award history.</p></div>
        <button className="btn primary" onClick={() => setAdding((x) => !x)}>{adding ? 'Close' : '+ Add sub'}</button>
      </div>
      {error && <div className="error">{error}</div>}

      {adding && (
        <div className="card card-pad" style={{ marginBottom: 12 }}>
          <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(170px, 1fr))' }}>
            <label className="field">Company<input value={form.company} onChange={(e) => setForm({ ...form, company: e.target.value })} /></label>
            <label className="field">Trade<select value={form.trade} onChange={(e) => setForm({ ...form, trade: e.target.value })}>{TRADES.map((t) => <option key={t}>{t}</option>)}</select></label>
            <label className="field">Contact<input value={form.contact} onChange={(e) => setForm({ ...form, contact: e.target.value })} /></label>
            <label className="field">Email<input type="email" value={form.email} onChange={(e) => setForm({ ...form, email: e.target.value })} /></label>
            <label className="field">Phone<input value={form.phone} onChange={(e) => setForm({ ...form, phone: e.target.value })} /></label>
            <label className="field">City<input value={form.city} onChange={(e) => setForm({ ...form, city: e.target.value })} /></label>
            <label className="field">State<input value={form.state} maxLength={2} onChange={(e) => setForm({ ...form, state: e.target.value.toUpperCase() })} /></label>
            <label className="field">License #<input value={form.license_no} onChange={(e) => setForm({ ...form, license_no: e.target.value })} /></label>
            <label className="field">Rating<select value={form.rating} onChange={(e) => setForm({ ...form, rating: Number(e.target.value) })}>{[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{'★'.repeat(n)}</option>)}</select></label>
          </div>
          <button className="btn primary" style={{ marginTop: 12 }} disabled={!form.company.trim()} onClick={async () => { await api('/subs', { method: 'POST', json: form }); setForm(EMPTY); setAdding(false); void reload(); }}>Save sub</button>
        </div>
      )}

      <div className="card">
        <div className="pane-head">
          <input placeholder="Search company, city or state…" value={q} onChange={(e) => setQ(e.target.value)} style={{ flex: 1, maxWidth: 320 }} />
          <select value={trade} onChange={(e) => setTrade(e.target.value)}><option value="">All trades</option>{TRADES.map((t) => <option key={t}>{t}</option>)}</select>
          <span className="muted small">{data?.length ?? 0} subs</span>
        </div>
        <div className="table-wrap">
          <table className="tbl">
            <thead><tr><th>Company</th><th>Trade</th><th>Contact</th><th>Location</th><th>License</th><th>Rating</th><th className="num">Bids</th><th className="num">Awards</th><th /></tr></thead>
            <tbody>
              {data?.map((s) => (
                <tr key={s.id}>
                  <td><b>{s.company}</b></td><td>{s.trade}</td>
                  <td>{s.contact}<div className="small">{s.email && <a href={`mailto:${s.email}`}>{s.email}</a>}</div><div className="small muted">{s.phone}</div></td>
                  <td>{[s.city, s.state].filter(Boolean).join(', ')}</td>
                  <td className="small">{s.license_no || <span className="muted">—</span>}</td>
                  <td><select value={s.rating} onChange={async (e) => { await api(`/subs/${s.id}`, { method: 'PATCH', json: { rating: Number(e.target.value) } }); void reload(); }}>
                    {[5, 4, 3, 2, 1].map((n) => <option key={n} value={n}>{'★'.repeat(n)}</option>)}</select></td>
                  <td className="num">{s.bid_count}</td><td className="num">{s.award_count}</td>
                  <td><button className="btn sm danger" onClick={async () => { if (!confirm(`Delete ${s.company}? Their bids are removed too.`)) return; await api(`/subs/${s.id}`, { method: 'DELETE' }); void reload(); }}>Delete</button></td>
                </tr>
              ))}
              {data?.length === 0 && <tr><td colSpan={9} className="empty">No subs match.</td></tr>}
            </tbody>
          </table>
        </div>
      </div>
    </>
  );
}
