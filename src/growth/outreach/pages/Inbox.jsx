import React, { useEffect, useState } from 'react';
import { Link } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApi, useAction, CategoryBadge, CATEGORY_META, Icon, Empty, fullName, ago, date } from '../ui.jsx';
import { useSession } from '../session.jsx';

const VIEWS = [['inbox', 'All replies'], ['unread', 'Unread'], ['mine', 'Assigned to me'], ['snoozed', 'Snoozed'], ['archived', 'Archived']];

export function Inbox() {
  const [view, setView] = useState('inbox');
  const [category, setCategory] = useState('');
  const [campaign, setCampaign] = useState('');
  const [mailbox, setMailbox] = useState('');
  const [q, setQ] = useState('');
  const [selected, setSelected] = useState(null);
  const [checked, setChecked] = useState(new Set());
  const { data, reload } = useApi(`/inbox${qs({ view, category, campaign_id: campaign, mailbox_id: mailbox, q, limit: 100 })}`);
  const campaigns = useApi('/campaigns');
  const boxes = useApi('/mailboxes');
  const [run] = useAction();
  const session = useSession();

  useEffect(() => { const t = setInterval(reload, 20_000); return () => clearInterval(t); }, [reload]);

  const bulk = async (action, value) => {
    await run(() => api.post('/inbox/actions', { lead_ids: [...checked], action, value }), 'Updated');
    setChecked(new Set()); reload(); session.refresh();
  };

  return (
    <div className="inbox">
      <div className="inbox-filters">
        {VIEWS.map(([k, label]) => <button key={k} className={view === k && !category ? 'active' : ''} onClick={() => { setView(k); setCategory(''); }}>{label}{k === 'unread' && data ? <span className="n">{data.unread}</span> : null}</button>)}
        <div className="nav-section">Lead intent</div>
        {Object.entries(CATEGORY_META).map(([k, m]) => <button key={k} className={category === k ? 'active' : ''} onClick={() => { setCategory(k); setView('inbox'); }}>{m.label}<span className="n">{data?.counts?.[k] || ''}</span></button>)}
        <div className="nav-section">Filters</div>
        <div className="col" style={{ padding: '0 4px', gap: 8 }}>
          <select value={campaign} onChange={e => setCampaign(e.target.value)} aria-label="Campaign"><option value="">All campaigns</option>{(campaigns.data || []).map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select>
          <select value={mailbox} onChange={e => setMailbox(e.target.value)} aria-label="Mailbox"><option value="">All mailboxes</option>{(boxes.data || []).map(b => <option key={b.id} value={b.id}>{b.email}</option>)}</select>
        </div>
      </div>

      <div className="inbox-list">
        <div style={{ padding: 10, borderBottom: '1px solid var(--border)', position: 'sticky', top: 0, background: 'var(--ol-solid)', zIndex: 1 }} className="col">
          <input placeholder="Search replies, leads, companies" value={q} onChange={e => setQ(e.target.value)} />
          {checked.size > 0 && (
            <div className="row" style={{ gap: 6 }}>
              <span className="small text-2">{checked.size} selected</span>
              <select onChange={e => e.target.value && bulk('category', e.target.value)} defaultValue="" style={{ width: 130, minHeight: 28, padding: '2px 6px' }}><option value="">Categorise…</option>{Object.entries(CATEGORY_META).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}</select>
              <button className="btn sm" onClick={() => bulk('read', true)}>Read</button>
              <button className="btn sm" onClick={() => bulk('archive', view !== 'archived')}>{view === 'archived' ? 'Unarchive' : 'Archive'}</button>
              <button className="btn sm" onClick={() => bulk('assign', session.user.id)}>Assign to me</button>
            </div>
          )}
        </div>
        {!data ? <p className="muted" style={{ padding: 16 }}>Loading…</p> : !data.threads.length ? <Empty title="Nothing here">Replies from every campaign and mailbox land in this inbox.</Empty> :
          data.threads.map(t => (
            <div key={t.lead_id} className={`thread-item ${selected === t.lead_id ? 'active' : ''} ${t.is_read ? '' : 'unread'}`} onClick={() => setSelected(t.lead_id)}>
              <input type="checkbox" checked={checked.has(t.lead_id)} onClick={e => e.stopPropagation()} onChange={() => setChecked(s => { const n = new Set(s); n.has(t.lead_id) ? n.delete(t.lead_id) : n.add(t.lead_id); return n; })} />
              <div style={{ minWidth: 0, flex: 1 }}>
                <div className="row" style={{ gap: 6, flexWrap: 'nowrap' }}>
                  {!t.is_read && <i className="dot" style={{ background: 'var(--brand)' }} />}
                  <span className="who ellipsis">{fullName(t)}</span><span className="small muted ellipsis">{t.company}</span>
                  <div className="spacer" /><span className="small muted nowrap">{ago(t.sent_at)}</span>
                </div>
                <div className="small ellipsis" style={{ margin: '3px 0' }}>{t.subject}</div>
                <div className="small muted ellipsis">{t.snippet}</div>
                <div className="row" style={{ gap: 6, marginTop: 6 }}><CategoryBadge category={t.category} /><span className="small muted ellipsis">{t.campaign_name}</span></div>
              </div>
            </div>
          ))}
      </div>

      <div className="thread-view">
        {selected ? <Thread leadId={selected} onChange={() => { reload(); session.refresh(); }} /> : <Empty title="Select a conversation">Reply, categorise, assign, snooze or push the lead to your CRM.</Empty>}
      </div>
    </div>
  );
}

function Thread({ leadId, onChange }) {
  const { data, reload } = useApi(`/inbox/thread/${leadId}`);
  const boxes = useApi('/mailboxes');
  const [reply, setReply] = useState('');
  const [note, setNote] = useState('');
  const [mailboxId, setMailboxId] = useState('');
  const [run, busy] = useAction();
  const session = useSession();
  useEffect(() => { setReply(''); setMailboxId(''); }, [leadId]);
  useEffect(() => { if (data) onChange(); }, [data?.lead?.id]);
  if (!data) return <p className="muted" style={{ padding: 20 }}>Loading…</p>;
  const { lead, messages } = data;
  const latestIn = [...messages].reverse().find(m => m.direction === 'in');
  const act = async (action, value, msg) => { await run(() => api.post('/inbox/actions', { lead_ids: [lead.id], action, value }), msg); reload(); onChange(); };
  const snooze = days => act('snooze', new Date(Date.now() + days * 86_400_000).toISOString(), `Snoozed for ${days} day${days > 1 ? 's' : ''}`);
  const lastMailbox = [...messages].reverse().find(m => m.mailbox_id)?.mailbox_id;

  return (
    <>
      <div className="card-head" style={{ background: 'var(--ol-solid)', position: 'sticky', top: 0, zIndex: 1, flexWrap: 'wrap' }}>
        <div style={{ minWidth: 0 }}>
          <h3 className="ellipsis">{fullName(lead)} <span className="muted small" style={{ fontWeight: 400 }}>{lead.email}</span></h3>
          <div className="small text-2">{[lead.title, lead.company, lead.location].filter(Boolean).join(' · ')}</div>
        </div>
        <div className="spacer" />
        <select value={latestIn?.category || ''} onChange={e => act('category', e.target.value, 'Category updated')} style={{ width: 160 }} aria-label="Category">
          {Object.entries(CATEGORY_META).map(([k, m]) => <option key={k} value={k}>{m.label}</option>)}
        </select>
        <select value={latestIn?.assigned_to || ''} onChange={e => act('assign', e.target.value ? Number(e.target.value) : null, 'Assignment updated')} style={{ width: 150 }} aria-label="Assignee">
          <option value="">Unassigned</option>{data.members.map(m => <option key={m.id} value={m.id}>{m.name || m.email}</option>)}
        </select>
        <button className="btn sm" onClick={() => snooze(1)} title="Snooze 1 day"><Icon name="clock" />1d</button>
        <button className="btn sm" onClick={() => snooze(7)} title="Snooze 1 week">7d</button>
        <button className="btn sm" onClick={() => act('archive', !latestIn?.is_archived, latestIn?.is_archived ? 'Moved to inbox' : 'Archived')}><Icon name="archive" /></button>
        {!data.deal && <button className="btn sm" onClick={async () => { await run(() => api.post('/crm/deals', { lead_id: lead.id }), 'Added to CRM pipeline'); reload(); }}><Icon name="kanban" />Add to CRM</button>}
        <button className="btn sm ghost danger" onClick={() => confirm('Unsubscribe this lead and stop all sequences?') && act('unsubscribe', true, 'Lead unsubscribed')}>Unsubscribe</button>
      </div>
      <div className="col" style={{ padding: 18, gap: 12 }}>
        {messages.map(m => (
          <div key={m.id} className={`msg ${m.direction}`}>
            <div className="row small" style={{ gap: 6 }}>
              <b>{m.direction === 'in' ? fullName(lead) : m.mailbox_email || m.from_addr}</b>
              <span className="muted">→ {m.direction === 'in' ? m.mailbox_email : lead.email}</span>
              <div className="spacer" />
              {m.direction === 'out' && m.opened_at && <span className="badge">Opened</span>}
              {m.direction === 'out' && m.clicked_at && <span className="badge">Clicked</span>}
              {m.direction === 'in' && <CategoryBadge category={m.category} />}
              <span className="muted">{date(m.sent_at)}</span>
            </div>
            <div className="small" style={{ fontWeight: 600, marginTop: 6 }}>{m.subject}</div>
            <div className="msg-body">{m.body_text}</div>
          </div>
        ))}
        <div className="card" style={{ padding: 14 }}>
          <div className="col">
            <textarea rows={5} placeholder="Write a reply…" value={reply} onChange={e => setReply(e.target.value)} />
            <div className="row">
              <select value={mailboxId || lastMailbox || ''} onChange={e => setMailboxId(e.target.value)} style={{ width: 240 }} aria-label="Reply from">
                {(boxes.data || []).map(b => <option key={b.id} value={b.id}>From {b.email}</option>)}
              </select>
              <button className="btn" disabled={busy} onClick={async () => { const r = await run(() => api.post('/ai/reply', { lead_id: lead.id })); setReply(r.body); }}><Icon name="sparkle" />{session.features.ai ? 'AI draft' : 'Suggest reply'}</button>
              <div className="spacer" />
              <button className="btn primary" disabled={busy || !reply.trim()} onClick={async () => { await run(() => api.post(`/inbox/thread/${lead.id}/reply`, { body: reply, mailbox_id: mailboxId || lastMailbox }), 'Reply sent'); setReply(''); reload(); }}><Icon name="send" />Send reply</button>
            </div>
          </div>
        </div>
        <div className="card" style={{ padding: 14 }}>
          <h3 style={{ marginBottom: 10 }}>Notes</h3>
          <div className="row" style={{ flexWrap: 'nowrap' }}>
            <input placeholder="Add an internal note" value={note} onChange={e => setNote(e.target.value)} onKeyDown={async e => { if (e.key === 'Enter' && note.trim()) { await run(() => api.post(`/leads/${lead.id}/notes`, { body: note })); setNote(''); reload(); } }} />
          </div>
          <div className="col" style={{ marginTop: 10, gap: 8 }}>{data.notes.map(n => <div key={n.id} className="small"><b>{n.author || 'Team'}</b> <span className="muted">{ago(n.created_at)}</span><div>{n.body}</div></div>)}</div>
          <div className="small" style={{ marginTop: 10 }}><Link to={`/leads?open=${lead.id}`}>Open full lead profile</Link></div>
        </div>
      </div>
    </>
  );
}
