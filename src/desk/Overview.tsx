import { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, money, type Estimate, type Project } from '../api';
import { useAsync } from '../useAsync';
import { Icon } from '../takeoff/icons';
import { PAGES } from '../stages';
import { day, desk, today, type Task } from './desk';

type State = 'done' | 'started' | 'todo';
interface Summary {
  project: Project; total: number; unread: number; tasks: Task[]; qc: { score: number };
  stages: { name: string; steps: { key: string; label: string; state: State; detail: string; tab: string }[] }[];
}
const STATE: Record<State, [label: string, badge: string]> = { done: ['Complete', 'ok'], started: ['In progress', 'warn'], todo: ['Not started', ''] };
export const daysLeft = (d: string) => Math.round((Date.parse(d) - Date.parse(today())) / 86_400_000);

/** Where one project stands, step by step, up to the point where it can be scheduled. */
export default function OverviewTab({ project }: { project: Project }) {
  const s = useAsync(() => desk<Summary>(`/projects/${project.id}/summary`), [project]);
  const est = useAsync(() => api<Estimate>(`/projects/${project.id}/estimate`), [project.id]);
  const list = useAsync(() => api<Project[]>('/projects'), [project.id]);
  const near = (list.data ?? []).filter((p) => p.id === project.id || (p.status === 'bidding' && p.bid_due)).sort((a, b) => (a.bid_due || '9').localeCompare(b.bid_due || '9')).slice(0, 5);
  const left = project.bid_due ? daysLeft(project.bid_due) : null;
  const sum = est.data?.summary;
  let n = 0;
  return (
    <>
      <div className="page-head">
        <div><h1>Overview</h1><p>Where the job stands, from the first site walk to the point where it can be scheduled.</p></div>
        <div className="page-acts"><Link className="btn" to={`/projects/${project.id}/settings`}><Icon name="gear" size={15} />Settings</Link><Link className="btn primary" to={`/projects/${project.id}/takeoff`}><Icon name="ruler" size={15} />Open takeoff</Link></div>
      </div>
      {near.length > 1 && <nav className="picker" aria-label="Projects in bidding">{near.map((p) => { const d = p.bid_due ? daysLeft(p.bid_due) : null; return <Link key={p.id} to={`/projects/${p.id}/overview`} aria-current={p.id === project.id ? 'page' : undefined} title={p.name}><b>{p.name}</b><span>{p.client || p.location || 'No client yet'}</span><span style={d !== null && d <= 7 && p.status === 'bidding' ? { color: 'var(--danger)' } : undefined}>{p.bid_due ? `Due ${day(p.bid_due)}` : 'No bid date'}</span></Link>; })}</nav>}
      {s.error && <div className="error">{s.error}</div>}
      <div className="split">
        <div className="stack">
          {!s.data && !s.error && <div className="card empty">Loading…</div>}
          {s.data?.stages.map((g, gi) => (
            <section key={g.name} className="card" style={{ overflow: 'hidden' }}>
              {gi === 0 ? <div className="hub-head"><div><h2>{project.name}</h2><div className="small muted">{[project.client, project.location].filter(Boolean).join(' · ') || 'Add the client and location in Settings'}</div></div>
                <div className="hub-due">{left === null ? <><b>No date</b><span className="small muted">Set the bid date</span></> : <><b style={left <= 7 && project.status === 'bidding' ? { color: 'var(--danger)' } : undefined}>{left < 0 ? `${-left} days ago` : left === 0 ? 'Today' : `${left} day${left === 1 ? '' : 's'}`}</b><span className="small muted">Bid due {day(project.bid_due)}</span></>}</div></div>
                : <div className="pane-head"><h2 style={{ flex: 1 }}>{g.name}</h2><span className="small muted">{g.steps.filter((x) => x.state === 'done').length} of {g.steps.length} complete</span></div>}
              <div className="hub-grid">{g.steps.map((x) => { n += 1; const [label, badge] = STATE[x.state]; return (
                <div key={x.key} className="hub-step">
                  <div><span className={`no${x.state === 'done' ? ' done' : ''}`}>{x.state === 'done' ? <Icon name="check" size={13} strokeWidth={2.4} /> : n}</span><Icon name={PAGES[x.tab].icon} size={16} /><b>{x.label}</b><span className={`badge ${badge}`}>{label}</span></div>
                  <p>{x.detail}</p><Link className="btn sm" to={`/projects/${project.id}/${x.tab}`} aria-label={`${x.state === 'todo' ? 'Start' : 'Open'} ${x.label}`}>{x.state === 'todo' ? 'Start' : 'Open'}<Icon name="chevR" size={13} /></Link>
                </div>); })}</div>
            </section>))}
        </div>
        <div className="stack">
          <section className="card"><div className="pane-head"><h2>Bid summary</h2></div><div className="card-pad">{sum ? <div className="kv"><span>Direct cost</span><span>{money(sum.direct)}</span>{sum.subtotal - sum.direct > 0.5 && <><span>Line markups</span><span>{money(sum.subtotal - sum.direct)}</span></>}<span>Overhead</span><span>{money(sum.overhead)}</span><span>Contingency</span><span>{money(sum.contingency)}</span><span>Profit</span><span>{money(sum.profit)}</span><span>Bond</span><span>{money(sum.bond)}</span><hr /><span style={{ alignSelf: 'center' }}>Bid total</span><span className="tot">{money(sum.total)}</span></div> : est.error ? <span className="muted">{est.error}</span> : <span className="muted">Loading…</span>}</div></section>
          {!!s.data?.tasks.length && <section className="card"><div className="pane-head"><h2 style={{ flex: 1 }}>To do</h2><span className="small muted">{s.data.tasks.length}</span></div>{s.data.tasks.slice(0, 6).map((t) => <Link key={t.id} className="att" to={`/projects/${project.id}/quotes?step=results`}><i className="amber" /><span><b>{t.title}</b></span></Link>)}</section>}
          <Handoff pid={project.id} />
        </div>
      </div>
    </>
  );
}

function Handoff({ pid }: { pid: number }) {
  const h = useAsync(() => desk<{ open: string[] }>(`/projects/${pid}/handoff`), [pid]);
  const [all, setAll] = useState(false);
  if (!h.data) return h.error ? <div className="error">{h.error}</div> : null;
  const { open } = h.data;
  return (
    <section className="card">
      <div className="pane-head"><h2 style={{ flex: 1 }}>Ready for the schedule?</h2><span className={`badge ${open.length ? 'warn' : 'ok'}`}>{open.length ? `${open.length} open` : 'Ready'}</span></div>
      {open.length === 0 && <div className="att"><i style={{ background: 'var(--ok)' }} /><span><b>Contracts, submittals, orders and documents are settled.</b></span></div>}
      {(all ? open : open.slice(0, 5)).map((o, i) => <div key={i} className="att"><i className="amber" /><span><b>{o}</b></span></div>)}
      <div className="card-pad" style={{ display: 'grid', gap: 10, borderTop: '1px solid var(--line-2)' }}>
        {open.length > 5 && <button className="dk-link" onClick={() => setAll(!all)}>{all ? 'Show fewer' : `Show all ${open.length}`}</button>}
        <a className="btn" href={`/api/desk/projects/${pid}/handoff.csv`}><Icon name="download" size={15} />Download schedule inputs</a>
        <span className="small muted">Work quantities, labor cost, lead times, submittal dates and deliveries. Nexus does not make the schedule itself.</span>
      </div>
    </section>
  );
}
