// Workspace & account settings: general, profile, members & roles, API keys, knowledge base, audit log,
// workspaces and operations (queue, dead jobs, API performance).
import React, { useEffect, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router-dom';
import type { PageRoute } from '../main.tsx';
import { api, raw, useApi, fmtDate, ago, fmtNum } from '../api.ts';
import { useApp, useTheme } from '../ctx.tsx';
import { Button, Input, Select, Field, Textarea, Tabs, Card, Badge, StatusBadge, Modal, Callout, CopyButton, Switch, JsonView, Seg, Empty, ErrorBox, Loading, Pager, useAction, useConfirm, useToast } from '../ui.tsx';

const TABS = [
  { id: 'general', label: 'General', min: 'viewer' },
  { id: 'api', label: 'API keys', min: 'admin' },
  { id: 'providers', label: 'Provider access', min: 'admin' },
  { id: 'knowledge', label: 'Knowledge base', min: 'viewer' },
  { id: 'audit', label: 'Audit log', min: 'admin' },
  { id: 'ops', label: 'Operations', min: 'admin' },
];

function Settings() {
  const [q, setQ] = useSearchParams();
  const { can } = useApp();
  const tab = q.get('tab') ?? 'general';
  const tabs = TABS.filter((t) => can(t.min as any));
  return (
    <div className="page">
      <div className="page-head"><div><h1>Growth settings</h1></div></div>
      <Tabs tabs={tabs} value={tab} onChange={(t) => setQ({ tab: t })} />
      {tab === 'general' && <General />}
      {tab === 'api' && <ApiKeys />}
      {tab === 'providers' && <ProviderAccess />}
      {tab === 'knowledge' && <Knowledge />}
      {tab === 'audit' && <Audit />}
      {tab === 'ops' && <Ops />}
    </div>
  );
}

function General() {
  const { ws, refreshWs, can } = useApp();
  const nav = useNavigate();
  const confirm = useConfirm();
  const { run, busy } = useAction();
  const [s, setS] = useState<any>(() => ({ name: ws.name, ...ws.settings }));
  const editable = can('admin');
  const save = () =>
    run(async () => {
      const { name, timezone, enrichment_reuse_days, data_retention_days, ai_provider, company_address } = s;
      await api.patch('', { name, settings: { timezone, enrichment_reuse_days: Number(enrichment_reuse_days), data_retention_days: data_retention_days ? Number(data_retention_days) : null, ai_provider: ai_provider || null, company_address } });
      await refreshWs();
    }, 'Settings saved');
  return (
    <div className="col gap-lg" style={{ maxWidth: 720 }}>
      <Card title="Workspace">
        <div className="col">
          <Field label="Name"><Input disabled={!editable} value={s.name} onChange={(e) => setS({ ...s, name: e.target.value })} /></Field>
          <Field label="Timezone" hint="Used for schedules and reports"><Input disabled={!editable} value={s.timezone ?? 'UTC'} onChange={(e) => setS({ ...s, timezone: e.target.value })} /></Field>
        </div>
      </Card>
      <Card title="AI & data">
        <div className="col">
          <Field label="Default AI provider"><Select disabled={!editable} value={s.ai_provider ?? ''} onChange={(e) => setS({ ...s, ai_provider: e.target.value })} options={[{ value: '', label: 'Automatic (first connected)' }, { value: 'anthropic', label: 'Anthropic Claude' }, { value: 'openai', label: 'OpenAI' }, { value: 'google', label: 'Google Gemini' }]} /></Field>
          <Field label="Reuse saved enrichment results for" hint="Identical lookups inside this window reuse the stored result: no data credits, one action"><Select disabled={!editable} value={String(s.enrichment_reuse_days ?? 30)} onChange={(e) => setS({ ...s, enrichment_reuse_days: e.target.value })} options={[{ value: '0', label: 'Never reuse' }, { value: '7', label: '7 days' }, { value: '30', label: '30 days' }, { value: '60', label: '60 days' }, { value: '90', label: '90 days' }]} /></Field>
          <Field label="Data retention (days)" hint="Rows, messages, runs and signals older than this are deleted automatically. Leave blank to keep data indefinitely."><Input disabled={!editable} type="number" min={1} value={s.data_retention_days ?? ''} onChange={(e) => setS({ ...s, data_retention_days: e.target.value })} /></Field>
        </div>
      </Card>
      {editable && <div><Button variant="primary" loading={busy} onClick={save}>Save changes</Button></div>}
    </div>
  );
}

// Admins switch providers off for the workspace; disabled providers behave as "not connected" everywhere
// (enrichment pickers, waterfalls, agents, signals) and their calls fail with a clear message.
function ProviderAccess() {
  const { ws, refreshWs } = useApp();
  const providers = useApi<any>('/providers');
  const { run, busy } = useAction();
  const [off, setOff] = useState<Set<string>>(() => new Set(ws.settings?.disabled_providers ?? []));
  const [q, setQ] = useState('');
  if (providers.error) return <ErrorBox error={providers.error} onRetry={providers.reload} />;
  if (!providers.data) return <Loading />;
  const list: any[] = providers.data.providers.filter((p: any) => !q.trim() || `${p.name} ${p.categories.join(' ')}`.toLowerCase().includes(q.trim().toLowerCase()));
  const toggle = (id: string, enabled: boolean) => {
    const next = new Set(off);
    enabled ? next.delete(id) : next.add(id);
    setOff(next);
  };
  const save = () =>
    run(async () => {
      await api.patch('', { settings: { disabled_providers: [...off] } });
      await refreshWs();
      providers.reload();
    }, 'Provider access saved');
  return (
    <div className="col gap-lg" style={{ maxWidth: 820 }}>
      <Callout>Switched-off providers cannot be picked in new columns and existing columns that use them stop with “disabled by an admin”. Stored connections are kept.</Callout>
      <div className="row between wrap">
        <div style={{ width: 280, maxWidth: '100%' }}><Input sm placeholder="Filter providers" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Filter providers" /></div>
        <div className="row"><span className="small muted">{fmtNum(off.size)} switched off</span><Button variant="primary" loading={busy} onClick={save}>Save</Button></div>
      </div>
      <Card>
        <div className="col" style={{ gap: 0 }}>
          {list.map((p) => (
            <div key={p.id} className="row between" style={{ padding: '8px 0', borderBottom: '1px solid var(--border)' }}>
              <div className="col" style={{ gap: 2, minWidth: 0 }}>
                <b className="ellipsis">{p.name}</b>
                <span className="small faint">{p.categories.join(' · ')}</span>
              </div>
              <Switch on={!off.has(p.id)} onChange={(v) => toggle(p.id, v)} label={<span className="small">{off.has(p.id) ? 'Off' : 'On'}</span>} />
            </div>
          ))}
        </div>
      </Card>
    </div>
  );
}

function Profile() {
  const { me, refreshMe } = useApp();
  const [theme, setTheme] = useTheme();
  const { run, busy } = useAction();
  const [name, setName] = useState(me?.user.name ?? '');
  const [pw, setPw] = useState({ current: '', next: '' });
  return (
    <div className="col gap-lg" style={{ maxWidth: 560 }}>
      <Card title="Profile">
        <div className="col">
          <Field label="Email"><Input disabled value={me?.user.email} /></Field>
          {!me?.user.email_verified_at && <Callout tone="warn">Your email isn't verified. <a href="#" onClick={(e) => { e.preventDefault(); run(() => raw.post('/api/auth/verify-email/resend'), 'Verification email sent'); }}>Resend verification</a></Callout>}
          <Field label="Name"><Input value={name} onChange={(e) => setName(e.target.value)} /></Field>
          <div><Button loading={busy} onClick={() => run(async () => { await raw.patch('/api/auth/me', { name }); await refreshMe(); }, 'Profile saved')}>Save</Button></div>
        </div>
      </Card>
      <Card title="Password">
        <div className="col">
          <Field label="Current password"><Input type="password" autoComplete="current-password" value={pw.current} onChange={(e) => setPw({ ...pw, current: e.target.value })} /></Field>
          <Field label="New password" hint="At least 10 characters. Other sessions are signed out."><Input type="password" autoComplete="new-password" value={pw.next} onChange={(e) => setPw({ ...pw, next: e.target.value })} /></Field>
          <div><Button loading={busy} disabled={pw.next.length < 10} onClick={() => run(async () => { await raw.patch('/api/auth/me', { current_password: pw.current, new_password: pw.next }); setPw({ current: '', next: '' }); }, 'Password updated')}>Change password</Button></div>
        </div>
      </Card>
    </div>
  );
}

const ROLE_HELP: Record<string, string> = {
  owner: 'Everything, including billing plan changes and deleting the workspace',
  admin: 'Manage members, API keys, webhooks, budgets and settings',
  editor: 'Build and run tables, agents, workflows, signals and campaigns',
  viewer: 'Read-only access',
};

function Members() {
  const { me, can, ws } = useApp();
  const { data, error, reload } = useApi<any>('/members');
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const [inv, setInv] = useState({ email: '', role: 'editor' });
  const [link, setLink] = useState<string | null>(null);
  if (error) return <ErrorBox error={error} onRetry={reload} />;
  if (!data) return <Loading />;
  return (
    <div className="col gap-lg">
      {can('admin') && (
        <Card title="Invite a teammate">
          <div className="row wrap">
            <Input type="email" placeholder="name@company.com" value={inv.email} onChange={(e) => setInv({ ...inv, email: e.target.value })} style={{ maxWidth: 320 }} />
            <Select value={inv.role} onChange={(e) => setInv({ ...inv, role: e.target.value })} options={['viewer', 'editor', ...(can('owner') ? ['admin'] : [])]} style={{ width: 130 }} />
            <Button variant="primary" loading={busy} disabled={!inv.email} onClick={() => run(async () => { const r = await api.post('/invitations', inv); setLink(r.link); setInv({ email: '', role: inv.role }); reload(); }, 'Invitation sent')}>Send invite</Button>
          </div>
          <div className="tiny faint mt">{ws.plan.name} plan: {data.members.length} of {ws.plan.seats} seats used. {ROLE_HELP[inv.role]}.</div>
          {link && <Callout tone="ok">Invitation link (also emailed): <span className="mono small">{link}</span> <CopyButton text={link} /></Callout>}
        </Card>
      )}
      <Card title="Members" pad={false}>
        <table className="list">
          <thead><tr><th>Member</th><th>Role</th><th>Last active</th><th /></tr></thead>
          <tbody>
            {data.members.map((m: any) => (
              <tr key={m.id}>
                <td><b>{m.name || m.email}</b><div className="tiny faint">{m.email}</div></td>
                <td>
                  {can('admin') && m.user_id !== me?.user.id ? (
                    <Select sm value={m.role} onChange={(e) => run(() => api.patch(`/members/${m.id}`, { role: e.target.value }).then(reload), 'Role updated')} options={[...(can('owner') ? ['owner', 'admin'] : m.role === 'owner' || m.role === 'admin' ? [m.role] : []), 'editor', 'viewer']} style={{ width: 120 }} />
                  ) : <Badge tone={m.role === 'owner' ? 'accent' : undefined}>{m.role}</Badge>}
                </td>
                <td className="small muted">{ago(m.last_login_at)}</td>
                <td className="right">
                  {m.user_id === me?.user.id ? (
                    <Button size="sm" onClick={async () => { if (await confirm({ title: 'Leave workspace?', danger: true, confirmLabel: 'Leave' })) run(async () => { await api.post('/leave'); window.location.href = '/'; }); }}>Leave</Button>
                  ) : can('admin') ? (
                    <Button size="sm" variant="danger" onClick={async () => { if (await confirm({ title: `Remove ${m.email}?`, body: 'They lose access immediately.', danger: true, confirmLabel: 'Remove' })) run(() => api.del(`/members/${m.id}`).then(reload), 'Member removed'); }}>Remove</Button>
                  ) : null}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </Card>
      {can('admin') && data.invitations.filter((i: any) => !i.accepted_at && !i.revoked_at).length > 0 && (
        <Card title="Pending invitations" pad={false}>
          {data.invitations.filter((i: any) => !i.accepted_at && !i.revoked_at).map((i: any) => (
            <div key={i.id} className="list-item">
              <div className="grow"><b>{i.email}</b> <Badge>{i.role}</Badge><div className="tiny faint">sent {ago(i.created_at)} · expires {fmtDate(i.expires_at)}</div></div>
              <Button size="sm" onClick={() => run(() => api.del(`/invitations/${i.id}`).then(reload), 'Invitation revoked')}>Revoke</Button>
            </div>
          ))}
        </Card>
      )}
      <Card title="What each role can do">
        <div className="col small">{Object.entries(ROLE_HELP).map(([r, h]) => <div key={r}><Badge>{r}</Badge> <span className="muted">{h}</span></div>)}</div>
      </Card>
    </div>
  );
}

function ApiKeys() {
  const { data, reload } = useApi<any[]>('/api-keys');
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const [form, setForm] = useState({ name: '', role: 'editor' });
  const [secret, setSecret] = useState<string | null>(null);
  return (
    <div className="col gap-lg">
      <Card title="Create an API key">
        <div className="row wrap">
          <Input placeholder="Key name (e.g. Zapier, data team)" value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} style={{ maxWidth: 300 }} />
          <Select value={form.role} onChange={(e) => setForm({ ...form, role: e.target.value })} options={['viewer', 'editor', 'admin']} style={{ width: 120 }} />
          <Button variant="primary" loading={busy} disabled={!form.name} onClick={() => run(async () => { const k = await api.post('/api-keys', form); setSecret(k.secret); setForm({ name: '', role: form.role }); reload(); })}>Create key</Button>
        </div>
        {secret && <Callout tone="warn">Copy this key now — it won't be shown again: <span className="mono small">{secret}</span> <CopyButton text={secret} /></Callout>}
        <div className="tiny faint mt">Use it as <span className="mono">Authorization: Bearer lk_…</span>. See the <a href="/docs/api">API reference</a>.</div>
      </Card>
      <Card title="Keys" pad={false}>
        {!data?.length ? <Empty icon="key" title="No API keys" /> : (
          <table className="list">
            <thead><tr><th>Name</th><th>Prefix</th><th>Role</th><th>Created</th><th>Last used</th><th /></tr></thead>
            <tbody>
              {data.map((k) => (
                <tr key={k.id} style={{ opacity: k.revoked_at ? 0.5 : 1 }}>
                  <td className="bold">{k.name}</td><td className="mono small">{k.prefix}…</td><td><Badge>{k.role}</Badge></td><td className="small">{fmtDate(k.created_at, false)}</td><td className="small">{ago(k.last_used_at)}</td>
                  <td className="right">{k.revoked_at ? <Badge>revoked</Badge> : <Button size="sm" variant="danger" onClick={async () => { if (await confirm({ title: `Revoke “${k.name}”?`, body: 'Requests using it will fail immediately.', danger: true, confirmLabel: 'Revoke' })) run(() => api.del(`/api-keys/${k.id}`).then(reload), 'Key revoked'); }}>Revoke</Button>}</td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </Card>
    </div>
  );
}

function Knowledge() {
  const { can } = useApp();
  const { data, reload } = useApi<any[]>('/knowledge');
  const { run, busy } = useAction();
  const confirm = useConfirm();
  const [edit, setEdit] = useState<any>(null);
  return (
    <div className="col gap-lg">
      <Callout>Research agents, account agents and the assistant read these documents: your ICP, personas, playbooks and research methodologies.</Callout>
      {can('editor') && <div><Button variant="primary" icon="plus" onClick={() => setEdit({ title: '', kind: 'icp', content: '', tags: [] })}>New document</Button></div>}
      <div className="grid cols-2">
        {(data ?? []).map((d) => (
          <Card key={d.id} title={<>{d.title} <Badge>{d.kind}</Badge></>} actions={can('editor') ? <><Button size="sm" onClick={() => setEdit(d)}>Edit</Button><Button size="sm" variant="ghost" iconOnly icon="trash" onClick={async () => { if (await confirm({ title: `Delete “${d.title}”?`, danger: true })) run(() => api.del(`/knowledge/${d.id}`).then(reload)); }} /></> : undefined}>
            <div className="small muted" style={{ whiteSpace: 'pre-wrap', maxHeight: 160, overflow: 'hidden' }}>{d.content}</div>
            <div className="tiny faint mt">Updated {ago(d.updated_at)}</div>
          </Card>
        ))}
      </div>
      {!data?.length && <div className="card"><Empty icon="book" title="No documents yet">Describe your ideal customer profile so agents can qualify accounts against it.</Empty></div>}
      {edit && (
        <Modal title={edit.id ? 'Edit document' : 'New document'} size="lg" onClose={() => setEdit(null)} footer={<><Button onClick={() => setEdit(null)}>Cancel</Button><Button variant="primary" loading={busy} disabled={!edit.title} onClick={() => run(async () => { const body = { title: edit.title, kind: edit.kind, content: edit.content, tags: edit.tags ?? [] }; if (edit.id) await api.put(`/knowledge/${edit.id}`, body); else await api.post('/knowledge', body); setEdit(null); reload(); }, 'Saved')}>Save</Button></>}>
          <div className="grid cols-2">
            <Field label="Title"><Input value={edit.title} onChange={(e) => setEdit({ ...edit, title: e.target.value })} /></Field>
            <Field label="Kind"><Select value={edit.kind} onChange={(e) => setEdit({ ...edit, kind: e.target.value })} options={['icp', 'persona', 'playbook', 'methodology', 'note']} /></Field>
          </div>
          <Field label="Content"><Textarea rows={14} value={edit.content} onChange={(e) => setEdit({ ...edit, content: e.target.value })} /></Field>
        </Modal>
      )}
    </div>
  );
}

function Audit() {
  const [f, setF] = useState({ action: '', offset: 0 });
  const { data } = useApi<any>(`/audit-logs?limit=50&offset=${f.offset}${f.action ? `&action=${encodeURIComponent(f.action)}` : ''}`, [f.action, f.offset]);
  return (
    <Card title="Audit log" actions={<Input sm placeholder="Filter by action prefix (e.g. member.)" value={f.action} onChange={(e) => setF({ action: e.target.value, offset: 0 })} style={{ width: 260 }} />} pad={false}>
      {!data ? <Loading /> : (
        <>
          <div className="table-wrap">
            <table className="list">
              <thead><tr><th>When</th><th>Actor</th><th>Action</th><th>Target</th><th>Details</th><th>IP</th></tr></thead>
              <tbody>
                {data.items.map((a: any) => (
                  <tr key={a.id}>
                    <td className="small nowrap">{fmtDate(a.created_at)}</td>
                    <td className="small">{a.actor_email ?? `${a.actor_type}${a.actor_id ? `:${a.actor_id.slice(-6)}` : ''}`}</td>
                    <td className="mono small">{a.action}</td>
                    <td className="small">{a.target_type ? `${a.target_type}:${String(a.target_id).slice(-8)}` : '—'}</td>
                    <td className="small muted" style={{ maxWidth: 320 }}><span className="ellipsis" style={{ display: 'block' }} title={JSON.stringify(a.data)}>{Object.keys(a.data ?? {}).length ? JSON.stringify(a.data) : ''}</span></td>
                    <td className="tiny faint">{a.ip ?? ''}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <Pager total={data.total} limit={50} offset={f.offset} onChange={(o) => setF({ ...f, offset: o })} />
        </>
      )}
    </Card>
  );
}

function Workspaces() {
  const { me, switchWorkspace, refreshMe, ws } = useApp();
  const { run, busy } = useAction();
  const [name, setName] = useState('');
  return (
    <div className="col gap-lg" style={{ maxWidth: 640 }}>
      <Card title="Your workspaces" pad={false}>
        {me?.workspaces.map((w) => (
          <div key={w.id} className="list-item">
            <div className="grow"><b>{w.name}</b> <Badge>{w.role}</Badge><div className="tiny faint">{w.plan_id} plan</div></div>
            {w.id === ws?.id ? <Badge tone="accent">current</Badge> : <Button size="sm" onClick={() => switchWorkspace(w.id)}>Switch</Button>}
          </div>
        ))}
      </Card>
      <Card title="Create a workspace">
        <div className="row"><Input placeholder="Workspace name" value={name} onChange={(e) => setName(e.target.value)} /><Button variant="primary" loading={busy} disabled={!name} onClick={() => run(async () => { const w = await api.post('/workspaces', { name }); await refreshMe(); switchWorkspace(w.id); setName(''); }, 'Workspace created')}>Create</Button></div>
        <div className="tiny faint mt">Each workspace has its own data, members, connections, credits and billing.</div>
      </Card>
    </div>
  );
}

function Ops() {
  const jobs = useApi<any>('/ops/jobs');
  const metrics = useApi<any[]>('/ops/metrics');
  const { run } = useAction();
  return (
    <div className="col gap-lg">
      <Card title="Background jobs" actions={<Button size="sm" icon="refresh" onClick={jobs.reload}>Refresh</Button>}>
        {!jobs.data ? <Loading /> : (
          <div className="col">
            <div className="row wrap">{jobs.data.byStatus.map((s: any) => <Badge key={s.status} tone={s.status === 'dead' ? 'err' : s.status === 'running' ? 'info' : undefined}>{s.status}: {fmtNum(s.n)}</Badge>)}<span className="tiny faint">worker {jobs.data.worker} · {jobs.data.running}/{jobs.data.concurrency} running</span></div>
            {Object.keys(jobs.data.rate_limits ?? {}).length > 0 && (
              <div className="small"><b>Provider rate limits</b>{Object.entries(jobs.data.rate_limits).map(([k, v]: any) => <div key={k} className="tiny muted mono">{k}: {v.tokens}/{v.perMinute} tokens · {v.active}/{v.concurrency} in flight</div>)}</div>
            )}
            <b className="small">Failed jobs (after retries)</b>
            {!jobs.data.dead.length ? <div className="tiny faint">None</div> : jobs.data.dead.map((j: any) => (
              <div key={j.id} className="list-item">
                <span className="mono small">{j.type}</span><span className="small muted grow ellipsis" title={j.last_error}>{j.last_error}</span><span className="tiny faint">{ago(j.finished_at)}</span>
                <Button size="sm" onClick={() => run(() => api.post(`/ops/jobs/${j.id}/retry`).then(jobs.reload), 'Job requeued')}>Retry</Button>
              </div>
            ))}
          </div>
        )}
      </Card>
      <Card title="API performance (24h)" pad={false}>
        <div className="table-wrap" style={{ maxHeight: 420 }}>
          <table className="list">
            <thead><tr><th>Route</th><th>Requests</th><th>Errors</th><th>Avg ms</th><th>Max ms</th></tr></thead>
            <tbody>{(metrics.data ?? []).map((m) => <tr key={m.route}><td className="mono small">{m.route}</td><td>{fmtNum(m.requests)}</td><td>{m.errors ? <Badge tone="err">{m.errors}</Badge> : 0}</td><td>{m.avg_ms}</td><td>{m.max_ms}</td></tr>)}</tbody>
          </table>
        </div>
      </Card>
    </div>
  );
}

export const routes: PageRoute[] = [{ path: '/settings', element: <Settings /> }];
