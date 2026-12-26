import { useEffect, useState } from 'react';
import { api, CSI, money, type Estimate, type Project, type Proposal, type Qc } from '../../api';
import { useAsync } from '../../useAsync';
import { ProposalLog } from '../../desk/JobTabs';

export default function ProposalTab({ project }: { project: Project }) {
  const pid = project.id;
  const est = useAsync(() => api<Estimate>(`/projects/${pid}/estimate`), [pid]);
  const qc = useAsync(() => api<Qc>(`/projects/${pid}/qc`), [pid]);
  const saved = useAsync(() => api<Proposal>(`/projects/${pid}/proposal`), [pid]);
  const [p, setP] = useState<Proposal | null>(null);
  const [status, setStatus] = useState('');
  useEffect(() => { if (saved.data) setP(saved.data); }, [saved.data]);

  if (!p || !est.data) return <div className="empty">Loading…</div>;
  const save = async () => { await api(`/projects/${pid}/proposal`, { method: 'PUT', json: p }); setStatus('Saved'); setTimeout(() => setStatus(''), 1500); };
  const blocked = qc.data?.blocked ?? false;
  const today = new Date().toLocaleDateString('en-US', { year: 'numeric', month: 'long', day: 'numeric' });

  return (
    <>
    <ProposalLog project={project} />
    <div className="grid" style={{ gridTemplateColumns: 'minmax(280px, 380px) minmax(0, 1fr)' }}>
      <div className="card card-pad no-print" style={{ display: 'grid', gap: 10, alignContent: 'start' }}>
        <h2>Proposal details</h2>
        <label className="field">Introduction<textarea rows={4} value={p.intro} onChange={(e) => setP({ ...p, intro: e.target.value })} placeholder="We are pleased to submit our proposal for…" /></label>
        <label className="field">Inclusions (one per line)<textarea rows={5} value={p.inclusions} onChange={(e) => setP({ ...p, inclusions: e.target.value })} /></label>
        <label className="field">Exclusions (one per line)<textarea rows={5} value={p.exclusions} onChange={(e) => setP({ ...p, exclusions: e.target.value })} /></label>
        <div className="field">Alternates
          {p.alternates.map((a, i) => (
            <div key={i} className="row" style={{ marginTop: 4 }}>
              <input style={{ flex: 1 }} value={a.label} placeholder="Add/deduct description" onChange={(e) => setP({ ...p, alternates: p.alternates.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} />
              <input style={{ width: 110 }} type="number" value={a.amount} onChange={(e) => setP({ ...p, alternates: p.alternates.map((x, j) => (j === i ? { ...x, amount: Number(e.target.value) } : x)) })} />
              <button className="btn icon sm" onClick={() => setP({ ...p, alternates: p.alternates.filter((_, j) => j !== i) })}>×</button>
            </div>
          ))}
          <button className="btn sm" style={{ marginTop: 6, justifySelf: 'start' }} onClick={() => setP({ ...p, alternates: [...p.alternates, { label: '', amount: 0 }] })}>+ Alternate</button>
        </div>
        <label className="field">Valid for (days)<input type="number" value={p.valid_days} onChange={(e) => setP({ ...p, valid_days: Number(e.target.value) })} /></label>
        <div className="row"><button className="btn primary" onClick={() => void save()}>Save</button>
          <button className="btn" disabled={blocked} title={blocked ? 'Resolve critical QC items first' : ''} onClick={() => { void save(); window.print(); }}>Print / save PDF</button>
          <span className="small muted">{status}</span></div>
        {blocked && <div className="error small">Export is blocked: resolve the critical items on the QC Checks tab.</div>}
      </div>

      <div className="card" style={{ padding: '40px 48px', background: '#fff', color: '#111' }}>
        <div className="row" style={{ justifyContent: 'space-between', alignItems: 'flex-start' }}>
          <div><div style={{ fontSize: 22, fontWeight: 800 }}>PROPOSAL</div><div style={{ color: '#555' }}>{today}</div></div>
          <div style={{ textAlign: 'right', color: '#555' }}>Valid for {p.valid_days} days</div>
        </div>
        <hr style={{ margin: '18px 0', border: 'none', borderTop: '2px solid #111' }} />
        <p><b>Project:</b> {project.name}<br /><b>To:</b> {project.client || '—'}<br /><b>Location:</b> {project.location || '—'}</p>
        {p.intro && <p style={{ whiteSpace: 'pre-wrap' }}>{p.intro}</p>}
        <h3 style={{ marginTop: 20 }}>Scope summary</h3>
        <table style={{ width: '100%', borderCollapse: 'collapse', marginTop: 6 }}>
          <tbody>
            {est.data.divisions.map((d) => (
              <tr key={d.division} style={{ borderBottom: '1px solid #ddd' }}><td style={{ padding: '6px 0' }}>Division {d.division} — {CSI[d.division] ?? 'Other'}</td><td style={{ textAlign: 'right' }}>{money(d.total)}</td></tr>
            ))}
            <tr><td style={{ padding: '6px 0', color: '#555' }}>General conditions, overhead, profit, contingency & bond</td>
              <td style={{ textAlign: 'right', color: '#555' }}>{money(est.data.summary.total - est.data.summary.subtotal)}</td></tr>
          </tbody>
        </table>
        <div style={{ display: 'flex', justifyContent: 'space-between', marginTop: 14, padding: '12px 14px', background: '#f2f4f7', fontSize: 18, fontWeight: 800 }}>
          <span>TOTAL BASE BID</span><span>{money(est.data.summary.total)}</span>
        </div>
        {p.alternates.length > 0 && (<>
          <h3 style={{ marginTop: 20 }}>Alternates</h3>
          {p.alternates.map((a, i) => <div key={i} style={{ display: 'flex', justifyContent: 'space-between', padding: '4px 0' }}><span>Alt {i + 1}: {a.label}</span><span>{a.amount < 0 ? `(${money(-a.amount)}) deduct` : `${money(a.amount)} add`}</span></div>)}
        </>)}
        {p.inclusions.trim() && (<><h3 style={{ marginTop: 20 }}>Inclusions</h3><ul>{p.inclusions.split('\n').filter(Boolean).map((l, i) => <li key={i}>{l}</li>)}</ul></>)}
        {p.exclusions.trim() && (<><h3 style={{ marginTop: 20 }}>Exclusions</h3><ul>{p.exclusions.split('\n').filter(Boolean).map((l, i) => <li key={i}>{l}</li>)}</ul></>)}
        <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: 40, marginTop: 48 }}>
          <div style={{ borderTop: '1px solid #111', paddingTop: 6 }}>Submitted by</div>
          <div style={{ borderTop: '1px solid #111', paddingTop: 6 }}>Accepted by</div>
        </div>
      </div>
    </div>
    </>
  );
}
