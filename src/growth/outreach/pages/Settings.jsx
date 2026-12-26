import React, { useState } from 'react';
import { api } from '../api.js';
import { useApi, useAction, useToast, Card, Tabs, Field, Toggle, Empty, Icon, ago } from '../ui.jsx';
import { useSession } from '../session.jsx';

export function Settings() {
  const [tab, setTab] = useState('blocklist');
  return (
    <div className="page">
      <div className="page-head"><div><h1>Campaign settings</h1></div></div>
      <Tabs value={tab} onChange={setTab} tabs={[['blocklist', 'Do not contact'], ['api', 'API keys'], ['webhooks', 'Webhooks'], ['docs', 'API reference']]} />
      {tab === 'api' && <ApiKeys />}
      {tab === 'webhooks' && <Webhooks />}
      {tab === 'blocklist' && <Blocklist />}
      {tab === 'docs' && <Docs />}
    </div>
  );
}

function ApiKeys() {
  const { data, reload } = useApi('/api-keys');
  const [name, setName] = useState('');
  const [key, setKey] = useState(null);
  const [run, busy] = useAction();
  const toast = useToast();
  return (
    <Card title="API keys">
      <div className="col">
        <p className="small text-2">Use a key with <code>Authorization: Bearer ul_…</code> against <code>/api/outreach/v1</code>. Keys have full access to this workspace.</p>
        <div className="row" style={{ flexWrap: 'nowrap', maxWidth: 520 }}><input placeholder="Key name, e.g. Zapier" value={name} onChange={e => setName(e.target.value)} />
          <button className="btn primary" disabled={busy} onClick={async () => { const r = await run(() => api.post('/api-keys', { name })); setKey(r.key); setName(''); reload(); }}>Create key</button></div>
        {key && <div className="alert">Copy this key now - it won't be shown again: <code>{key}</code> <button className="btn sm" onClick={() => { navigator.clipboard?.writeText(key); toast('Copied'); }}>Copy</button></div>}
        <div className="table-wrap"><table><thead><tr><th>Name</th><th>Key</th><th>Created</th><th>Last used</th><th></th></tr></thead><tbody>
          {(data || []).map(k => <tr key={k.id}><td>{k.name}</td><td><code>{k.prefix}…</code></td><td className="small muted">{ago(k.created_at)}</td><td className="small muted">{k.last_used_at ? ago(k.last_used_at) : 'never'}</td>
            <td className="right"><button className="btn sm ghost danger" onClick={async () => { await run(() => api.del(`/api-keys/${k.id}`), 'Key revoked'); reload(); }}>Revoke</button></td></tr>)}
        </tbody></table></div>
      </div>
    </Card>
  );
}

function Webhooks() {
  const { data, reload } = useApi('/webhooks');
  const [url, setUrl] = useState('');
  const [events, setEvents] = useState([]);
  const [run, busy] = useAction();
  if (!data) return <p className="muted">Loading…</p>;
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <Card title="Add webhook">
        <div className="col">
          <Field label="Endpoint URL"><input value={url} onChange={e => setUrl(e.target.value)} placeholder="https://hooks.zapier.com/…" /></Field>
          <div className="small text-2" style={{ fontWeight: 550 }}>Events (none selected = all)</div>
          <div className="grid g2">{data.events.map(e => <label key={e} className="check small"><input type="checkbox" checked={events.includes(e)} onChange={x => setEvents(s => (x.target.checked ? [...s, e] : s.filter(v => v !== e)))} />{e}</label>)}</div>
          <div><button className="btn primary" disabled={busy || !url} onClick={async () => { await run(() => api.post('/webhooks', { url, events }), 'Webhook added'); setUrl(''); setEvents([]); reload(); }}>Add webhook</button></div>
          <p className="small muted">Each POST has a JSON body <code>{'{event, created_at, data}'}</code> and an <code>X-Upscale-Signature</code> header: HMAC-SHA256 of the body with the webhook secret.</p>
        </div>
      </Card>
      <Card title="Webhooks" pad={false}>
        {!data.webhooks.length ? <Empty title="No webhooks">Send replies, opens and deal changes to your CRM, Slack or Zapier.</Empty> : data.webhooks.map(w => (
          <div key={w.id} className="card-body" style={{ borderBottom: '1px solid var(--border)' }}>
            <div className="row"><code className="ellipsis" style={{ maxWidth: 320 }}>{w.url}</code><div className="spacer" />
              <Toggle checked={w.active} onChange={async v => { await api.patch(`/webhooks/${w.id}`, { active: v ? 1 : 0 }); reload(); }} label="" />
              <button className="btn sm" onClick={async () => { const r = await run(() => api.post(`/webhooks/${w.id}/test`)); await run(async () => r, r?.status_code ? `Test delivered: HTTP ${r.status_code}` : `Test failed: ${r?.error}`); reload(); }}>Test</button>
              <button className="btn sm ghost danger" onClick={async () => { await run(() => api.del(`/webhooks/${w.id}`), 'Webhook deleted'); reload(); }}><Icon name="trash" /></button></div>
            <div className="small muted" style={{ marginTop: 4 }}>Events: {w.events.join(', ')} · secret <code>{w.secret}</code></div>
            {w.recent.length > 0 && <div className="small" style={{ marginTop: 6 }}>{w.recent.map((d, i) => <div key={i}>{d.status_code && d.status_code < 300 ? '✓' : '✗'} {d.event} {d.status_code || d.error} <span className="muted">{ago(d.created_at)}</span></div>)}</div>}
          </div>
        ))}
      </Card>
    </div>
  );
}

function Blocklist() {
  const { data, reload } = useApi('/blocklist');
  const [text, setText] = useState('');
  const [run, busy] = useAction();
  return (
    <div className="grid g2" style={{ alignItems: 'start' }}>
      <Card title="Add to blocklist">
        <div className="col">
          <Field label="Emails or domains, one per line" help="Blocked addresses are skipped on import and never emailed. Unsubscribes are added automatically."><textarea rows={8} value={text} onChange={e => setText(e.target.value)} placeholder={'competitor.com\nceo@bigcorp.com'} /></Field>
          <div><button className="btn primary" disabled={busy || !text.trim()} onClick={async () => { const r = await run(() => api.post('/blocklist', { values: text.split(/\s+/) })); await run(async () => r, `${r.added} entries added`); setText(''); reload(); }}>Add</button></div>
        </div>
      </Card>
      <Card title={`Blocked (${data?.length ?? 0})`} pad={false}>
        <div className="table-wrap" style={{ maxHeight: 480, overflowY: 'auto' }}><table><tbody>{(data || []).map(b => <tr key={b.id}><td>{b.value}</td><td className="small muted">{ago(b.created_at)}</td>
          <td className="right"><button className="btn sm ghost" onClick={async () => { await run(() => api.del(`/blocklist/${b.id}`)); reload(); }}>Remove</button></td></tr>)}</tbody></table></div>
      </Card>
    </div>
  );
}

const ENDPOINTS = [
  ['GET', '/campaigns', 'List campaigns with stats'], ['POST', '/campaigns', 'Create a campaign {name}'], ['GET', '/campaigns/:id', 'Campaign with steps & stats'],
  ['PUT', '/campaigns/:id/steps', 'Replace sequence {steps:[{delay_days, variants:[{subject, body, weight}]}]}'], ['PUT', '/campaigns/:id/mailboxes', 'Set sending mailboxes {mailbox_ids}'],
  ['POST', '/campaigns/:id/leads', 'Add leads {lead_ids | list_id}'], ['POST', '/campaigns/:id/status', 'Launch / pause {status: active|paused}'], ['GET', '/campaigns/:id/analytics', 'Step, variant and daily analytics'],
  ['POST', '/leads/import', 'Upsert leads {rows:[{email, first_name, …}], list_id?, campaign_id?}'], ['GET', '/leads', 'Search leads ?q=&status=&list_id='], ['GET', '/leads/:id', 'Lead with timeline'],
  ['GET', '/mailboxes', 'Mailboxes with health'], ['POST', '/mailboxes', 'Connect a mailbox'], ['GET', '/inbox', 'Replies ?category=&campaign_id='],
  ['POST', '/inbox/thread/:leadId/reply', 'Reply to a lead {body, mailbox_id?}'], ['POST', '/inbox/actions', 'Bulk actions {lead_ids, action, value}'], ['GET', '/analytics/overview', 'Workspace analytics ?days='],
  ['GET', '/crm', 'Pipeline stages and deals'], ['POST', '/blocklist', 'Block emails/domains {values}'],
];

function Docs() {
  return (
    <Card title="REST API (v1)">
      <div className="col">
        <p className="small text-2">Base URL <code>{location.origin}/api/outreach/v1</code>. Send <code>Authorization: Bearer ul_…</code>. Bodies are JSON.</p>
        <pre>{`curl ${location.origin}/api/outreach/v1/campaigns \\\n  -H "Authorization: Bearer ul_your_key"`}</pre>
        <div className="table-wrap"><table><tbody>{ENDPOINTS.map(([m, p, d]) => <tr key={m + p}><td><span className="badge brand">{m}</span></td><td><code>{p}</code></td><td className="small text-2">{d}</td></tr>)}</tbody></table></div>
      </div>
    </Card>
  );
}
