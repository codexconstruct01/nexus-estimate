import { useState } from 'react';
import { api, STATUS_LABEL, type Project } from '../../api';

const FIELDS: [keyof Project, string, string][] = [
  ['name', 'Project name', 'text'], ['client', 'Client / GC', 'text'], ['location', 'Location', 'text'], ['bid_due', 'Bid due', 'date'],
  ['overhead_pct', 'Overhead %', 'number'], ['contingency_pct', 'Contingency %', 'number'], ['profit_pct', 'Profit %', 'number'], ['bond_pct', 'Bond %', 'number'],
];

export default function SettingsTab({ project, onSaved }: { project: Project; onSaved: () => void }) {
  const [p, setP] = useState(project);
  const [msg, setMsg] = useState('');
  const save = async () => {
    await api(`/projects/${project.id}`, { method: 'PATCH', json: p });
    setMsg('Saved'); onSaved(); setTimeout(() => setMsg(''), 1500);
  };
  return (
    <div className="card card-pad" style={{ maxWidth: 720 }}>
      <div className="grid" style={{ gridTemplateColumns: 'repeat(auto-fit, minmax(200px, 1fr))' }}>
        {FIELDS.map(([k, label, type]) => (
          <label key={k} className="field">{label}
            <input type={type} step="any" value={String(p[k] ?? '')} onChange={(e) => setP({ ...p, [k]: type === 'number' ? Number(e.target.value) : e.target.value })} />
          </label>
        ))}
        <label className="field">Status
          <select value={p.status} onChange={(e) => setP({ ...p, status: e.target.value })}>{Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select>
        </label>
      </div>
      <label className="field" style={{ marginTop: 12 }}>Notes<textarea rows={4} value={p.notes} onChange={(e) => setP({ ...p, notes: e.target.value })} /></label>
      <div className="row" style={{ marginTop: 12 }}><button className="btn primary" onClick={() => void save()}>Save settings</button><span className="small muted">{msg}</span></div>
    </div>
  );
}
