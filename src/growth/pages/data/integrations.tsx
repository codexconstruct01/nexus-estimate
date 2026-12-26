// Integrations: provider marketplace (grouped by category, availability, connect), provider detail (operations,
// connections, usage), and the Syncs / Logs / Webhooks / Custom providers tabs.
import React, { useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useApi, fmtNum, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import {
  Button, Input, Select, Field, Tabs, Badge, StatusBadge, Modal, Menu, useConfirm, useToast, useAction, Card, Stat, Empty, ErrorBox, Loading, Callout,
  JsonView, KV, Icon, CopyButton, Checkbox,
} from '../../ui.tsx';
import { PageHead, AVAIL_LABEL } from './shared.tsx';
import { SyncsTab } from './syncs.tsx';
import { CustomProvidersTab } from './customproviders.tsx';

export const CATEGORIES: [string, string][] = [
  ['people_data', 'People data'], ['company_data', 'Company data'], ['email', 'Email finding'], ['phone', 'Phone numbers'], ['verification', 'Verification'], ['public_data', 'Public data'], ['web', 'Web'], ['search', 'Search'],
  ['ai', 'AI models'], ['crm', 'CRM'], ['messaging', 'Messaging'], ['automation', 'Automation'], ['warehouse', 'Warehouses'], ['ads', 'Ad platforms'], ['payments', 'Payments'], ['custom', 'Custom'],
];
const CAT_LABEL = Object.fromEntries(CATEGORIES);
export const MAILBOX = new Set(['smtp', 'gmail', 'microsoft365']);

export function AvailBadge({ a }: { a: string }) {
  return <StatusBadge status={a} label={AVAIL_LABEL[a] ?? a} />;
}

// ------------------------------------------------------------------------------------------------ page + tabs

export function IntegrationsPage() {
  const [params, setParams] = useSearchParams();
  const tab = params.get('tab') ?? 'marketplace';
  const setTab = (t: string) => {
    const p = new URLSearchParams();
    if (t !== 'marketplace') p.set('tab', t);
    setParams(p);
  };
  return (
    <div className="page">
      <PageHead title="Integrations" sub="Data providers, AI models, CRMs, messaging, warehouses and ad platforms. Bring your own keys, use platform keys where offered, or build a custom HTTP provider." />
      <Tabs value={tab} onChange={setTab} tabs={[{ id: 'marketplace', label: 'Marketplace' }, { id: 'syncs', label: 'CRM syncs' }, { id: 'logs', label: 'Logs' }, { id: 'webhooks', label: 'Webhooks' }, { id: 'custom', label: 'Custom providers' }]} />
      {tab === 'marketplace' && <Marketplace />}
      {tab === 'syncs' && <SyncsTab />}
      {tab === 'logs' && <LogsTab />}
      {tab === 'webhooks' && <WebhooksTab />}
      {tab === 'custom' && <CustomProvidersTab />}
    </div>
  );
}

function Marketplace() {
  const { can } = useApp();
  const nav = useNavigate();
  const [params, setParams] = useSearchParams();
  const category = params.get('category') ?? '';
  const [q, setQ] = useState('');
  const [onlyAvailable, setOnlyAvailable] = useState(false);
  const providers = useApi<any>('/providers');
  const [connect, setConnect] = useState<any>(null);
  const setCategory = (c: string) => {
    const p = new URLSearchParams(params);
    c ? p.set('category', c) : p.delete('category');
    setParams(p, { replace: true });
  };
  if (providers.error) return <ErrorBox error={providers.error} onRetry={providers.reload} />;
  if (!providers.data) return <Loading />;
  const all: any[] = providers.data.providers;
  const ql = q.trim().toLowerCase();
  const matches = all.filter((p) => (!category || p.categories.includes(category)) && (!onlyAvailable || p.availability !== 'not_configured') && (!ql || `${p.name} ${p.description} ${p.categories.join(' ')} ${p.operations.map((o: any) => o.label).join(' ')}`.toLowerCase().includes(ql)));
  const groups = CATEGORIES.map(([id, label]) => ({ id, label, items: matches.filter((p) => (category ? category === id : (p.categories[0] ?? 'custom') === id)) })).filter((g) => g.items.length);
  const counts = (c: string) => all.filter((p) => p.categories.includes(c)).length;
  return (
    <>
      <div className="row wrap mb">
        <div style={{ width: 280, maxWidth: '100%' }}><Input sm placeholder="Search integrations and operations" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search integrations" /></div>
        <div style={{ width: 200 }}>
          <Select sm value={category} onChange={(e) => setCategory(e.target.value)} aria-label="Category" options={[{ value: '', label: `All categories (${all.length})` }, ...CATEGORIES.filter(([id]) => counts(id)).map(([id, label]) => ({ value: id, label: `${label} (${counts(id)})` }))]} />
        </div>
        <Checkbox checked={onlyAvailable} onChange={setOnlyAvailable} label={<span className="small">Ready to use only</span>} />
        <span className="small faint">{fmtNum(all.filter((p) => p.availability === 'connected').length)} connected</span>
      </div>
      {!groups.length && <Empty icon="plug" title="No integrations match">Try another search or category.</Empty>}
      {groups.map((g) => (
        <div key={g.id} className="mb" style={{ marginBottom: 20 }}>
          <h3 className="mb">{g.label} <span className="faint small">({g.items.length})</span></h3>
          <div className="grid auto">
            {g.items.map((p) => (
              <div key={p.id} className="card col" style={{ padding: 14, gap: 8, cursor: 'pointer' }} onClick={() => nav(`/integrations/${p.id}`)}>
                <div className="row between" style={{ alignItems: 'flex-start' }}>
                  <div className="row" style={{ minWidth: 0 }}><Icon name={p.categories.includes('ai') ? 'sparkle' : p.categories.includes('crm') ? 'users' : p.categories.includes('custom') ? 'code' : 'plug'} /><b className="ellipsis">{p.name}</b></div>
                  <AvailBadge a={p.availability} />
                </div>
                <div className="small muted" style={{ display: '-webkit-box', WebkitLineClamp: 3, WebkitBoxOrient: 'vertical', overflow: 'hidden' }}>{p.description}</div>
                <div className="row wrap tiny faint">
                  {p.operations.length > 0 && <span>{p.operations.length} operation{p.operations.length === 1 ? '' : 's'}</span>}
                  {p.search?.length > 0 && <span>· search</span>}
                  {Object.entries(p.capabilities ?? {}).filter(([k, v]) => v && k !== 'test').map(([k]) => <span key={k}>· {k}</span>)}
                  {p.notes && <span title={p.notes}>· <Icon name="info" size={11} /> note</span>}
                </div>
                <div className="row" style={{ marginTop: 'auto' }} onClick={(e) => e.stopPropagation()}>
                  {MAILBOX.has(p.id) ? (
                    <Button size="sm" icon="mail" onClick={() => nav('/mailboxes')}>Open Mailboxes</Button>
                  ) : p.auth.type === 'none' ? (
                    <span className="tiny faint">Works without a key</span>
                  ) : can('editor') ? (
                    <Button size="sm" variant={p.availability === 'connected' ? undefined : 'primary'} icon="plus" onClick={() => setConnect(p)}>{p.availability === 'connected' ? 'Add connection' : 'Connect'}</Button>
                  ) : (
                    <span className="tiny faint">Editors can connect</span>
                  )}
                  <Link to={`/integrations/${p.id}`} className="small" style={{ marginLeft: 'auto' }}>Details</Link>
                </div>
              </div>
            ))}
          </div>
        </div>
      ))}
      {connect && <ConnectModal provider={connect} onClose={() => setConnect(null)} onDone={providers.reload} />}
    </>
  );
}

// ------------------------------------------------------------------------------------------------ connect / edit

export function ConnectModal({ provider, connection, onClose, onDone }: { provider: any; connection?: any; onClose: () => void; onDone: () => void }) {
  const fields: any[] = provider.auth?.fields?.length ? provider.auth.fields : [{ key: 'api_key', label: 'API key', secret: true }];
  const [label, setLabel] = useState<string>(connection?.label ?? provider.name);
  const [secret, setSecret] = useState<Record<string, string>>({});
  const [result, setResult] = useState<any>(null);
  const [oauthErr, setOauthErr] = useState<string | null>(null);
  const { run, busy } = useAction();
  const missing = !connection && fields.some((f) => !f.optional && !secret[f.key]?.trim());
  const save = async () => {
    const clean = Object.fromEntries(Object.entries(secret).filter(([, v]) => v.trim() !== ''));
    const r = await run(() => (connection ? api.patch(`/connections/${connection.id}`, { label, secret: clean }) : api.post('/connections', { provider: provider.id, label, secret: clean, test: true })));
    if (r) {
      setResult(r);
      onDone();
    }
  };
  const oauthUrl = api.url('/integrations/oauth/salesforce/start');
  const startOAuth = async (e: React.MouseEvent) => {
    e.preventDefault();
    setOauthErr(null);
    try {
      // Pre-flight so a missing server OAuth config shows here instead of as a raw JSON page.
      const res = await fetch(oauthUrl, { redirect: 'manual', credentials: 'same-origin' });
      if (res.type === 'opaqueredirect' || (res.status >= 300 && res.status < 400)) {
        window.location.href = oauthUrl;
        return;
      }
      const j = await res.json().catch(() => null);
      setOauthErr(j?.error?.message ?? `Salesforce OAuth could not start (${res.status})`);
    } catch (err: any) {
      setOauthErr(err.message);
    }
  };
  const test = result?.test;
  return (
    <Modal
      title={connection ? `Edit ${connection.label}` : `Connect ${provider.name}`}
      onClose={onClose}
      footer={result ? <Button variant="primary" onClick={onClose}>Done</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={missing} onClick={save}>{connection ? 'Save and test' : 'Connect and test'}</Button></>}
    >
      {result ? (
        <div className="col">
          {test?.ok === true && <Callout tone="ok">Connection verified. {test.detail}</Callout>}
          {test?.ok === false && <Callout tone="err">The provider rejected these credentials: {test.detail}. The connection was saved as invalid — edit it to fix the key.</Callout>}
          {(test?.ok === null || test?.ok === undefined) && <Callout tone="info">{test?.detail ?? 'Saved. The key will be checked on first use.'}</Callout>}
          {result.connection && <KV items={[['Connection', result.connection.label], ['Status', <StatusBadge status={result.connection.status} />], ['Stored', Object.entries(result.connection.preview ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ')]]} />}
        </div>
      ) : (
        <>
          <div className="small muted">{provider.description}</div>
          {provider.id === 'salesforce' && provider.auth?.oauth && !connection && (
            <div className="col">
              <a className="btn primary" href={oauthUrl} onClick={startOAuth}><Icon name="link" />Connect with Salesforce (OAuth)</a>
              {oauthErr && <Callout tone="warn">{oauthErr}</Callout>}
              <div className="tiny faint">Or paste an access token and instance URL below.</div>
            </div>
          )}
          <Field label="Connection name"><Input value={label} onChange={(e) => setLabel(e.target.value)} maxLength={120} /></Field>
          {fields.map((f) => (
            <Field key={f.key} label={<>{f.label}{f.optional ? <span className="faint"> (optional)</span> : ''}</>} hint={connection ? `Leave blank to keep the current value${connection.preview?.[f.key] ? ` (${connection.preview[f.key]})` : ''}.` : f.help}>
              <Input type={f.secret ? 'password' : 'text'} autoComplete={f.secret ? 'new-password' : 'off'} placeholder={f.placeholder} value={secret[f.key] ?? ''} onChange={(e) => setSecret((s) => ({ ...s, [f.key]: e.target.value }))} />
            </Field>
          ))}
          <div className="tiny faint row wrap">
            <Icon name="shield" size={12} /> Secrets are encrypted at rest and never shown again.
            {provider.auth?.docsUrl && <a href={provider.auth.docsUrl} target="_blank" rel="noreferrer noopener">Where do I find this?</a>}
          </div>
        </>
      )}
    </Modal>
  );
}

// ------------------------------------------------------------------------------------------------ provider detail

export function ProviderDetail() {
  const { provider: id } = useParams();
  const { can } = useApp();
  const nav = useNavigate();
  const p = useApi<any>(`/providers/${id}`);
  const usage = useApi<any>('/provider-usage');
  const [modal, setModal] = useState<{ connection?: any } | null>(null);
  const confirm = useConfirm();
  const toast = useToast();
  const [testing, setTesting] = useState<string | null>(null);
  if (p.error) return <div className="page"><ErrorBox error={p.error} onRetry={p.reload} /><div className="mt"><Link to="/integrations">← Integrations</Link></div></div>;
  if (!p.data) return <Loading />;
  const prov = p.data;
  const stats = (usage.data?.stats ?? []).find((s: any) => s.provider === prov.id);
  const recent = (usage.data?.recent ?? []).filter((c: any) => c.provider === prov.id).slice(0, 25);
  const test = async (c: any) => {
    setTesting(c.id);
    try {
      const r = await api.post(`/connections/${c.id}/test`);
      toast(r.test?.ok === false ? `Invalid: ${r.test.detail}` : r.test?.ok ? `Valid — ${r.test.detail}` : r.test?.detail ?? 'Checked', r.test?.ok === false ? 'err' : undefined);
      p.reload();
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setTesting(null);
    }
  };
  const remove = async (c: any) => {
    if (!(await confirm({ title: `Delete ${c.label}?`, body: 'Columns, waterfalls, syncs and workflows using this connection fall back to another connection or a platform key, or fail until you reconnect. Syncs bound to it are deleted.', confirmLabel: 'Delete connection', danger: true }))) return;
    try {
      await api.del(`/connections/${c.id}`);
      toast('Connection deleted');
      p.reload();
    } catch (e: any) {
      toast(e.message, 'err');
    }
  };
  const isCustom = prov.id.startsWith('cpv_');
  return (
    <div className="page">
      <div className="small mb"><Link to="/integrations">← Integrations</Link></div>
      <PageHead title={<span className="row wrap">{prov.name} <AvailBadge a={prov.availability} /></span>} sub={<span className="row wrap">{prov.categories.map((c: string) => <Link key={c} to={`/integrations?category=${c}`}><Badge>{CAT_LABEL[c] ?? c}</Badge></Link>)}</span>}>
        {prov.website && <a className="btn" href={prov.website} target="_blank" rel="noreferrer noopener"><Icon name="globe" />Website</a>}
        {isCustom && can('editor') && <Button icon="edit" onClick={() => nav('/integrations?tab=custom')}>Edit definition</Button>}
        {MAILBOX.has(prov.id) ? <Button variant="primary" icon="mail" onClick={() => nav('/mailboxes')}>Open Mailboxes</Button> : prov.auth.type !== 'none' && can('editor') && <Button variant="primary" icon="plus" onClick={() => setModal({})}>{prov.connections?.length ? 'Add connection' : 'Connect'}</Button>}
      </PageHead>
      <div className="col gap-lg">
        <div className="muted" style={{ maxWidth: 760 }}>{prov.description}</div>
        {prov.notes && <Callout tone="warn">{prov.notes}</Callout>}
        {MAILBOX.has(prov.id) && <Callout tone="info">Mailboxes are connected on the <Link to="/mailboxes">Mailboxes</Link> page.</Callout>}
        <div className="grid cols-4">
          <Stat label="Availability" value={<span style={{ fontSize: 16 }}>{AVAIL_LABEL[prov.availability] ?? prov.availability}</span>} sub={prov.availability === 'platform' ? 'Uses the operator key; costs data credits' : prov.availability === 'connected' ? 'Uses your key (BYOK); no data credits' : prov.availability === 'keyless' ? 'Public source' : 'Add a key to use it'} />
          <Stat label="Calls (30 days)" value={fmtNum(stats?.calls ?? 0)} sub={stats ? `${fmtNum(stats.found)} found · ${fmtNum(stats.errors)} errors` : 'No calls yet'} />
          <Stat label="Data credits (30 days)" value={fmtNum(stats?.data_credits ?? 0, 2)} sub={stats?.avg_latency_ms ? `avg ${fmtNum(stats.avg_latency_ms)} ms` : undefined} />
          <Stat label="Rate limit" value={<span style={{ fontSize: 16 }}>{fmtNum(prov.rateLimit?.perMinute)}/min</span>} sub={`${fmtNum(prov.rateLimit?.concurrency)} concurrent`} />
        </div>

        {prov.auth.type !== 'none' && !MAILBOX.has(prov.id) && (
          <Card title="Connections" pad={false} actions={prov.auth.docsUrl && <a href={prov.auth.docsUrl} target="_blank" rel="noreferrer noopener" className="small">API docs</a>}>
            {!prov.connections?.length ? (
              <div className="faint small" style={{ padding: 16 }}>{prov.availability === 'platform' ? 'No workspace connection — calls use the platform key and cost data credits. Add your own key to pay the vendor directly.' : 'Not connected yet.'}</div>
            ) : (
              prov.connections.map((c: any) => (
                <div key={c.id} className="list-item" style={{ alignItems: 'flex-start' }}>
                  <Icon name="key" />
                  <div className="grow">
                    <div className="row wrap"><b>{c.label}</b><StatusBadge status={c.status} /></div>
                    <div className="tiny faint">{Object.entries(c.preview ?? {}).map(([k, v]) => `${k}: ${v}`).join(' · ') || 'no fields'} · added {ago(c.created_at)}{c.last_verified_at ? ` · verified ${ago(c.last_verified_at)}` : ''}</div>
                    {c.last_error && <div className="tiny" style={{ color: c.status === 'invalid' ? 'var(--err)' : 'var(--text-3)' }}>{c.last_error}</div>}
                  </div>
                  {can('editor') && (
                    <div className="row">
                      <Button size="sm" loading={testing === c.id} onClick={() => test(c)}>Test</Button>
                      <Menu align="right" trigger={(open) => <Button size="sm" variant="ghost" iconOnly icon="more" onClick={open} aria-label="Connection actions" />} items={[{ label: 'Rename / update secret', icon: 'edit', onClick: () => setModal({ connection: c }) }, 'sep', { label: 'Delete', icon: 'trash', danger: true, onClick: () => remove(c) }]} />
                    </div>
                  )}
                </div>
              ))
            )}
          </Card>
        )}

        {can('editor') && prov.connections?.length > 0 && prov.capabilities?.messaging && !MAILBOX.has(prov.id) && <SendMessageCard connections={prov.connections} />}
        {can('editor') && prov.connections?.length > 0 && prov.capabilities?.warehouse && <WarehouseImportCard connections={prov.connections} />}

        <Card title={`Operations (${prov.operations.length})`} pad={false}>
          {!prov.operations.length ? <div className="faint small" style={{ padding: 16 }}>{prov.capabilities?.crm || prov.capabilities?.warehouse || prov.capabilities?.ads || prov.capabilities?.messaging ? 'This integration is used through syncs, exports and messaging rather than column operations.' : 'No operations.'}</div> : prov.operations.map((o: any) => (
            <details key={o.id} className="list-item" style={{ display: 'block' }}>
              <summary className="row wrap" style={{ cursor: 'pointer' }}>
                <b>{o.label}</b> <span className="mono tiny faint">{o.id}</span> <Badge tone={o.kind === 'action' ? 'warn' : o.kind === 'ai' ? 'accent' : 'info'}>{o.kind}</Badge>
                <span className="tiny faint" style={{ marginLeft: 'auto' }}>{o.credits ? `${o.credits} data credit${o.credits === 1 ? '' : 's'} on platform key${o.chargeOn === 'attempt' ? ' per attempt' : ' when found'}` : 'no data credits'}</span>
              </summary>
              <div className="col mt">
                <div className="small muted">{o.description}</div>
                {o.provides?.length > 0 && <div className="row wrap tiny"><span className="faint">Provides:</span>{o.provides.map((x: string) => <span key={x} className="chip">{x}</span>)}</div>}
                <div className="grid cols-2">
                  <div>
                    <div className="label mb">Inputs</div>
                    {!o.inputs.length ? <div className="tiny faint">None</div> : o.inputs.map((i: any) => <div key={i.key} className="small"><span className="mono">{i.key}</span>{i.required && <span style={{ color: 'var(--err)' }}> *</span>} <span className="faint">{i.label}{i.type ? ` · ${i.type}` : ''}</span></div>)}
                  </div>
                  <div>
                    <div className="label mb">Outputs</div>
                    {!o.outputs.length ? <div className="tiny faint">None</div> : o.outputs.map((x: any) => <div key={x.key} className="small"><span className="mono">{x.key}</span> <span className="faint">{x.label}{x.type ? ` · ${x.type}` : ''}</span></div>)}
                  </div>
                </div>
              </div>
            </details>
          ))}
        </Card>

        {prov.search?.length > 0 && (
          <Card title="Search" pad={false}>
            {prov.search.map((s: any) => (
              <div key={s.entity} className="list-item" style={{ alignItems: 'flex-start' }}>
                <Icon name="search" />
                <div className="grow"><b>{s.label}</b> <Badge>{s.entity}</Badge><div className="tiny faint">Filters: {s.supports.join(', ') || 'none'} · {s.credits} data credit{s.credits === 1 ? '' : 's'} per record on platform key</div></div>
                <Link to={`/find?entity=${s.entity}`} className="small">Search</Link>
              </div>
            ))}
          </Card>
        )}

        <Card title="Recent calls" pad={false} actions={<Button size="sm" variant="ghost" icon="refresh" onClick={usage.reload}>Refresh</Button>}>
          {usage.error ? <div style={{ padding: 12 }}><ErrorBox error={usage.error} onRetry={usage.reload} /></div> : !usage.data ? <Loading /> : !recent.length ? <div className="faint small" style={{ padding: 16 }}>No calls to {prov.name} yet.</div> : (
            <div className="table-wrap">
              <table className="list">
                <thead><tr><th>When</th><th>Operation</th><th>Status</th><th>Key</th><th className="right">Credits</th><th className="right">Latency</th><th>Error</th></tr></thead>
                <tbody>
                  {recent.map((c: any) => (
                    <tr key={c.id}>
                      <td className="nowrap faint">{ago(c.created_at)}</td>
                      <td className="mono small">{c.operation}</td>
                      <td><StatusBadge status={c.status} /></td>
                      <td className="small">{c.key_source}</td>
                      <td className="right">{fmtNum(c.data_credits, 2)}</td>
                      <td className="right nowrap">{c.latency_ms !== null ? `${fmtNum(c.latency_ms)} ms` : '—'}</td>
                      <td className="small ellipsis" style={{ maxWidth: 260 }} title={c.error ?? ''}>{c.error ?? ''}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </Card>
      </div>
      {modal && <ConnectModal provider={prov} connection={modal.connection} onClose={() => setModal(null)} onDone={p.reload} />}
    </div>
  );
}

function SendMessageCard({ connections }: { connections: any[] }) {
  const [cred, setCred] = useState<string>(connections[0]?.id ?? '');
  const [channel, setChannel] = useState('');
  const [text, setText] = useState('Test message from Nexus');
  const { run, busy } = useAction();
  const send = () => run(() => api.post('/integrations/messages', { credential_id: cred, channel: channel.trim() || undefined, text }), 'Message sent');
  return (
    <Card title="Send a test message">
      <div className="grid cols-3">
        <Field label="Connection"><Select value={cred} onChange={(e) => setCred(e.target.value)} options={connections.map((c) => ({ value: c.id, label: c.label }))} /></Field>
        <Field label="Channel (optional)" hint="Slack channel id or #name; webhooks ignore it."><Input value={channel} onChange={(e) => setChannel(e.target.value)} placeholder="#sales-alerts" /></Field>
        <Field label="Message"><Input value={text} onChange={(e) => setText(e.target.value)} maxLength={4000} /></Field>
      </div>
      <div className="mt"><Button icon="send" loading={busy} disabled={!cred || !text.trim()} onClick={send}>Send</Button></div>
    </Card>
  );
}

function WarehouseImportCard({ connections }: { connections: any[] }) {
  const tree = useApi<any>('/tree');
  const tables = (tree.data?.workbooks ?? []).flatMap((w: any) => w.tables.map((t: any) => ({ value: t.id, label: `${w.name} / ${t.name}` })));
  const [cred, setCred] = useState<string>(connections[0]?.id ?? '');
  const [sql, setSql] = useState('SELECT * FROM my_schema.accounts LIMIT 100');
  const [table, setTable] = useState('');
  const [result, setResult] = useState<any>(null);
  const { run, busy } = useAction();
  const go = async () => {
    const r = await run(() => api.post('/integrations/warehouse/import', { credential_id: cred, sql, table_id: table }));
    if (r) setResult(r);
  };
  return (
    <Card title="Import a query into a table">
      <div className="col">
        <div className="grid cols-2">
          <Field label="Connection"><Select value={cred} onChange={(e) => setCred(e.target.value)} options={connections.map((c) => ({ value: c.id, label: c.label }))} /></Field>
          <Field label="Destination table" hint="Columns are matched by name; missing ones are created.">
            <Select value={table} onChange={(e) => setTable(e.target.value)} placeholder={tree.data ? 'Choose a table' : 'Loading…'} options={tables} />
          </Field>
        </div>
        <Field label="SQL"><textarea className="textarea code" rows={4} value={sql} onChange={(e) => setSql(e.target.value)} maxLength={20000} /></Field>
        <div className="row wrap">
          <Button icon="download" loading={busy} disabled={!cred || !table || !sql.trim()} onClick={go}>Run and import</Button>
          {result && <span className="small">Imported {fmtNum(result.inserted)} rows{result.skippedDuplicates ? `, ${fmtNum(result.skippedDuplicates)} duplicates skipped` : ''}{result.skippedLimit ? `, ${fmtNum(result.skippedLimit)} over the plan row limit` : ''}. <Link to={`/tables/${table}`}>Open table</Link></span>}
        </div>
        <div className="tiny faint">Exports from audiences and tables to this warehouse are on the audience page (More → Export to warehouse).</div>
      </div>
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ logs

function LogsTab() {
  const [level, setLevel] = useState('');
  const [provider, setProvider] = useState('');
  const [open, setOpen] = useState<string | null>(null);
  const providers = useApi<any>('/providers');
  const qs = new URLSearchParams({ ...(level ? { level } : {}), ...(provider ? { provider } : {}) }).toString();
  const logs = useApi<any[]>(`/integrations/logs${qs ? `?${qs}` : ''}`);
  return (
    <Card pad={false} title="Integration logs" actions={<Button size="sm" variant="ghost" icon="refresh" onClick={logs.reload}>Refresh</Button>}>
      <div className="row wrap" style={{ padding: 10, borderBottom: '1px solid var(--border)' }}>
        <div style={{ width: 140 }}><Select sm value={level} onChange={(e) => setLevel(e.target.value)} aria-label="Level" options={[{ value: '', label: 'All levels' }, { value: 'info', label: 'Info' }, { value: 'warn', label: 'Warnings' }, { value: 'error', label: 'Errors' }]} /></div>
        <div style={{ width: 220 }}><Select sm value={provider} onChange={(e) => setProvider(e.target.value)} aria-label="Provider" options={[{ value: '', label: 'All providers' }, ...(providers.data?.providers ?? []).map((p: any) => ({ value: p.id, label: p.name }))]} /></div>
        <span className="tiny faint">Latest 200 entries: sync runs, CRM writes, exports, ad and messaging calls.</span>
      </div>
      {logs.error ? <div style={{ padding: 12 }}><ErrorBox error={logs.error} onRetry={logs.reload} /></div> : !logs.data ? <Loading /> : !logs.data.length ? (
        <Empty icon="history" title="No log entries">{level || provider ? 'Nothing matches these filters.' : 'Sync runs, CRM writes, exports and messages are logged here.'}</Empty>
      ) : (
        <div className="table-wrap" style={{ maxHeight: 640 }}>
          <table className="list">
            <thead><tr><th>When</th><th>Level</th><th>Provider</th><th>Message</th></tr></thead>
            <tbody>
              {logs.data.map((l) => (
                <React.Fragment key={l.id}>
                  <tr className="click" onClick={() => setOpen(open === l.id ? null : l.id)}>
                    <td className="nowrap faint" title={fmtDate(l.created_at)}>{ago(l.created_at)}</td>
                    <td><Badge tone={l.level === 'error' ? 'err' : l.level === 'warn' ? 'warn' : 'info'}>{l.level}</Badge></td>
                    <td className="small">{l.provider}</td>
                    <td className="small" style={{ overflowWrap: 'anywhere' }}>{l.message}</td>
                  </tr>
                  {open === l.id && (
                    <tr><td colSpan={4}><JsonView value={{ ...l.data, credential_id: l.credential_id, sync_id: l.sync_id }} /></td></tr>
                  )}
                </React.Fragment>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Card>
  );
}

// ------------------------------------------------------------------------------------------------ webhooks

function WebhooksTab() {
  const { can } = useApp();
  if (!can('admin')) return <Callout tone="info">Outbound webhooks are managed by workspace admins.</Callout>;
  return <Webhooks />;
}

function Webhooks() {
  const subs = useApi<any>('/webhooks/subscriptions');
  const deliveries = useApi<any[]>('/webhooks/deliveries');
  const [creating, setCreating] = useState(false);
  const confirm = useConfirm();
  const { run } = useAction();
  const remove = async (s: any) => {
    if (!(await confirm({ title: 'Delete this subscription?', body: s.url, confirmLabel: 'Delete', danger: true }))) return;
    if (await run(() => api.del(`/webhooks/subscriptions/${s.id}`), 'Subscription deleted')) {
      subs.reload();
      deliveries.reload();
    }
  };
  return (
    <div className="col gap-lg">
      <Card title="Subscriptions" pad={false} actions={<Button size="sm" variant="primary" icon="plus" onClick={() => setCreating(true)}>Add endpoint</Button>}>
        {subs.error ? <div style={{ padding: 12 }}><ErrorBox error={subs.error} onRetry={subs.reload} /></div> : !subs.data ? <Loading /> : !subs.data.subscriptions.length ? (
          <Empty icon="send" title="No webhook endpoints">Nexus sends JSON to your URL when rows are added, runs finish, signals fire, campaigns get replies and more.</Empty>
        ) : (
          subs.data.subscriptions.map((s: any) => (
            <div key={s.id} className="list-item" style={{ alignItems: 'flex-start' }}>
              <Icon name="send" />
              <div className="grow">
                <div className="mono small" style={{ overflowWrap: 'anywhere' }}>{s.url}</div>
                <div className="row wrap mt">{s.events.map((e: string) => <span key={e} className="chip">{e === '*' ? 'all events' : e}</span>)}</div>
                <div className="tiny faint">Created {ago(s.created_at)} · {s.enabled ? 'enabled' : 'disabled'}</div>
              </div>
              <Button size="sm" variant="ghost" iconOnly icon="trash" onClick={() => remove(s)} aria-label="Delete subscription" />
            </div>
          ))
        )}
      </Card>
      <Card title="Verifying deliveries">
        <div className="small col">
          <div>Each request carries <span className="mono">x-loam-event</span> and <span className="mono">x-loam-signature: t=&lt;unix&gt;,v1=&lt;hex&gt;</span>, where <span className="mono">v1 = hex(HMAC-SHA256(secret, t + "." + raw_body))</span>. Reject requests whose timestamp is older than a few minutes. Failed deliveries are retried with backoff (up to 6 attempts).</div>
        </div>
      </Card>
      <Card title="Recent deliveries" pad={false} actions={<Button size="sm" variant="ghost" icon="refresh" onClick={deliveries.reload}>Refresh</Button>}>
        {deliveries.error ? <div style={{ padding: 12 }}><ErrorBox error={deliveries.error} onRetry={deliveries.reload} /></div> : !deliveries.data ? <Loading /> : !deliveries.data.length ? <div className="faint small" style={{ padding: 16 }}>No deliveries yet.</div> : (
          <div className="table-wrap" style={{ maxHeight: 520 }}>
            <table className="list">
              <thead><tr><th>When</th><th>Event</th><th>Endpoint</th><th>Status</th><th className="right">HTTP</th><th className="right">Attempts</th><th>Error</th></tr></thead>
              <tbody>
                {deliveries.data.map((d) => (
                  <tr key={d.id}>
                    <td className="nowrap faint" title={fmtDate(d.created_at)}>{ago(d.created_at)}</td>
                    <td className="mono small">{d.event}</td>
                    <td className="small ellipsis" style={{ maxWidth: 220 }} title={d.url}>{d.url}</td>
                    <td><StatusBadge status={d.status} /></td>
                    <td className="right">{d.response_status ?? '—'}</td>
                    <td className="right">{d.attempts}</td>
                    <td className="small ellipsis" style={{ maxWidth: 240 }} title={d.last_error ?? ''}>{d.last_error ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </Card>
      {creating && subs.data && <NewWebhookModal events={subs.data.events} onClose={() => setCreating(false)} onDone={subs.reload} />}
    </div>
  );
}

function NewWebhookModal({ events, onClose, onDone }: { events: string[]; onClose: () => void; onDone: () => void }) {
  const [url, setUrl] = useState('');
  const [picked, setPicked] = useState<Set<string>>(new Set());
  const [created, setCreated] = useState<any>(null);
  const { run, busy } = useAction();
  const allEvents = picked.has('*');
  const toggle = (e: string) => setPicked((p) => {
    const n = new Set(p);
    n.has(e) ? n.delete(e) : n.add(e);
    return n;
  });
  const valid = /^https?:\/\/.+/.test(url.trim()) && picked.size > 0;
  const go = async () => {
    const r = await run(() => api.post('/webhooks/subscriptions', { url: url.trim(), events: allEvents ? ['*'] : [...picked] }));
    if (r) {
      setCreated(r);
      onDone();
    }
  };
  return (
    <Modal title={created ? 'Endpoint added' : 'Add a webhook endpoint'} onClose={onClose} footer={created ? <Button variant="primary" onClick={onClose}>I've saved the secret</Button> : <><Button onClick={onClose}>Cancel</Button><Button variant="primary" loading={busy} disabled={!valid} onClick={go}>Add endpoint</Button></>}>
      {created ? (
        <div className="col">
          <Callout tone="warn">Copy the signing secret now — it is shown only once.</Callout>
          <div className="row"><code className="grow" style={{ overflowWrap: 'anywhere', padding: 8, background: 'var(--surface-2)', borderRadius: 6 }}>{created.secret}</code><CopyButton text={created.secret} /></div>
          <div className="small muted">Deliveries to <span className="mono">{created.url}</span> are signed with this secret.</div>
        </div>
      ) : (
        <>
          <Field label="Endpoint URL" hint="Must be publicly reachable; private and internal addresses are blocked."><Input autoFocus value={url} onChange={(e) => setUrl(e.target.value)} placeholder="https://example.com/hooks/nexus" /></Field>
          <Field label="Events">
            <div className="col" style={{ gap: 6 }}>
              <Checkbox checked={allEvents} onChange={() => toggle('*')} label={<b>All events (including future ones)</b>} />
              {!allEvents && events.map((e) => <Checkbox key={e} checked={picked.has(e)} onChange={() => toggle(e)} label={<span className="mono small">{e}</span>} />)}
            </div>
          </Field>
        </>
      )}
    </Modal>
  );
}
