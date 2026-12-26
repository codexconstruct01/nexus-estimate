import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../api.js';
import { parseCsv } from '../csv.js';
import { useApi, useAction, Card, Modal, Drawer, Field, Toggle, Empty, Stat, HealthMeter, Icon, StatusBadge, fmt } from '../ui.jsx';
import { StackedBars, fillDays, SERIES } from '../charts.jsx';
import { useSession } from '../session.jsx';

export function Mailboxes() {
  const { data, reload } = useApi('/mailboxes');
  const [modal, setModal] = useState(null);
  const [open, setOpen] = useState(null);
  const [checked, setChecked] = useState(new Set());
  const [run] = useAction();
  const totalCap = (data || []).filter(m => m.status === 'active').reduce((s, m) => s + m.daily_limit, 0);
  const warming = (data || []).filter(m => m.warmup_enabled).length;

  return (
    <div className="page">
      <div className="page-head">
        <div><h1>Email Accounts</h1><p className="sub">Connect unlimited sending mailboxes. Each one warms up automatically and rotates across campaigns.</p></div>
        <div className="spacer" />
        <button className="btn" onClick={() => setModal('bulk')}><Icon name="upload" />Bulk import</button>
        <button className="btn primary" onClick={() => setModal('add')}><Icon name="plus" />Connect mailbox</button>
      </div>
      <div className="grid g4" style={{ marginBottom: 16 }}>
        <Stat label="Mailboxes" value={fmt(data?.length ?? 0)} />
        <Stat label="Daily sending capacity" value={fmt(totalCap)} hint="sum of active mailbox limits" />
        <Stat label="Warming up" value={fmt(warming)} />
        <Stat label="Need attention" value={fmt((data || []).filter(m => m.status === 'error').length)} />
      </div>
      {checked.size > 0 && (
        <div className="row" style={{ marginBottom: 12 }}>
          <span className="small text-2">{checked.size} selected</span>
          <button className="btn sm" onClick={async () => { await run(() => api.post('/mailboxes/bulk-update', { ids: [...checked], fields: { warmup_enabled: true } }), 'Warm-up enabled'); reload(); }}>Enable warm-up</button>
          <button className="btn sm" onClick={async () => { await run(() => api.post('/mailboxes/bulk-update', { ids: [...checked], fields: { warmup_enabled: false } }), 'Warm-up paused'); reload(); }}>Pause warm-up</button>
          <button className="btn sm" onClick={async () => { const n = prompt('New daily sending limit for selected mailboxes', '40'); if (n) { await run(() => api.post('/mailboxes/bulk-update', { ids: [...checked], fields: { daily_limit: Number(n) } }), 'Limits updated'); reload(); } }}>Set daily limit</button>
        </div>
      )}
      <Card pad={false}>
        {!data ? <p className="card-body muted">Loading…</p> : !data.length ? (
          <Empty title="No mailboxes connected" action={<button className="btn primary" onClick={() => setModal('add')}>Connect your first mailbox</button>}>
            Use Gmail / Google Workspace, Outlook / Microsoft 365, Zoho or any SMTP + IMAP provider. Or add a test mailbox: it writes everything down and sends nothing. The same mailboxes send your quote requests, orders and notices.
          </Empty>
        ) : (
          <div className="table-wrap"><table>
            <thead><tr><th style={{ width: 30 }}><input type="checkbox" aria-label="Select all" checked={data.every(m => checked.has(m.id))} onChange={e => setChecked(e.target.checked ? new Set(data.map(m => m.id)) : new Set())} /></th>
              <th>Mailbox</th><th>Provider</th><th>Status</th><th className="right">Sent today</th><th>Warm-up</th><th>Inbox placement (14d)</th><th className="right">Campaigns</th></tr></thead>
            <tbody>{data.map(m => (
              <tr key={m.id} className="clickable" onClick={() => setOpen(m.id)}>
                <td onClick={e => e.stopPropagation()}><input type="checkbox" checked={checked.has(m.id)} onChange={() => setChecked(s => { const n = new Set(s); n.has(m.id) ? n.delete(m.id) : n.add(m.id); return n; })} /></td>
                <td><div style={{ fontWeight: 550 }}>{m.email}</div><div className="small muted">{m.from_name}</div>{m.last_error && <div className="small" style={{ color: 'var(--bad)' }}>{m.last_error}</div>}</td>
                <td className="text-2">{m.provider === 'sandbox' ? <span className="badge">Test, sends nothing</span> : m.provider}</td>
                <td><StatusBadge status={m.status} /></td>
                <td className="right num">{m.sent_today} / {m.daily_limit}</td>
                <td>{m.warmup_enabled ? <span className="badge brand">{m.warmup_target_today}/day</span> : <span className="badge">Off</span>}</td>
                <td><HealthMeter value={m.health} /></td>
                <td className="right num">{m.campaigns}</td>
              </tr>))}</tbody>
          </table></div>
        )}
      </Card>
      {modal === 'add' && <ConnectMailbox onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {modal === 'bulk' && <BulkImport onClose={() => setModal(null)} onDone={() => { setModal(null); reload(); }} />}
      {open && <MailboxDrawer id={open} onClose={() => setOpen(null)} onChange={reload} />}
    </div>
  );
}

const PROVIDERS = [['gmail', 'Google / Gmail'], ['outlook', 'Microsoft 365 / Outlook'], ['zoho', 'Zoho'], ['smtp', 'Other SMTP / IMAP'], ['sandbox', 'Test mailbox (sends nothing)']];

function ConnectMailbox({ onClose, onDone }) {
  const [f, setF] = useState({ provider: 'gmail', email: '', from_name: '', smtp_host: '', smtp_port: '', smtp_secure: true, smtp_user: '', smtp_pass: '', imap_host: '', imap_port: '', imap_secure: true, imap_user: '', imap_pass: '', daily_limit: 40, min_gap_minutes: 10, warmup_enabled: true });
  const [run, busy] = useAction();
  const set = k => e => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });
  const custom = f.provider === 'smtp';
  const sandbox = f.provider === 'sandbox';
  return (
    <Modal wide title="Connect a mailbox" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Cancel</button><button className="btn primary" disabled={busy || !f.email} onClick={async () => { await run(() => api.post('/mailboxes', f), 'Mailbox connected'); onDone(); }}>{busy ? 'Testing connection…' : 'Connect'}</button></>}>
      <div className="seg" style={{ flexWrap: 'wrap' }}>{PROVIDERS.map(([k, l]) => <button key={k} className={f.provider === k ? 'active' : ''} onClick={() => setF({ ...f, provider: k })}>{l}</button>)}</div>
      {f.provider === 'gmail' && <div className="alert small">Turn on 2-step verification, then create an <b>App password</b> (Google Account → Security → App passwords) and enable IMAP in Gmail settings. Use that 16-character password below.</div>}
      {f.provider === 'outlook' && <div className="alert small">Your Microsoft 365 admin must enable <b>Authenticated SMTP</b> for this mailbox. Use an app password if MFA is on.</div>}
      {sandbox && <div className="alert small">Emails from this mailbox are only written down here. Nothing is sent, to anyone.</div>}
      <div className="grid g2">
        <Field label="Email address"><input type="email" value={f.email} onChange={set('email')} placeholder="alex@yourdomain.com" /></Field>
        <Field label="Sender name"><input value={f.from_name} onChange={set('from_name')} placeholder="Alex Morgan" /></Field>
      </div>
      {!sandbox && <>
        {!custom && <Field label="App password"><input type="password" value={f.smtp_pass} onChange={e => setF({ ...f, smtp_pass: e.target.value, imap_pass: e.target.value })} autoComplete="new-password" /></Field>}
        {custom && <>
          <h3>SMTP (sending)</h3>
          <div className="grid g4">
            <Field label="Host"><input value={f.smtp_host} onChange={set('smtp_host')} placeholder="smtp.yourhost.com" /></Field>
            <Field label="Port"><input type="number" value={f.smtp_port} onChange={set('smtp_port')} placeholder="465" /></Field>
            <Field label="Username"><input value={f.smtp_user} onChange={set('smtp_user')} placeholder="defaults to email" /></Field>
            <Field label="Password"><input type="password" value={f.smtp_pass} onChange={set('smtp_pass')} autoComplete="new-password" /></Field>
          </div>
          <label className="check"><input type="checkbox" checked={f.smtp_secure} onChange={set('smtp_secure')} />Use SSL/TLS (port 465). Untick for STARTTLS (587).</label>
          <h3>IMAP (replies & warm-up)</h3>
          <div className="grid g4">
            <Field label="Host"><input value={f.imap_host} onChange={set('imap_host')} placeholder="imap.yourhost.com" /></Field>
            <Field label="Port"><input type="number" value={f.imap_port} onChange={set('imap_port')} placeholder="993" /></Field>
            <Field label="Username"><input value={f.imap_user} onChange={set('imap_user')} placeholder="defaults to email" /></Field>
            <Field label="Password"><input type="password" value={f.imap_pass} onChange={set('imap_pass')} autoComplete="new-password" /></Field>
          </div>
        </>}
      </>}
      <div className="grid g2">
        <Field label="Daily campaign limit" help="30-50/day per mailbox is the safe range for cold email."><input type="number" value={f.daily_limit} onChange={set('daily_limit')} /></Field>
        <Field label="Minimum minutes between emails"><input type="number" value={f.min_gap_minutes} onChange={set('min_gap_minutes')} /></Field>
      </div>
      <Toggle checked={f.warmup_enabled} onChange={v => setF({ ...f, warmup_enabled: v })} label="Join the warm-up network" />
    </Modal>
  );
}

function BulkImport({ onClose, onDone }) {
  const [rows, setRows] = useState(null);
  const [result, setResult] = useState(null);
  const [run, busy] = useAction();
  return (
    <Modal title="Bulk import mailboxes" onClose={onClose} footer={<><button className="btn" onClick={onClose}>Close</button><button className="btn primary" disabled={!rows || busy} onClick={async () => setResult((await run(() => api.post('/mailboxes/bulk', { rows }))).results)}>Import</button></>}>
      <p className="small text-2">CSV columns: <code>email, from_name, provider, smtp_host, smtp_port, smtp_user, smtp_pass, imap_host, imap_port, imap_user, imap_pass, daily_limit</code>. Provider can be gmail, outlook, zoho or smtp. Connections are verified on the first send.</p>
      <input type="file" accept=".csv" onChange={async e => setRows(parseCsv(await e.target.files[0].text()).records)} />
      {rows && <div className="alert">{rows.length} mailboxes ready to import</div>}
      {result && <div className="col small">{result.map(r => <div key={r.email}>{r.ok ? '✓' : '✗'} {r.email} {r.error && <span className="muted">({r.error})</span>}</div>)}{onDone && <button className="btn" onClick={onDone}>Done</button>}</div>}
    </Modal>
  );
}

function MailboxDrawer({ id, onClose, onChange }) {
  const { data, reload } = useApi(`/mailboxes/${id}`);
  const { data: clients } = useApi('/clients');
  const [f, setF] = useState(null);
  const [run, busy] = useAction();
  const session = useSession();
  if (!data) return <Drawer title="Mailbox" onClose={onClose}><p className="muted">Loading…</p></Drawer>;
  const form = f || data;
  const set = (k, v) => setF({ ...form, [k]: v });
  const save = async () => {
    const { warmup, ...fields } = form;
    await run(() => api.patch(`/mailboxes/${id}`, fields), 'Mailbox saved'); setF(null); reload(); onChange();
  };
  const w = data.warmup;
  return (
    <Drawer title={data.email} onClose={onClose}>
      <div className="grid g2">
        <Stat label="Inbox placement" value={w.health == null ? '-' : `${w.health}%`} hint="warm-up, last 14 days" />
        <Stat label="Warm-up sent today" value={`${w.sent_today} / ${data.warmup_target_today}`} hint={`${w.received_14d} received · ${w.spam_14d} landed in spam`} />
      </div>
      <Card title="Warm-up placement">
        <StackedBars data={fillDays(w.daily, 14, ['inbox', 'spam'])} series={[{ key: 'inbox', label: 'Inbox', color: SERIES.s1 }, { key: 'spam', label: 'Spam (rescued)', color: SERIES.s2 }]} />
      </Card>
      <Toggle checked={form.warmup_enabled} onChange={v => set('warmup_enabled', v)} label="Warm-up enabled" />
      <div className="grid g2">
        <Field label="Start volume / day"><input type="number" value={form.warmup_start_volume} onChange={e => set('warmup_start_volume', e.target.value)} /></Field>
        <Field label="Increase per day"><input type="number" value={form.warmup_rampup} onChange={e => set('warmup_rampup', e.target.value)} /></Field>
        <Field label="Max warm-up emails / day"><input type="number" value={form.warmup_daily_target} onChange={e => set('warmup_daily_target', e.target.value)} /></Field>
        <Field label="Reply rate %"><input type="number" value={form.warmup_reply_rate} onChange={e => set('warmup_reply_rate', e.target.value)} /></Field>
      </div>
      <h3>Sending</h3>
      <div className="grid g2">
        <Field label="Sender name"><input value={form.from_name || ''} onChange={e => set('from_name', e.target.value)} /></Field>
        <Field label="Status"><select value={form.status} onChange={e => set('status', e.target.value)}><option value="active">Active</option><option value="paused">Paused</option>{form.status === 'error' && <option value="error">Error</option>}</select></Field>
        <Field label="Daily campaign limit"><input type="number" value={form.daily_limit} onChange={e => set('daily_limit', e.target.value)} /></Field>
        <Field label="Minutes between emails"><input type="number" value={form.min_gap_minutes} onChange={e => set('min_gap_minutes', e.target.value)} /></Field>
      </div>
      {clients?.length > 0 && <Field label="Client"><select value={form.client_id || ''} onChange={e => set('client_id', e.target.value)}><option value="">None</option>{clients.map(c => <option key={c.id} value={c.id}>{c.name}</option>)}</select></Field>}
      <Field label="Signature"><textarea rows={4} value={form.signature || ''} onChange={e => set('signature', e.target.value)} /></Field>
      {data.provider !== 'sandbox' && <Field label="Update password" help="Leave empty to keep the current one."><input type="password" autoComplete="new-password" onChange={e => setF({ ...form, smtp_pass: e.target.value, imap_pass: e.target.value })} /></Field>}
      <div className="row">
        <button className="btn primary" disabled={busy || !f} onClick={save}>Save</button>
        <button className="btn" disabled={busy} onClick={async () => { const r = await run(() => api.post(`/mailboxes/${id}/test`)); await run(async () => r, `SMTP ${r.smtp.ok ? 'OK' : 'failed: ' + r.smtp.error} · IMAP ${r.imap.ok ? 'OK' : 'failed: ' + r.imap.error}`); reload(); }}>Test connection</button>
        {data.provider !== 'sandbox' && <button className="btn" disabled={busy} onClick={async () => { await run(() => api.post(`/mailboxes/${id}/sync`), 'Inbox synced'); session.refresh(); }}><Icon name="refresh" />Sync now</button>}
        <div className="spacer" />
        <button className="btn danger" onClick={async () => { if (confirm(`Disconnect ${data.email}? Sent history stays; it stops sending.`)) { await run(() => api.del(`/mailboxes/${id}`), 'Mailbox removed'); onChange(); onClose(); } }}>Remove</button>
      </div>
    </Drawer>
  );
}
