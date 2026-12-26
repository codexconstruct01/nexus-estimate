import React, { useEffect, useMemo, useRef, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, qs } from '../api.js';
import { parseCsv } from '../csv.js';
import { useApi, useAction, Card, Stat, Tabs, Field, Toggle, Modal, Empty, StatusBadge, CategoryBadge, HealthMeter, Icon, fmt, pct, fullName, ago } from '../ui.jsx';
import { LineChart, fillDays, SERIES } from '../charts.jsx';
import { useSession } from '../session.jsx';

export function CampaignDetail() {
  const { id } = useParams();
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') || 'analytics';
  const { data: c, reload, setData } = useApi(`/campaigns/${id}`);
  const [run, busy] = useAction();
  const nav = useNavigate();
  if (!c) return <div className="page"><p className="muted">Loading…</p></div>;

  const setStatus = async status => { await run(() => api.post(`/campaigns/${id}/status`, { status }), status === 'active' ? 'Campaign launched' : 'Campaign paused'); reload(); };
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <div className="small"><Link to="/campaigns">Campaigns</Link> /</div>
          <div className="row" style={{ gap: 10, marginTop: 4 }}><h1>{c.name}</h1><StatusBadge status={c.status} /></div>
        </div>
        <div className="spacer" />
        {c.status === 'active'
          ? <button className="btn" disabled={busy} onClick={() => setStatus('paused')}><Icon name="pause" />Pause</button>
          : <button className="btn primary" disabled={busy} onClick={() => setStatus('active')}><Icon name="play" />{c.status === 'draft' ? 'Launch campaign' : 'Resume'}</button>}
      </div>
      <Tabs value={tab} onChange={t => setParams({ tab: t })} tabs={[['analytics', 'Analytics'], ['leads', `Leads (${fmt(c.stats.leads)})`], ['sequence', 'Sequence'], ['schedule', 'Schedule'], ['options', 'Mailboxes & options']]} />
      {tab === 'analytics' && <Analytics id={id} />}
      {tab === 'leads' && <CampaignLeads id={id} onChange={reload} />}
      {tab === 'sequence' && <Sequence campaign={c} onSaved={steps => setData(d => ({ ...d, steps }))} />}
      {tab === 'schedule' && <Schedule campaign={c} onSaved={reload} />}
      {tab === 'options' && <Options campaign={c} onSaved={reload} onDeleted={() => nav('/campaigns')} />}
    </div>
  );
}

function Analytics({ id }) {
  const { data } = useApi(`/campaigns/${id}/analytics`);
  if (!data) return <p className="muted">Loading…</p>;
  const s = data.stats;
  return (
    <div className="col" style={{ gap: 16 }}>
      <div className="grid g6">
        <Stat label="Leads contacted" value={fmt(s.contacted)} hint={`of ${fmt(s.leads)} · ${fmt(s.in_progress)} in sequence`} />
        <Stat label="Emails sent" value={fmt(s.sent)} />
        <Stat label="Opened" value={pct(s.open_rate)} hint={`${fmt(s.opened)} leads`} />
        <Stat label="Replied" value={pct(s.reply_rate)} hint={`${fmt(s.replied)} leads`} />
        <Stat label="Positive" value={pct(s.positive_rate)} hint={`${fmt(s.positive)} leads`} />
        <Stat label="Bounced" value={pct(s.bounce_rate)} hint={`${fmt(s.bounced)} · ${fmt(s.unsubscribed)} unsubscribed`} />
      </div>
      <Card title="Last 30 days">
        <LineChart data={fillDays(data.daily, 30, ['sent', 'opened', 'replied'])} series={[{ key: 'sent', label: 'Sent', color: SERIES.s1 }, { key: 'opened', label: 'Opened', color: SERIES.s2 }, { key: 'replied', label: 'Replied', color: SERIES.s3 }]} />
      </Card>
      <Card title="Step & variant performance (A/B test)" pad={false}>
        <div className="table-wrap"><table>
          <thead><tr><th>Step</th><th>Variant</th><th>Subject</th><th className="right">Sent</th><th className="right">Open rate</th><th className="right">Click rate</th><th className="right">Reply rate</th></tr></thead>
          <tbody>{data.steps.flatMap(st => st.variants.map((v, j) => {
            const r = n => (v.sent ? pct((n / v.sent) * 100) : '-');
            const best = st.variants.length > 1 && v.sent > 0 && v.replied === Math.max(...st.variants.map(x => x.replied)) && v.replied > 0;
            return <tr key={`${st.step}-${j}`}><td>{j === 0 ? `Step ${st.step}${st.step > 1 ? ` (+${st.delay_days}d)` : ''}` : ''}</td>
              <td><span className="badge">{v.label}</span>{best && <span className="badge good" style={{ marginLeft: 6 }}>Leading</span>}</td>
              <td className="ellipsis" style={{ maxWidth: 320 }}>{v.subject || <span className="muted">(same thread)</span>}</td>
              <td className="right num">{fmt(v.sent)}</td><td className="right num">{r(v.opened)}</td><td className="right num">{r(v.clicked)}</td><td className="right num">{r(v.replied)}</td></tr>;
          }))}</tbody>
        </table></div>
      </Card>
      <div className="grid g2">
        <Card title="Replies by intent">
          {data.categories.length ? <div className="col">{data.categories.map(c => <div key={c.category} className="row" style={{ justifyContent: 'space-between' }}><CategoryBadge category={c.category} /><span className="num">{c.n}</span></div>)}</div> : <p className="muted small">No replies yet.</p>}
        </Card>
        <Card title="Sending mailboxes" pad={false}>
          <div className="table-wrap"><table><thead><tr><th>Mailbox</th><th className="right">Sent</th><th className="right">Opened</th></tr></thead>
            <tbody>{data.mailboxes.map(m => <tr key={m.email}><td>{m.email}</td><td className="right num">{m.sent}</td><td className="right num">{m.sent ? pct((m.opened / m.sent) * 100) : '-'}</td></tr>)}</tbody></table></div>
        </Card>
      </div>
    </div>
  );
}

function CampaignLeads({ id, onChange }) {
  const [status, setStatus] = useState('');
  const [offset, setOffset] = useState(0);
  const { data, reload } = useApi(`/campaigns/${id}/leads${qs({ status, offset, limit: 50 })}`);
  const [adding, setAdding] = useState(false);
  const [run] = useAction();
  return (
    <Card pad={false} title={`${fmt(data?.total ?? 0)} leads`} actions={<>
      <select value={status} onChange={e => { setStatus(e.target.value); setOffset(0); }} style={{ width: 160 }}>
        <option value="">All statuses</option>{['queued', 'in_progress', 'completed', 'replied', 'bounced', 'unsubscribed', 'stopped'].map(s => <option key={s} value={s}>{s.replace('_', ' ')}</option>)}
      </select>
      <button className="btn primary" onClick={() => setAdding(true)}><Icon name="plus" />Add leads</button></>}>
      {!data ? <p className="card-body muted">Loading…</p> : !data.leads.length ? <Empty title="No leads in this campaign">Add a lead list or upload a CSV.</Empty> : (
        <div className="table-wrap"><table>
          <thead><tr><th>Lead</th><th>Company</th><th>Status</th><th>Step</th><th>Next send</th><th>Mailbox</th><th>Reply</th><th></th></tr></thead>
          <tbody>{data.leads.map(l => (
            <tr key={l.id}>
              <td><div style={{ fontWeight: 550 }}>{fullName(l)}</div><div className="small muted">{l.email}</div></td>
              <td>{l.company}</td><td><StatusBadge status={l.status} /></td><td className="num">{l.current_step}</td>
              <td className="small text-2">{l.status === 'in_progress' || l.status === 'queued' ? (l.next_send_at ? ago(l.next_send_at) : 'next window') : '-'}</td>
              <td className="small text-2">{l.mailbox_email || '-'}</td><td><CategoryBadge category={l.reply_category} /></td>
              <td><button className="btn sm ghost" title="Remove from campaign" onClick={async () => { await run(() => api.post(`/campaigns/${id}/leads/remove`, { lead_ids: [l.lead_id] })); reload(); onChange(); }}><Icon name="x" /></button></td>
            </tr>))}</tbody>
        </table></div>
      )}
      {data && data.total > 50 && <div className="row card-body"><button className="btn sm" disabled={!offset} onClick={() => setOffset(o => Math.max(0, o - 50))}>Previous</button><span className="small muted">{offset + 1}-{Math.min(offset + 50, data.total)} of {data.total}</span><button className="btn sm" disabled={offset + 50 >= data.total} onClick={() => setOffset(o => o + 50)}>Next</button></div>}
      {adding && <AddLeads id={id} onClose={() => setAdding(false)} onDone={() => { setAdding(false); reload(); onChange(); }} />}
    </Card>
  );
}

function AddLeads({ id, onClose, onDone }) {
  const { data: lists } = useApi('/lists');
  const [mode, setMode] = useState('list');
  const [listId, setListId] = useState('');
  const [csv, setCsv] = useState(null);
  const [allowDup, setAllowDup] = useState(false);
  const [run, busy] = useAction();
  const submit = async () => {
    if (mode === 'list') {
      const r = await run(() => api.post(`/campaigns/${id}/leads`, { list_id: listId, allow_duplicates: allowDup }));
      await run(async () => r, `${r.added} leads added${r.skipped ? `, ${r.skipped} skipped (inactive or already in another active campaign)` : ''}`);
    } else {
      const r = await run(() => api.post('/leads/import', { rows: csv.records, campaign_id: id, list_name: csv.name }));
      await run(async () => r, `Imported ${r.created} new, ${r.updated} updated${r.invalid ? `, ${r.invalid} invalid` : ''}${r.blocked ? `, ${r.blocked} blocked` : ''}`);
    }
    onDone();
  };
  return (
    <Modal title="Add leads to campaign" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn primary" disabled={busy || (mode === 'list' ? !listId : !csv)} onClick={submit}>Add leads</button></>}>
      <div className="seg"><button className={mode === 'list' ? 'active' : ''} onClick={() => setMode('list')}>From a list</button><button className={mode === 'csv' ? 'active' : ''} onClick={() => setMode('csv')}>Upload CSV</button></div>
      {mode === 'list' ? <>
        <Field label="Lead list"><select value={listId} onChange={e => setListId(e.target.value)}><option value="">Choose a list…</option>{(lists || []).map(l => <option key={l.id} value={l.id}>{l.name} ({l.leads})</option>)}</select></Field>
        <Toggle checked={allowDup} onChange={setAllowDup} label="Include leads already active in other campaigns" />
      </> : <CsvPicker onParsed={setCsv} parsed={csv} />}
    </Modal>
  );
}

export function CsvPicker({ onParsed, parsed }) {
  const onFile = async e => {
    const file = e.target.files[0];
    if (!file) return;
    const { headers, records } = parseCsv(await file.text());
    onParsed({ name: file.name.replace(/\.csv$/i, ''), headers, records });
  };
  return (
    <div className="col">
      <Field label="CSV file" help="Needs an email column. first_name, last_name, company, title, website, phone… map automatically; any other column becomes a custom merge tag."><input type="file" accept=".csv,text/csv" onChange={onFile} /></Field>
      {parsed && <div className="alert">{parsed.records.length} rows · columns: {parsed.headers.join(', ')}</div>}
    </div>
  );
}

// ---------------- Sequence editor ----------------
const VARS = ['first_name', 'last_name', 'company', 'title', 'website', 'location', 'sender_name'];
const newVariant = () => ({ id: Math.random().toString(16).slice(2, 10), subject: '', body: '', weight: 1, enabled: true });

function Sequence({ campaign, onSaved }) {
  const [steps, setSteps] = useState(() => campaign.steps.map(s => ({ ...s, variants: s.variants.length ? s.variants : [newVariant()] })));
  const [active, setActive] = useState(() => steps.map(() => 0));
  const [dirty, setDirty] = useState(false);
  const [preview, setPreview] = useState(null);
  const [ai, setAi] = useState(null);
  const [run, busy] = useAction();
  const session = useSession();
  const textRefs = useRef({});

  const edit = (i, fn) => { setSteps(s => s.map((st, k) => (k === i ? fn(st) : st))); setDirty(true); };
  const editVar = (i, patch) => edit(i, st => ({ ...st, variants: st.variants.map((v, j) => (j === active[i] ? { ...v, ...patch } : v)) }));
  const insertVar = (i, name) => {
    const el = textRefs.current[i];
    const v = steps[i].variants[active[i]];
    const tag = `{{${name}}}`;
    const pos = el?.selectionStart ?? v.body.length;
    editVar(i, { body: v.body.slice(0, pos) + tag + v.body.slice(el?.selectionEnd ?? pos) });
    setTimeout(() => { el?.focus(); el?.setSelectionRange(pos + tag.length, pos + tag.length); });
  };
  const save = async () => {
    const saved = await run(() => api.put(`/campaigns/${campaign.id}/steps`, { steps }), 'Sequence saved');
    onSaved(saved); setDirty(false);
  };

  return (
    <div className="grid side-r" style={{ alignItems: 'start' }}>
      <div className="col" style={{ gap: 0 }}>
        {steps.map((st, i) => {
          const v = st.variants[active[i]] || st.variants[0];
          return (
            <div className="step" key={i}>
              <div className="step-rail"><div className="step-num">{i + 1}</div>{i < steps.length - 1 && <div className="step-line" />}</div>
              <div style={{ paddingBottom: 18 }}>
                {i > 0 && <div className="row small text-2" style={{ marginBottom: 8 }}><Icon name="clock" />Wait
                  <input type="number" min="0" value={st.delay_days} onChange={e => edit(i, s => ({ ...s, delay_days: e.target.value }))} style={{ width: 70 }} />days, then send if no reply</div>}
                <Card>
                  <div className="col">
                    <div className="row">
                      <div className="var-tabs">
                        {st.variants.map((x, j) => <button key={x.id} className={j === active[i] ? 'active' : ''} onClick={() => setActive(a => a.map((n, k) => (k === i ? j : n)))}>Variant {String.fromCharCode(65 + j)}{x.enabled === false ? ' (off)' : ''}</button>)}
                        {st.variants.length < 26 && <button onClick={() => { edit(i, s => ({ ...s, variants: [...s.variants, { ...newVariant(), subject: v.subject }] })); setActive(a => a.map((n, k) => (k === i ? st.variants.length : n))); }}>+ A/B variant</button>}
                      </div>
                      <div className="spacer" />
                      <button className="btn sm" onClick={() => setAi({ step: i })}><Icon name="sparkle" />Write with AI</button>
                      {steps.length > 1 && <button className="btn sm ghost danger" title="Delete step" onClick={() => { setSteps(s => s.filter((_, k) => k !== i)); setActive(a => a.filter((_, k) => k !== i)); setDirty(true); }}><Icon name="trash" /></button>}
                    </div>
                    <Field label="Subject" help={i > 0 ? 'Leave empty to reply in the same thread (Re: previous subject).' : 'Spintax like {Hi|Hello} and merge tags like {{first_name|there}} work here.'}>
                      <input value={v.subject} onChange={e => editVar(i, { subject: e.target.value })} placeholder={i > 0 ? '(same thread)' : 'Subject line'} />
                    </Field>
                    <Field label="Email body">
                      <textarea ref={el => (textRefs.current[i] = el)} rows={9} value={v.body} onChange={e => editVar(i, { body: e.target.value })} />
                    </Field>
                    <div className="chips">{VARS.map(n => <button key={n} className="chip" onClick={() => insertVar(i, n)}>{`{{${n}}}`}</button>)}</div>
                    <div className="row">
                      {st.variants.length > 1 && <>
                        <Field label="Weight"><input type="number" min="1" value={v.weight} onChange={e => editVar(i, { weight: Number(e.target.value) || 1 })} style={{ width: 80 }} /></Field>
                        <Toggle checked={v.enabled !== false} onChange={on => editVar(i, { enabled: on })} label="Variant enabled" />
                        <button className="btn sm ghost danger" onClick={() => { edit(i, s => ({ ...s, variants: s.variants.filter((_, j) => j !== active[i]) })); setActive(a => a.map((n, k) => (k === i ? 0 : n))); }}>Remove variant</button>
                      </>}
                      <div className="spacer" />
                      <button className="btn sm" onClick={async () => setPreview({ ...(await run(() => api.post(`/campaigns/${campaign.id}/preview`, v))), spam: await api.post('/tools/spam-check', v) })}>Preview & spam check</button>
                    </div>
                  </div>
                </Card>
              </div>
            </div>
          );
        })}
        <div className="row" style={{ paddingLeft: 48 }}>
          <button className="btn" onClick={() => { setSteps(s => [...s, { delay_days: 3, variants: [newVariant()] }]); setActive(a => [...a, 0]); setDirty(true); }}><Icon name="plus" />Add follow-up step</button>
          <div className="spacer" />
          <button className="btn primary" disabled={!dirty || busy} onClick={save}>{dirty ? 'Save sequence' : 'Saved'}</button>
        </div>
      </div>
      <div className="col" style={{ position: 'sticky', top: 16 }}>
        <Card title="Personalisation">
          <div className="col small text-2">
            <p><code>{'{{first_name}}'}</code> inserts a lead field. Any CSV column works, e.g. <code>{'{{pain_point}}'}</code>.</p>
            <p><code>{'{{first_name|there}}'}</code> falls back to "there" when empty.</p>
            <p><code>{'{Hi|Hello|Hey}'}</code> spintax picks one option per email so no two sends are identical.</p>
            <p>Variants split traffic by weight. Follow-ups stop when the lead replies.</p>
          </div>
        </Card>
        {!session.features.ai && <div className="alert small">Writing help uses fixed templates until Claude is connected with an API key under Connections.</div>}
      </div>
      {preview && (
        <Modal title={`Preview for ${fullName(preview.lead)}`} onClose={() => setPreview(null)} wide>
          <div className="small muted">To: {preview.lead.email}</div>
          <div style={{ fontWeight: 650 }}>{preview.subject || '(same thread)'}</div>
          <div className="msg"><div className="msg-body" dangerouslySetInnerHTML={{ __html: preview.html }} /></div>
          <Card title={`Spam score ${preview.spam.score}/100`}>
            {preview.spam.issues.length ? <ul style={{ margin: 0, paddingLeft: 18 }}>{preview.spam.issues.map(x => <li key={x}>{x}</li>)}</ul> : <p className="text-2">No issues found. {preview.spam.words} words.</p>}
          </Card>
        </Modal>
      )}
      {ai && <AiWriter step={ai.step} previous={ai.step > 0 ? steps[ai.step - 1].variants[0]?.body : ''} onClose={() => setAi(null)}
        onUse={d => { editVar(ai.step, { subject: ai.step > 0 ? d.subject || '' : d.subject, body: d.body }); setAi(null); }} />}
    </div>
  );
}

function AiWriter({ step, previous, onClose, onUse }) {
  const [form, setForm] = useState({ brief: '', tone: 'friendly' });
  const [draft, setDraft] = useState(null);
  const [run, busy] = useAction();
  return (
    <Modal title={`Write step ${step + 1} with AI`} onClose={onClose} wide footer={<><button className="btn" onClick={onClose}>Cancel</button>
      <button className="btn" disabled={busy || !form.brief} onClick={async () => setDraft(await run(() => api.post('/ai/write', { ...form, step: step + 1, previous })))}>{busy ? 'Writing…' : draft ? 'Rewrite' : 'Generate'}</button>
      <button className="btn primary" disabled={!draft} onClick={() => onUse(draft)}>Use this email</button></>}>
      <Field label="What are you offering, and to whom?" help="e.g. We help Series A SaaS founders book 20 demos a month with done-for-you outbound. Case study: Acme went from 4 to 26 demos."><textarea rows={4} value={form.brief} onChange={e => setForm({ ...form, brief: e.target.value })} /></Field>
      <Field label="Tone"><select value={form.tone} onChange={e => setForm({ ...form, tone: e.target.value })}>{['friendly', 'direct', 'formal', 'casual', 'witty'].map(t => <option key={t}>{t}</option>)}</select></Field>
      {draft && <div className="msg"><div style={{ fontWeight: 650 }}>{draft.subject || '(same thread)'}</div><div className="msg-body">{draft.body}</div>{!draft.ai && <div className="small muted" style={{ marginTop: 8 }}>From a template. Connect Claude under Connections to have it written for you.</div>}</div>}
    </Modal>
  );
}

// ---------------- Schedule ----------------
const DAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const TIMEZONES = (() => { try { return Intl.supportedValuesOf('timeZone'); } catch { return ['UTC', 'America/New_York', 'America/Los_Angeles', 'Europe/London', 'Europe/Berlin', 'Asia/Kolkata', 'Australia/Sydney']; } })();

function Schedule({ campaign, onSaved }) {
  const [f, setF] = useState(() => ({ timezone: campaign.timezone, send_days: campaign.send_days, send_start: campaign.send_start, send_end: campaign.send_end, max_new_leads_per_day: campaign.max_new_leads_per_day }));
  const [run, busy] = useAction();
  const toggleDay = d => setF(x => ({ ...x, send_days: x.send_days.includes(d) ? x.send_days.filter(n => n !== d) : [...x.send_days, d].sort() }));
  return (
    <Card title="Sending schedule">
      <div className="col" style={{ maxWidth: 560, gap: 16 }}>
        <Field label="Timezone" help="Emails only go out inside this window in the chosen timezone."><select value={f.timezone} onChange={e => setF({ ...f, timezone: e.target.value })}>{TIMEZONES.map(t => <option key={t}>{t}</option>)}</select></Field>
        <div><div className="small text-2" style={{ fontWeight: 550, marginBottom: 6 }}>Sending days</div>
          <div className="row" style={{ gap: 6 }}>{DAYS.map((d, i) => <button key={d} className={`btn sm ${f.send_days.includes(i) ? 'primary' : ''}`} onClick={() => toggleDay(i)}>{d}</button>)}</div></div>
        <div className="grid g2">
          <Field label="From"><input type="time" value={f.send_start} onChange={e => setF({ ...f, send_start: e.target.value })} /></Field>
          <Field label="To"><input type="time" value={f.send_end} onChange={e => setF({ ...f, send_end: e.target.value })} /></Field>
        </div>
        <Field label="Max new leads per day" help="Follow-ups don't count toward this. Each mailbox's own daily limit and gap still apply."><input type="number" min="1" value={f.max_new_leads_per_day} onChange={e => setF({ ...f, max_new_leads_per_day: Number(e.target.value) })} /></Field>
        <div><button className="btn primary" disabled={busy} onClick={async () => { await run(() => api.patch(`/campaigns/${campaign.id}`, f), 'Schedule saved'); onSaved(); }}>Save schedule</button></div>
      </div>
    </Card>
  );
}

// ---------------- Options ----------------
function Options({ campaign, onSaved, onDeleted }) {
  const { data: boxes } = useApi('/mailboxes');
  const { data: clients } = useApi('/clients');
  const [selected, setSelected] = useState(new Set(campaign.mailbox_ids));
  const [opts, setOpts] = useState(() => Object.fromEntries(['stop_on_reply', 'track_opens', 'track_clicks', 'plain_text', 'unsubscribe_link', 'ai_categorize'].map(k => [k, Boolean(campaign[k])])));
  const [meta, setMeta] = useState({ name: campaign.name, client_id: campaign.client_id || '' });
  const [test, setTest] = useState({ to: '', mailbox_id: '' });
  const [run, busy] = useAction();
  const toggle = id => setSelected(s => { const n = new Set(s); n.has(id) ? n.delete(id) : n.add(id); return n; });
  const save = async () => {
    await run(async () => {
      await api.put(`/campaigns/${campaign.id}/mailboxes`, { mailbox_ids: [...selected] });
      await api.patch(`/campaigns/${campaign.id}`, { ...opts, ...meta });
    }, 'Campaign settings saved');
    onSaved();
  };
  const first = campaign.steps[0]?.variants[0];
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <Card title={`Sending mailboxes (${selected.size})`} actions={boxes?.length > 0 && <button className="btn sm ghost" onClick={() => setSelected(new Set(selected.size === boxes.length ? [] : boxes.map(b => b.id)))}>{selected.size === boxes.length ? 'Clear' : 'Select all'}</button>} pad={false}>
        {!boxes ? <p className="card-body muted">Loading…</p> : !boxes.length ? <Empty title="No mailboxes" action={<Link className="btn primary" to="/mailboxes">Connect a mailbox</Link>}>Connect sending accounts first.</Empty> : (
          <div className="table-wrap"><table><tbody>{boxes.map(b => (
            <tr key={b.id} className="clickable" onClick={() => toggle(b.id)}>
              <td style={{ width: 30 }}><input type="checkbox" checked={selected.has(b.id)} readOnly /></td>
              <td><div>{b.email}</div><div className="small muted">{b.daily_limit}/day · {b.sent_today} sent today{b.provider === 'sandbox' ? ' · test, sends nothing' : ''}</div></td>
              <td><HealthMeter value={b.health} /></td>
            </tr>))}</tbody></table></div>
        )}
        <div className="card-body small muted">Emails rotate across selected mailboxes. Follow-ups always come from the mailbox that sent the first email.</div>
      </Card>
      <div className="col">
        <Card title="Options">
          <div className="col">
            <Field label="Campaign name"><input value={meta.name} onChange={e => setMeta({ ...meta, name: e.target.value })} /></Field>
            {clients?.length > 0 && <Field label="Client"><select value={meta.client_id} onChange={e => setMeta({ ...meta, client_id: e.target.value })}><option value="">No client</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
            <Toggle checked={opts.stop_on_reply} onChange={v => setOpts({ ...opts, stop_on_reply: v })} label="Stop sequence when a lead replies (out-of-office replies don't stop it)" />
            <Toggle checked={opts.track_opens} onChange={v => setOpts({ ...opts, track_opens: v })} label="Track opens" />
            <Toggle checked={opts.track_clicks} onChange={v => setOpts({ ...opts, track_clicks: v })} label="Track link clicks" />
            <Toggle checked={opts.plain_text} onChange={v => setOpts({ ...opts, plain_text: v })} label="Send as plain text (no tracking, best deliverability)" />
            <Toggle checked={opts.unsubscribe_link} onChange={v => setOpts({ ...opts, unsubscribe_link: v })} label="Add unsubscribe link and List-Unsubscribe header" />
            <Toggle checked={opts.ai_categorize} onChange={v => setOpts({ ...opts, ai_categorize: v })} label="AI-categorise replies" />
            <div><button className="btn primary" disabled={busy} onClick={save}>Save settings</button></div>
          </div>
        </Card>
        <Card title="Send a test email">
          <div className="col">
            <Field label="From mailbox"><select value={test.mailbox_id} onChange={e => setTest({ ...test, mailbox_id: e.target.value })}><option value="">Choose…</option>{(boxes || []).map(b => <option key={b.id} value={b.id}>{b.email}</option>)}</select></Field>
            <Field label="Send to"><input type="email" placeholder="you@company.com" value={test.to} onChange={e => setTest({ ...test, to: e.target.value })} /></Field>
            <div><button className="btn" disabled={busy || !test.mailbox_id || !first} onClick={async () => {
              const r = await run(() => api.post(`/campaigns/${campaign.id}/test-email`, { ...test, subject: first.subject, body: first.body }));
              await run(async () => r, r.sandbox ? 'Test mailbox: nothing was sent' : 'Test email sent');
            }}>Send step 1 test</button></div>
          </div>
        </Card>
        <Card title="Danger zone">
          <button className="btn danger" onClick={async () => { if (confirm(`Delete "${campaign.name}"? This removes its stats and cannot be undone.`)) { await run(() => api.del(`/campaigns/${campaign.id}`), 'Campaign deleted'); onDeleted(); } }}><Icon name="trash" />Delete campaign</button>
        </Card>
      </div>
    </div>
  );
}
