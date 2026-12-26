import { api, type Qc } from '../../api';
import { useAsync } from '../../useAsync';

const LABEL = { critical: 'Critical', warning: 'Warning', ok: 'OK' } as const;
const BADGE = { critical: 'danger', warning: 'warn', ok: 'ok' } as const;

export default function QcTab({ pid }: { pid: number }) {
  const { data, error, reload } = useAsync(() => api<Qc>(`/projects/${pid}/qc`), [pid]);
  if (error) return <div className="error">{error}</div>;
  if (!data) return <div className="empty">Running checks…</div>;
  const color = data.score >= 90 ? 'var(--ok)' : data.score >= 70 ? 'var(--warn)' : 'var(--danger)';
  const order = { critical: 0, warning: 1, ok: 2 };
  return (
    <div className="grid" style={{ gridTemplateColumns: '260px minmax(0, 1fr)' }}>
      <div className="card card-pad" style={{ textAlign: 'center' }}>
        <div className="score-ring" style={{ margin: '8px auto 12px', border: `8px solid ${color}`, color }}>{data.score}</div>
        <h2>Bid readiness</h2>
        <p className="muted">{data.blocked ? 'Proposal export is blocked until critical items are resolved.' : 'No critical issues. Ready to propose.'}</p>
        <button className="btn" onClick={() => void reload()}>Re-run checks</button>
      </div>
      <div className="card">
        {[...data.items].sort((a, b) => order[a.severity] - order[b.severity]).map((i) => (
          <div key={i.id} className="row" style={{ padding: '11px 16px', gap: 12, borderBottom: '1px solid var(--line-2)', alignItems: 'flex-start' }}>
            <span className={`badge ${BADGE[i.severity]}`} style={{ width: 74 }}>{LABEL[i.severity]}</span>
            <div style={{ flex: 1 }}><b>{i.title}</b>{i.detail && <div className="small muted">{i.detail}</div>}</div>
          </div>
        ))}
      </div>
    </div>
  );
}
