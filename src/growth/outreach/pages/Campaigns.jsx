import React, { useEffect, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { api } from '../api.js';
import { useApi, useAction, Card, Empty, Modal, Field, StatusBadge, fmt, pct, Icon, ago } from '../ui.jsx';

export function Campaigns() {
  const { data, reload } = useApi('/campaigns');
  const clients = useApi('/clients');
  const [creating, setCreating] = useState(false);
  const [filter, setFilter] = useState('all');
  const [q, setQ] = useState('');
  const nav = useNavigate();
  const [run, busy] = useAction();
  const [quotes, setQuotes] = useState({ campaigns: [], projects: [] });
  useEffect(() => { fetch('/api/desk/growth/quote-campaigns').then(r => (r.ok ? r.json() : null)).then(d => d && setQuotes(d)).catch(() => {}); }, []);
  const asks = quotes.campaigns.filter(c => (filter === 'all' || c.status === filter) && c.project.toLowerCase().includes(q.toLowerCase()));

  const create = async form => {
    const c = await run(() => api.post('/campaigns', form));
    nav(`/campaigns/${c.id}?tab=sequence`);
  };
  const rows = (data || []).filter(c => (filter === 'all' || c.status === filter) && c.name.toLowerCase().includes(q.toLowerCase()));

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Campaigns</h1><p className="sub">Every email campaign: quote requests to suppliers, and emails to new customers.</p></div>
        <div className="spacer" />
        <button className="btn primary" onClick={() => setCreating(true)}><Icon name="plus" />New campaign</button>
      </div>
      <div className="row" style={{ marginBottom: 14 }}>
        <div className="seg">{['all', 'active', 'paused', 'draft', 'completed'].map(s => <button key={s} className={filter === s ? 'active' : ''} onClick={() => setFilter(s)}>{s[0].toUpperCase() + s.slice(1)}</button>)}</div>
        <input className="search" placeholder="Search campaigns" value={q} onChange={e => setQ(e.target.value)} />
      </div>
      <Card pad={false}>
        {!data ? <p className="card-body muted">Loading…</p> : !rows.length ? (
          <Empty title="No campaigns here" action={<button className="btn primary" onClick={() => setCreating(true)}>Create campaign</button>}>Create a campaign, add leads and mailboxes, then launch.</Empty>
        ) : (
          <div className="table-wrap"><table>
            <thead><tr><th>Campaign</th><th>Status</th><th className="right">Leads</th><th className="right">Sent</th><th className="right">Opened</th><th className="right">Replied</th><th className="right">Positive</th><th className="right">Bounced</th><th></th></tr></thead>
            <tbody>{rows.map(c => (
              <tr key={c.id} className="clickable" onClick={() => nav(`/campaigns/${c.id}`)}>
                <td><div style={{ fontWeight: 600 }}>{c.name}</div><div className="small muted">{c.client_name ? `${c.client_name} · ` : ''}{c.steps} steps · {c.mailboxes} mailboxes · created {ago(c.created_at)}</div></td>
                <td><StatusBadge status={c.status} /></td>
                <td className="right num">{fmt(c.stats.leads)}</td>
                <td className="right num">{fmt(c.stats.sent)}</td>
                <td className="right num">{pct(c.stats.open_rate)}</td>
                <td className="right num">{pct(c.stats.reply_rate)}</td>
                <td className="right num">{fmt(c.stats.positive)}</td>
                <td className="right num">{pct(c.stats.bounce_rate)}</td>
                <td className="right" onClick={e => e.stopPropagation()}>
                  <button className="btn sm ghost" disabled={busy} title="Duplicate" onClick={async () => { await run(() => api.post(`/campaigns/${c.id}/duplicate`), 'Campaign duplicated'); reload(); }}><Icon name="copy" /></button>
                </td>
              </tr>
            ))}</tbody>
          </table></div>
        )}
      </Card>
      <div style={{ height: 16 }} /><Card title="Quote requests" pad={false}>
        {!asks.length ? <p className="card-body muted">{quotes.campaigns.length ? 'Nothing matches.' : 'None yet. Choose New campaign and then a project to ask suppliers for prices.'}</p> : (
          <div className="table-wrap"><table>
            <thead><tr><th>Project</th><th>Status</th><th className="right">Suppliers</th><th className="right">Sent</th><th className="right">Answered</th><th className="right">Quotes</th></tr></thead>
            <tbody>{asks.map(c => (
              <tr key={c.id} className="clickable" onClick={() => nav(`/projects/${c.project_id}/quotes`)}>
                <td><div style={{ fontWeight: 600 }}>{c.project}</div><div className="small muted">{c.packages} material packages{c.due ? ` · bid date ${c.due}` : ''}</div></td>
                <td><StatusBadge status={c.status} /></td><td className="right num">{fmt(c.suppliers)}</td><td className="right num">{fmt(c.sent)}</td><td className="right num">{fmt(c.answered)}</td><td className="right num">{fmt(c.quotes)}</td>
              </tr>))}</tbody>
          </table></div>)}
      </Card>
      {creating && <NewCampaign projects={quotes.projects} onAsk={id => nav(`/projects/${id}/quotes`)} clients={clients.data || []} onClose={() => setCreating(false)} onCreate={create} busy={busy} />}
    </div>
  );
}

function NewCampaign({ clients, projects, onAsk, onClose, onCreate, busy }) {
  const [ask, setAsk] = useState('');
  const [form, setForm] = useState({ name: '', client_id: '', timezone: Intl.DateTimeFormat().resolvedOptions().timeZone });
  return (
    <Modal title="New campaign" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !form.name} onClick={() => onCreate(form)}>Create</button></>}>
      {projects.length > 0 && <><Field label="Ask suppliers for prices on a project"><div className="row"><select value={ask} onChange={e => setAsk(e.target.value)} style={{ flex: 1 }}><option value="">Choose a project</option>{projects.map(p => <option key={p.id} value={p.id}>{p.name}</option>)}</select><button className="btn" disabled={!ask} onClick={() => onAsk(ask)}>Open quote request</button></div></Field><p className="small muted">Or write to new customers:</p></>}
      <Field label="Campaign name"><input autoFocus value={form.name} onChange={e => setForm({ ...form, name: e.target.value })} placeholder="e.g. Property managers, Nashville" /></Field>
      {clients.length > 0 && <Field label="Client (optional)"><select value={form.client_id} onChange={e => setForm({ ...form, client_id: e.target.value })}><option value="">No client</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
    </Modal>
  );
}
