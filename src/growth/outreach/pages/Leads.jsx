import React, { useState } from 'react';
import { useSearchParams } from 'react-router-dom';
import { api, qs } from '../api.js';
import { useApi, useAction, Card, Modal, Drawer, Field, Empty, StatusBadge, CategoryBadge, Icon, fmt, fullName, ago, date } from '../ui.jsx';
import { CsvPicker } from './CampaignDetail.jsx';

export function Leads() {
  const [params, setParams] = useSearchParams();
  const [listId, setListId] = useState('');
  const [status, setStatus] = useState('');
  const [q, setQ] = useState('');
  const [offset, setOffset] = useState(0);
  const [checked, setChecked] = useState(new Set());
  const [modal, setModal] = useState(null);
  const lists = useApi('/lists');
  const { data, reload } = useApi(`/leads${qs({ list_id: listId, status, q, offset, limit: 50 })}`);
  const [run] = useAction();
  const openId = params.get('open');
  const refresh = () => { reload(); lists.reload(); };

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Leads & Lists</h1><p className="sub">Every contact in your workspace, de-duplicated by email.</p></div>
        <div className="spacer" />
        <a className="btn" href={`/api/outreach/leads/export.csv${qs({ list_id: listId })}`}><Icon name="download" />Export CSV</a>
        <button className="btn" onClick={() => setModal('list')}><Icon name="plus" />New list</button>
        <button className="btn" onClick={() => setModal('add')}><Icon name="plus" />Add lead</button>
        <button className="btn primary" onClick={() => setModal('import')}><Icon name="upload" />Import CSV</button>
      </div>
      <div className="row" style={{ marginBottom: 14 }}>
        <select value={listId} onChange={e => { setListId(e.target.value); setOffset(0); }} style={{ width: 220 }} aria-label="List">
          <option value="">All lists</option>{(lists.data || []).map(l => <option key={l.id} value={l.id}>{l.name} ({l.leads})</option>)}
        </select>
        <select value={status} onChange={e => { setStatus(e.target.value); setOffset(0); }} style={{ width: 160 }} aria-label="Status">
          <option value="">Any status</option>{['active', 'bounced', 'unsubscribed'].map(s => <option key={s}>{s}</option>)}
        </select>
        <input className="search" placeholder="Search name, email, company" value={q} onChange={e => { setQ(e.target.value); setOffset(0); }} />
        <div className="spacer" />
        {checked.size > 0 && <>
          <span className="small text-2">{checked.size} selected</span>
          <button className="btn sm" onClick={() => setModal('campaign')}>Add to campaign</button>
          <button className="btn sm danger" onClick={async () => { if (confirm(`Delete ${checked.size} leads?`)) { await run(() => api.post('/leads/delete', { ids: [...checked] }), 'Leads deleted'); setChecked(new Set()); refresh(); } }}>Delete</button>
        </>}
        {listId && <button className="btn sm ghost danger" onClick={async () => { if (confirm('Delete this list? Leads stay in your workspace.')) { await run(() => api.del(`/lists/${listId}`), 'List deleted'); setListId(''); lists.reload(); } }}>Delete list</button>}
      </div>
      <Card pad={false}>
        {!data ? <p className="card-body muted">Loading…</p> : !data.leads.length ? <Empty title="No leads found" action={<button className="btn primary" onClick={() => setModal('import')}>Import a CSV</button>}>Import a CSV, add leads one by one, or pull verified contacts from the Lead Finder.</Empty> : (
          <div className="table-wrap"><table>
            <thead><tr><th style={{ width: 30 }}><input type="checkbox" aria-label="Select all" checked={data.leads.every(l => checked.has(l.id))} onChange={e => setChecked(e.target.checked ? new Set(data.leads.map(l => l.id)) : new Set())} /></th>
              <th>Name</th><th>Email</th><th>Company</th><th>Title</th><th>Phone</th><th>Status</th><th>Added</th></tr></thead>
            <tbody>{data.leads.map(l => (
              <tr key={l.id} className="clickable" onClick={() => setParams({ open: l.id })}>
                <td onClick={e => e.stopPropagation()}><input type="checkbox" checked={checked.has(l.id)} onChange={() => setChecked(s => { const n = new Set(s); n.has(l.id) ? n.delete(l.id) : n.add(l.id); return n; })} /></td>
                <td style={{ fontWeight: 550 }}>{fullName(l)}</td><td className="text-2">{l.email}</td><td>{l.company}</td><td className="text-2">{l.title}</td>
                <td className="text-2 nowrap">{l.phone}</td><td><StatusBadge status={l.status} /></td><td className="small muted nowrap">{ago(l.created_at)}</td>
              </tr>))}</tbody>
          </table></div>
        )}
        {data && data.total > 50 && <div className="row card-body"><button className="btn sm" disabled={!offset} onClick={() => setOffset(o => Math.max(0, o - 50))}>Previous</button><span className="small muted">{offset + 1}-{Math.min(offset + 50, data.total)} of {fmt(data.total)}</span><button className="btn sm" disabled={offset + 50 >= data.total} onClick={() => setOffset(o => o + 50)}>Next</button></div>}
      </Card>
      {modal === 'import' && <ImportModal lists={lists.data || []} onClose={() => setModal(null)} onDone={() => { setModal(null); refresh(); }} />}
      {modal === 'add' && <AddLead lists={lists.data || []} onClose={() => setModal(null)} onDone={() => { setModal(null); refresh(); }} />}
      {modal === 'list' && <NewList onClose={() => setModal(null)} onDone={() => { setModal(null); lists.reload(); }} />}
      {modal === 'campaign' && <ToCampaign ids={[...checked]} onClose={() => setModal(null)} onDone={() => { setModal(null); setChecked(new Set()); }} />}
      {openId && <LeadDrawer id={openId} onClose={() => setParams({})} onChange={reload} />}
    </div>
  );
}

function ImportModal({ lists, onClose, onDone }) {
  const [csv, setCsv] = useState(null);
  const [target, setTarget] = useState('new');
  const [run, busy] = useAction();
  return (
    <Modal title="Import leads from CSV" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={!csv || busy} onClick={async () => {
      const r = await run(() => api.post('/leads/import', { rows: csv.records, ...(target === 'new' ? { list_name: csv.name } : target ? { list_id: target } : {}) }));
      await run(async () => r, `Imported ${r.created} new and updated ${r.updated}${r.invalid ? ` · ${r.invalid} invalid emails skipped` : ''}${r.blocked ? ` · ${r.blocked} on blocklist` : ''}`);
      onDone();
    }}>{busy ? 'Importing…' : 'Import'}</button></>}>
      <CsvPicker parsed={csv} onParsed={setCsv} />
      <Field label="Add to list"><select value={target} onChange={e => setTarget(e.target.value)}><option value="new">New list named after the file</option><option value="">No list</option>{lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
    </Modal>
  );
}

function AddLead({ lists, onClose, onDone }) {
  const [f, setF] = useState({ email: '', first_name: '', last_name: '', company: '', title: '', phone: '', website: '', list_id: '' });
  const [run, busy] = useAction();
  const set = k => e => setF({ ...f, [k]: e.target.value });
  return (
    <Modal title="Add lead" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.email} onClick={async () => { await run(() => api.post('/leads', { ...f, list_id: f.list_id || null }), 'Lead added'); onDone(); }}>Add</button></>}>
      <Field label="Email"><input type="email" value={f.email} onChange={set('email')} autoFocus /></Field>
      <div className="grid g2"><Field label="First name"><input value={f.first_name} onChange={set('first_name')} /></Field><Field label="Last name"><input value={f.last_name} onChange={set('last_name')} /></Field></div>
      <div className="grid g2"><Field label="Company"><input value={f.company} onChange={set('company')} /></Field><Field label="Title"><input value={f.title} onChange={set('title')} /></Field></div>
      <div className="grid g2"><Field label="Phone"><input value={f.phone} onChange={set('phone')} /></Field><Field label="Website"><input value={f.website} onChange={set('website')} /></Field></div>
      <Field label="List"><select value={f.list_id} onChange={set('list_id')}><option value="">No list</option>{lists.map(l => <option key={l.id} value={l.id}>{l.name}</option>)}</select></Field>
    </Modal>
  );
}

function NewList({ onClose, onDone }) {
  const [name, setName] = useState('');
  const [run, busy] = useAction();
  return (
    <Modal title="New lead list" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !name} onClick={async () => { await run(() => api.post('/lists', { name }), 'List created'); onDone(); }}>Create</button></>}>
      <Field label="List name"><input autoFocus value={name} onChange={e => setName(e.target.value)} /></Field>
    </Modal>
  );
}

export function ToCampaign({ ids, onClose, onDone }) {
  const { data } = useApi('/campaigns');
  const [cid, setCid] = useState('');
  const [run, busy] = useAction();
  return (
    <Modal title={`Add ${ids.length} leads to a campaign`} onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !cid} onClick={async () => {
      const r = await run(() => api.post(`/campaigns/${cid}/leads`, { lead_ids: ids }));
      await run(async () => r, `${r.added} added${r.skipped ? `, ${r.skipped} skipped` : ''}`); onDone();
    }}>Add</button></>}>
      <Field label="Campaign"><select value={cid} onChange={e => setCid(e.target.value)}><option value="">Choose…</option>{(data || []).filter(c => c.status !== 'completed').map(c => <option key={c.id} value={c.id}>{c.name} ({c.status})</option>)}</select></Field>
    </Modal>
  );
}

const EVENT_LABEL = { sent: 'Email sent', open: 'Opened', click: 'Clicked a link', reply: 'Replied', bounce: 'Bounced', unsubscribe: 'Unsubscribed', manual_reply: 'You replied', 'call.completed': 'Call' };

function LeadDrawer({ id, onClose, onChange }) {
  const { data, reload } = useApi(`/leads/${id}`);
  const [edit, setEdit] = useState(null);
  const [note, setNote] = useState('');
  const [task, setTask] = useState({ title: '', due_at: '' });
  const [run, busy] = useAction();
  if (!data) return <Drawer title="Lead" onClose={onClose}><p className="muted">Loading…</p></Drawer>;
  const l = data.lead;
  const save = async () => { await run(() => api.patch(`/leads/${id}`, edit), 'Lead saved'); setEdit(null); reload(); onChange(); };
  return (
    <Drawer title={fullName(l)} onClose={onClose} actions={!edit && <button className="btn sm" onClick={() => setEdit({ first_name: l.first_name || '', last_name: l.last_name || '', company: l.company || '', title: l.title || '', phone: l.phone || '', website: l.website || '', linkedin: l.linkedin || '', location: l.location || '' })}>Edit</button>}>
      {edit ? (
        <div className="col">
          {Object.keys(edit).map(k => <Field key={k} label={k.replace('_', ' ')}><input value={edit[k]} onChange={e => setEdit({ ...edit, [k]: e.target.value })} /></Field>)}
          <div className="row"><button className="btn primary" disabled={busy} onClick={save}>Save</button><button className="btn" onClick={() => setEdit(null)}>Cancel</button></div>
        </div>
      ) : (
        <div className="col small">
          <div className="row"><StatusBadge status={l.status} />{data.deal && <span className="badge brand">CRM: {data.deal.stage}</span>}</div>
          <div><b>{l.email}</b></div>
          <div className="text-2">{[l.title, l.company].filter(Boolean).join(' at ')}</div>
          {l.phone && <div>Phone: {l.phone}</div>}
          {l.website && <div>Website: {l.website}</div>}
          {l.location && <div>Location: {l.location}</div>}
          {Object.keys(l.custom).length > 0 && <div className="chips">{Object.entries(l.custom).map(([k, v]) => <span key={k} className="badge">{k}: {String(v)}</span>)}</div>}
          {l.status === 'active' && <div><button className="btn sm danger" onClick={async () => { await run(() => api.patch(`/leads/${id}`, { status: 'unsubscribed' }), 'Unsubscribed and added to blocklist'); reload(); onChange(); }}>Unsubscribe</button></div>}
        </div>
      )}
      <h3>Campaigns</h3>
      {data.campaigns.length ? data.campaigns.map(c => <div key={c.id} className="row small"><span>{c.name}</span><div className="spacer" /><StatusBadge status={c.status} /><span className="muted">step {c.current_step}</span></div>) : <p className="small muted">Not in any campaign.</p>}
      <h3>Conversation</h3>
      {data.messages.length ? data.messages.map(m => (
        <div key={m.id} className={`msg ${m.direction}`}><div className="row small"><b>{m.direction === 'in' ? 'Lead' : 'You'}</b><span className="muted">{date(m.sent_at)}</span><div className="spacer" /><CategoryBadge category={m.category} /></div>
          <div className="small" style={{ fontWeight: 600, marginTop: 4 }}>{m.subject}</div><div className="msg-body small">{m.body_text?.slice(0, 600)}</div></div>
      )) : <p className="small muted">No emails yet.</p>}
      <h3>Tasks</h3>
      <div className="row" style={{ flexWrap: 'nowrap' }}><input placeholder="Follow-up task" value={task.title} onChange={e => setTask({ ...task, title: e.target.value })} /><input type="datetime-local" value={task.due_at} onChange={e => setTask({ ...task, due_at: e.target.value })} style={{ width: 200 }} />
        <button className="btn" disabled={!task.title} onClick={async () => { await run(() => api.post('/tasks', { lead_id: Number(id), title: task.title, due_at: task.due_at ? new Date(task.due_at).toISOString() : null })); setTask({ title: '', due_at: '' }); reload(); }}>Add</button></div>
      {data.tasks.map(t => <label key={t.id} className="check small"><input type="checkbox" checked={Boolean(t.done)} onChange={async e => { await api.patch(`/tasks/${t.id}`, { done: e.target.checked }); reload(); }} /><span style={{ textDecoration: t.done ? 'line-through' : 'none' }}>{t.title}</span>{t.due_at && <span className="muted">due {date(t.due_at)}</span>}</label>)}
      <h3>Notes</h3>
      <div className="row" style={{ flexWrap: 'nowrap' }}><input placeholder="Add a note" value={note} onChange={e => setNote(e.target.value)} /><button className="btn" disabled={!note.trim()} onClick={async () => { await run(() => api.post(`/leads/${id}/notes`, { body: note })); setNote(''); reload(); }}>Save</button></div>
      {data.notes.map(n => <div key={n.id} className="small"><b>{n.author || 'Team'}</b> <span className="muted">{ago(n.created_at)}</span><div>{n.body}</div></div>)}
      <h3>Activity</h3>
      {data.events.map((e, i) => <div key={i} className="row small"><span>{EVENT_LABEL[e.type] || e.type}{e.meta?.step ? ` (step ${e.meta.step})` : ''}{e.meta?.category ? ` · ${e.meta.category.replace(/_/g, ' ')}` : ''}</span><div className="spacer" /><span className="muted">{ago(e.created_at)}</span></div>)}
      {data.calls.length > 0 && <><h3>Calls</h3>{data.calls.map(c => <div key={c.id} className="row small"><span>{c.disposition || c.status}</span><span className="muted">{c.duration}s</span><div className="spacer" /><span className="muted">{ago(c.created_at)}</span></div>)}</>}
    </Drawer>
  );
}
