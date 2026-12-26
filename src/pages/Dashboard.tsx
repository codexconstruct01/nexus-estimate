import { useState } from 'react';
import { Link, useNavigate } from 'react-router-dom';
import { api, money, STATUS_LABEL, type Project } from '../api';
import { useAsync } from '../useAsync';
import { day, desk, type Company } from '../desk/desk';
import { daysLeft } from '../desk/Overview';
import { Dialog, Stats, useAction } from '../desk/ui';
import { AttentionList, type Attention } from '../Shell';
import { Icon } from '../takeoff/icons';

type Row = Project & { total: number; qc_score: number; invited: number; responded: number };
interface Dash { projects: Row[]; kpis: { active: number; pipeline_value: number; win_rate: number | null; subs: number; pricing_items: number } }
const COLOR: Record<string, string> = { bidding: 'var(--accent)', submitted: 'var(--warn)', won: 'var(--ok)', lost: 'var(--danger)', 'no-go': 'var(--dot)' };
const short = (n: number) => (n >= 1e6 ? `$${(n / 1e6).toFixed(2)}M` : n >= 1e3 ? `$${Math.round(n / 1e3)}K` : money(n));

export default function Dashboard() {
  const { data, error, reload } = useAsync(() => api<Dash>('/dashboard'), []);
  const extra = useAsync(() => desk<{ attention: Attention[] }>('/nav').catch(() => null), []);
  const co = useAsync(() => desk<Company>('/company').catch(() => null), []);
  const [creating, setCreating] = useState(false);
  const [form, setForm] = useState({ name: '', client: '', location: '', bid_due: '' });
  const [filter, setFilter] = useState('all');
  const act = useAction();
  const nav = useNavigate();

  const projects = data?.projects ?? [];
  const order = (p: Row) => `${p.status === 'bidding' ? 0 : 1}${p.bid_due || '9999'}`;
  const rows = projects.filter((p) => filter === 'all' || p.status === filter).sort((a, b) => order(a).localeCompare(order(b)));
  const bidding = projects.filter((p) => p.status === 'bidding');
  const soon = bidding.filter((p) => p.bid_due && daysLeft(p.bid_due) >= 0 && daysLeft(p.bid_due) <= 7);
  const count = (s: string) => projects.filter((p) => p.status === s).length;
  const hour = new Date().getHours();
  const first = co.data?.sender.trim().split(/\s+/)[0];

  return (
    <>
      <div className="page-head">
        <div><h1>{hour < 12 ? 'Good morning' : hour < 17 ? 'Good afternoon' : 'Good evening'}{first && `, ${first}`}</h1><p>{new Date().toLocaleDateString('en-US', { weekday: 'long', month: 'long', day: 'numeric', year: 'numeric' })}</p></div>
        <div className="page-acts"><button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" size={15} />New project</button></div>
      </div>
      {error && <div className="error">{error}</div>}{act.view}
      <Stats items={[
        ['Active bids', data?.kpis.active ?? '–', `${projects.length} projects in all`],
        ['Bids due this week', data ? soon.length : '–', soon[0] ? `Next: ${soon.sort((a, b) => a.bid_due.localeCompare(b.bid_due))[0].name}` : 'Nothing due'],
        ['Pipeline value', data ? short(data.kpis.pipeline_value) : '–', 'Bidding and submitted'],
        ['Win rate', data?.kpis.win_rate == null ? '–' : `${data.kpis.win_rate}%`, data?.kpis.win_rate == null ? 'No results yet' : `${count('won')} won, ${count('lost')} lost`],
        ['Subcontractors', data?.kpis.subs ?? '–', `${data?.kpis.pricing_items ?? 0} prices in the library`]]} />

      <div className="split">
        <section className="card">
          <div className="pane-head" style={{ flexWrap: 'wrap' }}><h2 style={{ flex: 1 }}>Projects <span className="muted" style={{ fontWeight: 400 }}>by bid date</span></h2>
            <div className="row" style={{ gap: 4 }}>{['all', ...Object.keys(STATUS_LABEL)].filter((s) => s === 'all' || s === filter || count(s)).map((s) => <button key={s} className={`btn sm${filter === s ? ' on' : ''}`} aria-pressed={filter === s} onClick={() => setFilter(s)}>{s === 'all' ? 'All' : STATUS_LABEL[s]}</button>)}</div></div>
          <div className="table-wrap">
            <table className="tbl dash-grid">
              <thead><tr><th>Project</th><th>Due</th><th className="num">QC</th><th className="num">Subs</th><th className="num">Bid total</th><th>Status</th><th /></tr></thead>
              <tbody>
                {rows.map((p) => {
                  const d = p.bid_due ? daysLeft(p.bid_due) : null;
                  return (
                    <tr key={p.id}>
                      <td style={{ minWidth: 200 }}><Link to={`/projects/${p.id}/overview`} style={{ color: 'var(--text)' }}>{p.name}</Link><div className="small muted">{[p.client, p.location].filter(Boolean).join(' · ')}</div></td>
                      <td style={{ whiteSpace: 'nowrap' }}>{d === null ? <span className="muted">Not set</span> : <><span style={d <= 7 && p.status === 'bidding' ? { color: 'var(--danger)' } : undefined}>{day(p.bid_due)}</span>{p.status === 'bidding' && <span className="small muted"> · {d < 0 ? `${-d}d late` : d === 0 ? 'today' : `${d}d`}</span>}</>}</td>
                      <td className="num"><span className={`badge ${p.qc_score >= 90 ? 'ok' : p.qc_score >= 70 ? 'warn' : 'danger'}`}>{p.qc_score}</span></td>
                      <td className="num" style={{ whiteSpace: 'nowrap' }}>{p.invited ? `${p.responded} of ${p.invited}` : <span className="muted">None</span>}</td>
                      <td className="num">{money(p.total)}</td>
                      <td><select aria-label={`Status of ${p.name}`} value={p.status} style={{ padding: '3px 6px', fontSize: 13 }} onChange={(e) => { const status = e.target.value; void act.run(async () => { await api(`/projects/${p.id}`, { method: 'PATCH', json: { status } }); await reload(); }); }}>
                        {Object.entries(STATUS_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}</select></td>
                      <td className="num"><button className="icon-btn" aria-label={`Delete ${p.name}`} title="Delete" onClick={() => {
                        if (!confirm(`Delete "${p.name}" and all of its drawings, takeoffs and bids? This cannot be undone.`)) return;
                        void act.run(async () => { await api(`/projects/${p.id}`, { method: 'DELETE' }); await reload(); });
                      }}><Icon name="trash" size={15} /></button></td>
                    </tr>
                  );
                })}
                {data && rows.length === 0 && <tr><td colSpan={7} className="empty">{projects.length ? 'No projects with this status.' : 'No projects yet. Create one, then upload its drawings.'}</td></tr>}
              </tbody>
            </table>
          </div>
        </section>
        <div className="stack">
          <section className="card"><div className="pane-head"><h2>Needs attention <span className="muted" style={{ fontWeight: 400 }}>{extra.data?.attention.length ?? ''}</span></h2></div><AttentionList items={extra.data?.attention ?? []} limit={6} /></section>
          <section className="card"><div className="pane-head"><h2 style={{ flex: 1 }}>Projects by status</h2><span className="small muted">{projects.length} projects</span></div>
            <div className="card-pad"><div className="bar-stack">{Object.keys(STATUS_LABEL).map((s) => count(s) > 0 && <i key={s} style={{ width: `${count(s) / projects.length * 100}%`, background: COLOR[s] }} />)}</div>
              <div className="bar-key">{Object.entries(STATUS_LABEL).filter(([s]) => count(s)).map(([s, l]) => [<i key={`${s}i`} style={{ background: COLOR[s] }} />, <span key={`${s}l`}>{l}</span>, <span key={`${s}n`} className="num">{count(s)}</span>, <span key={`${s}v`} className="num muted">{short(projects.filter((p) => p.status === s).reduce((t, p) => t + p.total, 0))}</span>])}</div></div></section>
        </div>
      </div>

      {creating && (
        <Dialog title="New project" onClose={() => setCreating(false)} footer={<><button className="btn" onClick={() => setCreating(false)}>Cancel</button><button className="btn primary" disabled={!form.name.trim() || act.busy} onClick={() => void act.run(async () => { const p = await api<Project>('/projects', { method: 'POST', json: form }); nav(`/projects/${p.id}/takeoff`); })}>Create and upload drawings</button></>}>
          <div className="dk-form">
            <label className="field full">Project name<input autoFocus value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} /></label>
            <label className="field">Client or general contractor<input value={form.client} onChange={(e) => setForm({ ...form, client: e.target.value })} /></label>
            <label className="field">Location<input value={form.location} onChange={(e) => setForm({ ...form, location: e.target.value })} /></label>
            <label className="field">Bid due<input type="date" value={form.bid_due} onChange={(e) => setForm({ ...form, bid_due: e.target.value })} /></label>
          </div>
        </Dialog>
      )}
    </>
  );
}
