// Account agents: programs list and editor, and the program page with account states (run one / run all),
// the decisions feed and the approvals queue for external actions (deep link ?decision=<id>).
import React, { useEffect, useMemo, useState } from 'react';
import { Link, useNavigate, useParams, useSearchParams } from 'react-router-dom';
import { api, useApi, fmtNum, fmtDate, ago } from '../../api.ts';
import { useApp } from '../../ctx.tsx';
import { Button, Input, Select, Field, Textarea, Switch, Checkbox, Tabs, Drawer, Menu, Card, Callout, Badge, StatusBadge, Empty, ErrorBox, Loading, JsonView, KV, useAction, useConfirm, useToast } from '../../ui.tsx';
import { TIMEZONES, isTimezone, BackLink } from './common.tsx';

const CRON_PRESETS = [
  { value: '', label: 'Manual only' },
  { value: '0 8 * * 1-5', label: 'Weekdays at 08:00' },
  { value: '0 8 * * *', label: 'Every day at 08:00' },
  { value: '0 8 * * 1', label: 'Mondays at 08:00' },
  { value: '0 8 1 * *', label: 'Monthly on the 1st' },
];

// ------------------------------------------------------------------------------------------------ list

export function AccountAgents() {
  const { can } = useApp();
  const nav = useNavigate();
  const list = useApi<{ programs: any[]; actions: Record<string, any> }>('/account-agents');
  const [creating, setCreating] = useState(false);
  const rows = list.data?.programs ?? [];
  return (
    <div className="page">
      <div className="page-head">
        <div>
          <h1>Account agents</h1>
          <div className="sub">A persistent AI agent per company in an audience. Each run reads the account's record, people, signals, email history and its own memory, then records a summary, priority, next step and proposed actions. External actions wait for your approval.</div>
        </div>
        {can('editor') && <Button variant="primary" icon="plus" disabled={!list.data} onClick={() => setCreating(true)}>New account agent</Button>}
      </div>
      <ErrorBox error={list.error} onRetry={list.reload} />
      {list.loading && !list.data ? (
        <Loading />
      ) : !rows.length && !list.error ? (
        <div className="card">
          <Empty icon="target" title="No account agents yet" action={can('editor') ? <Button variant="primary" onClick={() => setCreating(true)}>Create an account agent</Button> : undefined}>
            Pick a company audience, describe what the agent should watch for, choose the actions it may take and the fields it keeps up to date. Run it on demand, on a schedule or whenever a signal fires.
          </Empty>
        </div>
      ) : (
        rows.length > 0 && (
          <div className="card table-wrap">
            <table className="list">
              <thead>
                <tr>
                  <th>Program</th>
                  <th className="hide-sm">Audience</th>
                  <th className="right">Accounts</th>
                  <th className="right">Pending approvals</th>
                  <th className="hide-sm">Runs</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((p) => (
                  <tr key={p.id} className="click" onClick={() => nav(`/account-agents/${p.id}`)}>
                    <td>
                      <div className="row wrap">
                        <span className="bold">{p.name}</span>
                        {!p.enabled && <Badge>disabled</Badge>}
                      </div>
                      <div className="tiny faint">{p.allowed_actions.length} allowed action{p.allowed_actions.length === 1 ? '' : 's'}{p.config?.model ? ` · ${p.config.model}` : ''}</div>
                    </td>
                    <td className="hide-sm small">{p.audience_name ?? <span className="faint">No audience</span>}</td>
                    <td className="right">{fmtNum(p.accounts)}</td>
                    <td className="right">{p.pending ? <Badge tone="warn">{fmtNum(p.pending)}</Badge> : <span className="faint">0</span>}</td>
                    <td className="hide-sm small muted">
                      {[p.config?.schedule ? CRON_PRESETS.find((c) => c.value === p.config.schedule)?.label ?? p.config.schedule : 'Manual', p.config?.run_on_signal ? 'on signals' : null].filter(Boolean).join(' · ')}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
      {creating && list.data && <ProgramForm program={null} actions={list.data.actions} onClose={() => setCreating(false)} onSaved={(p) => nav(`/account-agents/${p.id}`)} />}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ form

function ProgramForm({ program, actions, onClose, onSaved }: { program: any | null; actions: Record<string, any>; onClose: () => void; onSaved: (p: any) => void }) {
  const c = program?.config ?? {};
  const [name, setName] = useState(program?.name ?? '');
  const [audienceId, setAudienceId] = useState(program?.audience_id ?? '');
  const [instructions, setInstructions] = useState(program?.instructions ?? '');
  const [allowed, setAllowed] = useState<string[]>(program?.allowed_actions ?? ['update_fields', 'add_note', 'notify_owner']);
  const [requireApproval, setRequireApproval] = useState(c.require_approval !== false);
  const [autoExec, setAutoExec] = useState<string[]>(c.auto_execute ?? []);
  const [fields, setFields] = useState<any[]>((c.fields ?? []).map((f: any) => ({ ...f, enum: (f.enum ?? []).join(', ') })));
  const [provider, setProvider] = useState(c.provider ?? '');
  const [model, setModel] = useState(c.model ?? '');
  const [maxSteps, setMaxSteps] = useState<number | string>(c.max_steps ?? 6);
  const [schedule, setSchedule] = useState(c.schedule ?? '');
  const [timezone, setTimezone] = useState(c.timezone ?? (Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'));
  const [runOnSignal, setRunOnSignal] = useState(!!c.run_on_signal);
  const [enabled, setEnabled] = useState(program ? !!program.enabled : true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const audiences = useApi<any[]>('/audiences');
  const providers = useApi<any>('/providers');
  const ai = (providers.data?.providers ?? []).filter((p: any) => (p.categories ?? []).includes('ai'));
  const models: any[] = provider ? providers.data?.ai_models?.[provider] ?? [] : [];
  const anyAi = ai.some((p: any) => p.availability !== 'not_configured');
  const companyAudiences = (audiences.data ?? []).filter((a) => a.entity === 'companies');
  const external = Object.entries(actions).filter(([k, a]: [string, any]) => a.external && allowed.includes(k));

  const problems: string[] = [];
  if (!name.trim()) problems.push('Name is required');
  if (schedule && !isTimezone(timezone)) problems.push('Unknown timezone');
  fields.forEach((f, i) => {
    if (!/^[a-z][a-z0-9_]*$/.test(f.key)) problems.push(`Field ${i + 1}: key must be lowercase snake_case`);
  });
  if (new Set(fields.map((f) => f.key)).size !== fields.length) problems.push('Field keys must be unique');

  const save = async () => {
    setBusy(true);
    setError(null);
    const body = {
      name: name.trim(),
      audience_id: audienceId || null,
      instructions,
      allowed_actions: allowed,
      config: {
        provider: provider || null,
        model: model || null,
        schedule: schedule.trim() || null,
        timezone,
        run_on_signal: runOnSignal,
        require_approval: requireApproval,
        auto_execute: autoExec.filter((a) => allowed.includes(a)),
        max_steps: Math.max(1, Math.min(15, Number(maxSteps) || 6)),
        fields: fields.map((f) => ({ key: f.key, type: f.type, ...(f.description?.trim() ? { description: f.description.trim() } : {}), ...(f.type === 'string' && f.enum.trim() ? { enum: f.enum.split(',').map((x: string) => x.trim()).filter(Boolean) } : {}) })),
      },
      enabled,
    };
    try {
      const p = program ? await api.put(`/account-agents/${program.id}`, body) : await api.post('/account-agents', body);
      onSaved(p);
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <Drawer
      title={program ? `Edit ${program.name}` : 'New account agent'}
      wide
      onClose={onClose}
      footer={
        <>
          {problems.length > 0 && <span className="small muted grow">{problems[0]}</span>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={problems.length > 0} onClick={save}>{program ? 'Save' : 'Create'}</Button>
        </>
      }
    >
      {providers.data && !anyAi && (
        <Callout tone="warn">Account agents need an AI model connection. <Link to="/integrations?category=ai">Connect Anthropic, OpenAI or Google</Link>.</Callout>
      )}
      <Field label="Name">
        <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} placeholder="Enterprise expansion watch" />
      </Field>
      <Field label="Company audience" hint={audiences.data && !companyAudiences.length ? <>No company audiences yet. <Link to="/audiences">Create one</Link>.</> : 'Every company in the audience gets its own agent memory. New members are added on each run.'}>
        {audiences.error ? <ErrorBox error={audiences.error} onRetry={audiences.reload} /> : <Select value={audienceId} onChange={(e) => setAudienceId(e.target.value)} placeholder={audiences.loading ? 'Loading…' : 'No audience'} options={companyAudiences.map((a) => ({ value: a.id, label: a.name }))} />}
      </Field>
      <Field label="Instructions" hint="What to watch for, how to prioritize and when to act. Your workspace ICP and playbooks are included automatically.">
        <Textarea rows={6} maxLength={20_000} value={instructions} onChange={(e) => setInstructions(e.target.value)} placeholder="Prioritize accounts that are hiring sales leaders or just raised. Recommend one concrete next step for the owner." />
      </Field>

      <Card title="Allowed actions">
        <div className="col" style={{ gap: 8 }}>
          {Object.entries(actions).map(([k, a]: [string, any]) => (
            <Checkbox
              key={k}
              checked={allowed.includes(k)}
              onChange={(v) => setAllowed(v ? [...allowed, k] : allowed.filter((x) => x !== k))}
              label={
                <span>
                  <span className="row wrap" style={{ display: 'inline-flex' }}>
                    <b className="small">{a.label}</b>
                    {a.external ? <Badge tone="warn">external</Badge> : <Badge>internal</Badge>}
                  </span>
                  <div className="tiny faint">{a.description}</div>
                </span>
              }
            />
          ))}
          <hr />
          <Switch on={requireApproval} onChange={setRequireApproval} label={<span className="small">External actions require human approval</span>} />
          {requireApproval && external.length > 0 && (
            <div className="col" style={{ gap: 4, paddingLeft: 40 }}>
              <div className="tiny muted">Run these without approval:</div>
              {external.map(([k, a]: [string, any]) => (
                <Checkbox key={k} checked={autoExec.includes(k)} onChange={(v) => setAutoExec(v ? [...autoExec, k] : autoExec.filter((x) => x !== k))} label={<span className="small">{a.label}</span>} />
              ))}
            </div>
          )}
          {!requireApproval && external.length > 0 && <div className="tiny" style={{ color: 'var(--warn)' }}>External actions ({external.map(([, a]: [string, any]) => a.label).join(', ')}) will run immediately.</div>}
          <div className="tiny faint">Internal actions always run immediately. Every decision and action is audited.</div>
        </div>
      </Card>

      <Card title="Fields the agent maintains" actions={fields.length < 30 ? <Button size="sm" icon="plus" onClick={() => setFields([...fields, { key: '', type: 'string', description: '', enum: '' }])}>Add field</Button> : undefined}>
        <div className="col" style={{ gap: 10 }}>
          <div className="small muted">Typed values written to the company record when "Update account fields" is allowed.</div>
          {!fields.length && <div className="small faint">No fields.</div>}
          {fields.map((f, i) => (
            <div key={i} className="row wrap top" style={{ alignItems: 'flex-start' }}>
              <Input sm style={{ width: 150 }} value={f.key} placeholder="buying_stage" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, key: e.target.value.toLowerCase().replace(/[^a-z0-9_]/g, '_') } : x)))} />
              <Select sm style={{ width: 110 }} value={f.type} onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)))} options={['string', 'number', 'boolean']} />
              <div className="grow col" style={{ gap: 4, minWidth: 180 }}>
                <Input sm value={f.description} placeholder="Description for the agent" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)))} />
                {f.type === 'string' && <Input sm value={f.enum} placeholder="Allowed values (optional, comma-separated)" onChange={(e) => setFields(fields.map((x, j) => (j === i ? { ...x, enum: e.target.value } : x)))} />}
              </div>
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setFields(fields.filter((_, j) => j !== i))} aria-label="Remove field" />
            </div>
          ))}
        </div>
      </Card>

      <Card title="Model & schedule">
        <div className="col" style={{ gap: 12 }}>
          <div className="grid cols-2">
            <Field label="AI provider">
              <Select value={provider} onChange={(e) => { setProvider(e.target.value); setModel(''); }} placeholder="Workspace default" options={ai.map((p: any) => ({ value: p.id, label: `${p.name}${p.availability === 'not_configured' ? ' (not connected)' : ''}` }))} />
            </Field>
            <Field label="Model">
              <Select value={model} disabled={!provider} onChange={(e) => setModel(e.target.value)} placeholder="Provider default" options={models.map((m) => ({ value: m.id, label: m.label }))} />
            </Field>
            <Field label="Schedule (cron)" hint="Runs every account in the program. Leave empty to run manually.">
              <Input className="code" value={schedule} onChange={(e) => setSchedule(e.target.value)} placeholder="0 8 * * 1-5" list="aa-cron" />
              <datalist id="aa-cron">{CRON_PRESETS.filter((p) => p.value).map((p) => <option key={p.value} value={p.value}>{p.label}</option>)}</datalist>
            </Field>
            <Field label="Timezone">
              <Input list="aa-tz" value={timezone} onChange={(e) => setTimezone(e.target.value)} />
              <datalist id="aa-tz">{TIMEZONES.map((t) => <option key={t} value={t} />)}</datalist>
            </Field>
            <Field label="Max research steps per run" hint="1–15. More steps can read more pages but cost more.">
              <Input type="number" min={1} max={15} value={maxSteps} onChange={(e) => setMaxSteps(e.target.value)} />
            </Field>
          </div>
          <div className="row wrap" style={{ gap: 6 }}>
            {CRON_PRESETS.map((p) => (
              <Button key={p.label} size="sm" variant={schedule === p.value ? 'primary' : undefined} onClick={() => setSchedule(p.value)}>{p.label}</Button>
            ))}
          </div>
          <Switch on={runOnSignal} onChange={setRunOnSignal} label={<span className="small">Run an account when a new signal is detected for it</span>} />
          <Switch on={enabled} onChange={setEnabled} label={<span className="small">Enabled</span>} />
          <div className="tiny faint">Each account run costs 1 action credit plus AI usage (data credits when using a platform key).</div>
        </div>
      </Card>
      <ErrorBox error={error} />
    </Drawer>
  );
}

// ------------------------------------------------------------------------------------------------ detail

const TABS = [
  { id: 'accounts', label: 'Accounts' },
  { id: 'decisions', label: 'Decisions' },
  { id: 'approvals', label: 'Approvals' },
];

export function AccountAgentDetail() {
  const { id } = useParams();
  const nav = useNavigate();
  const { can } = useApp();
  const toast = useToast();
  const confirm = useConfirm();
  const [sp, setSp] = useSearchParams();
  const p = useApi<any>(`/account-agents/${id}`);
  const meta = useApi<{ programs: any[]; actions: Record<string, any> }>('/account-agents');
  const pending = useApi<any[]>(`/account-agents/${id}/decisions?pending=true`);
  const audiences = useApi<any[]>('/audiences');
  const [editing, setEditing] = useState(false);
  const [openDecision, setOpenDecision] = useState<any | null>(null);
  const { run, busy } = useAction();
  const tab = TABS.some((t) => t.id === sp.get('tab')) ? sp.get('tab')! : 'accounts';
  const setTab = (t: string) => {
    const next = new URLSearchParams(sp);
    next.set('tab', t);
    setSp(next, { replace: true });
  };
  const actions = meta.data?.actions ?? {};
  const reloadAll = () => {
    p.reload();
    pending.reload();
  };

  // Deep link: ?decision=<id> opens that decision (switching to Approvals when it still needs a decision).
  const deep = sp.get('decision');
  useEffect(() => {
    if (!deep || !p.data || !pending.data) return;
    const d = pending.data.find((x) => x.id === deep) ?? p.data.decisions.find((x: any) => x.id === deep);
    if (d) {
      setOpenDecision(d);
      if (pending.data.some((x) => x.id === deep) && tab !== 'approvals') setTab('approvals');
    } else toast('That decision is not among the 100 most recent for this program', 'err');
  }, [deep, !!p.data, !!pending.data]);
  const closeDecision = () => {
    setOpenDecision(null);
    if (sp.has('decision')) {
      const next = new URLSearchParams(sp);
      next.delete('decision');
      setSp(next, { replace: true });
    }
  };

  if (p.error && !p.data) {
    return (
      <div className="page">
        <div className="small mb"><BackLink to="/account-agents">Account agents</BackLink></div>
        <ErrorBox error={p.error} onRetry={p.reload} />
      </div>
    );
  }
  if (!p.data) return <Loading />;
  const d = p.data;
  const audience = audiences.data?.find((a) => a.id === d.audience_id);
  const runAll = async () => {
    const r = await run(() => api.post(`/account-agents/${d.id}/run`, {}));
    if (r) {
      toast(`Queued ${fmtNum(r.queued)} account${r.queued === 1 ? '' : 's'}; decisions appear as each run finishes`);
      setTimeout(reloadAll, 4000);
    }
  };
  const remove = async () => {
    if (!(await confirm({ title: `Delete ${d.name}?`, body: 'Its account memory and decision history are deleted. Company records keep the fields and notes it wrote.', confirmLabel: 'Delete', danger: true, typeToConfirm: d.name }))) return;
    if (await run(() => api.del(`/account-agents/${d.id}`), 'Account agent deleted')) nav('/account-agents');
  };
  const onDecided = (decisionId: string, index: number, action: any) => {
    const patch = (x: any) => (x.id === decisionId ? { ...x, actions: x.actions.map((a: any, i: number) => (i === index ? action : a)) } : x);
    setOpenDecision((o: any) => (o ? patch(o) : o));
    p.setData((x: any) => (x ? { ...x, decisions: x.decisions.map(patch) } : x));
    pending.reload();
  };
  const pendingCount = (pending.data ?? []).reduce((t, x) => t + x.actions.filter((a: any) => a.status === 'pending_approval').length, 0);
  return (
    <div className="page">
      <div className="small mb"><BackLink to="/account-agents">Account agents</BackLink></div>
      <div className="page-head">
        <div style={{ minWidth: 0 }}>
          <div className="row wrap">
            <h1>{d.name}</h1>
            {d.enabled ? <StatusBadge status="active" /> : <Badge>disabled</Badge>}
          </div>
          <div className="sub">
            {audience ? <Link to={`/audiences/${audience.id}`}>{audience.name}</Link> : d.audience_id ? 'Audience' : 'No audience'} · {fmtNum(d.states.length)} account{d.states.length === 1 ? '' : 's'} · {d.config?.schedule ? `schedule ${CRON_PRESETS.find((c) => c.value === d.config.schedule)?.label ?? d.config.schedule} (${d.config.timezone ?? 'UTC'})` : 'manual runs'}
            {d.config?.run_on_signal ? ' · runs on signals' : ''}
          </div>
        </div>
        {can('editor') && (
          <div className="row wrap">
            <Button variant="primary" icon="play" loading={busy} disabled={!d.enabled || !d.states.length} title={!d.enabled ? 'Enable the program to run it' : undefined} onClick={runAll}>Run all</Button>
            <Button icon="edit" disabled={!meta.data} onClick={() => setEditing(true)}>Edit</Button>
            <Menu align="right" trigger={(o) => <Button iconOnly icon="more" onClick={o} aria-label="More" />} items={[{ label: 'Delete program', icon: 'trash', danger: true, onClick: remove }]} />
          </div>
        )}
      </div>
      {!d.audience_id && <div className="mb"><Callout tone="info">Choose a company audience in the program settings to give the agent accounts to manage.</Callout></div>}
      <Tabs
        tabs={TABS.map((t) => ({ ...t, label: t.id === 'accounts' ? `Accounts (${fmtNum(d.states.length)})` : t.id === 'approvals' ? <span className="row" style={{ display: 'inline-flex' }}>Approvals {pendingCount > 0 && <Badge tone="warn">{pendingCount}</Badge>}</span> : t.label }))}
        value={tab}
        onChange={setTab}
      />
      {tab === 'accounts' && <AccountsTab program={d} onChanged={reloadAll} onOpenDecision={setOpenDecision} />}
      {tab === 'decisions' && <DecisionsTab program={d} actions={actions} onOpen={setOpenDecision} />}
      {tab === 'approvals' && <ApprovalsTab pending={pending} actions={actions} onDecided={onDecided} onOpen={setOpenDecision} />}
      {openDecision && (
        <Drawer title={`${openDecision.company_name ?? 'Account'} · decision`} wide onClose={closeDecision}>
          <DecisionView d={openDecision} actions={actions} onDecided={onDecided} />
        </Drawer>
      )}
      {editing && meta.data && <ProgramForm program={d} actions={meta.data.actions} onClose={() => setEditing(false)} onSaved={reloadAll} />}
    </div>
  );
}

function AccountsTab({ program, onChanged, onOpenDecision }: { program: any; onChanged: () => void; onOpenDecision: (d: any) => void }) {
  const { can } = useApp();
  const toast = useToast();
  const [runningId, setRunningId] = useState<string | null>(null);
  const [runError, setRunError] = useState<any>(null);
  const [memory, setMemory] = useState<any | null>(null);
  const [q, setQ] = useState('');
  const states = (program.states ?? []).filter((s: any) => !q || `${s.company_name} ${s.company_domain}`.toLowerCase().includes(q.toLowerCase()));
  const runOne = async (s: any) => {
    setRunningId(s.company_id);
    setRunError(null);
    try {
      const d = await api.post(`/account-agents/${program.id}/accounts/${s.company_id}/run`, {});
      toast(`${s.company_name}: decision recorded`);
      onChanged();
      onOpenDecision(d);
    } catch (e) {
      setRunError(e);
    } finally {
      setRunningId(null);
    }
  };
  if (!program.states?.length) {
    return (
      <div className="card">
        <Empty icon="building" title="No accounts yet">{program.audience_id ? 'The audience has no companies yet. Add companies to it; they are picked up on the next run.' : 'Choose a company audience in the program settings.'}</Empty>
      </div>
    );
  }
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row wrap between">
        <Input sm style={{ maxWidth: 280 }} value={q} onChange={(e) => setQ(e.target.value)} placeholder="Filter accounts" />
        <span className="small muted">Sorted by priority, then most recent run.</span>
      </div>
      {runError && <ErrorBox error={runError} />}
      <div className="card table-wrap">
        <table className="list">
          <thead>
            <tr>
              <th>Account</th>
              <th>Priority</th>
              <th>Summary &amp; recommendation</th>
              <th className="hide-sm">Last run</th>
              <th className="hide-sm right">Memory</th>
              {can('editor') && <th />}
            </tr>
          </thead>
          <tbody>
            {states.map((s: any) => (
              <tr key={s.company_id} style={{ verticalAlign: 'top' }}>
                <td style={{ minWidth: 140 }}>
                  <Link to={`/records/companies/${s.company_id}`} className="bold">{s.company_name ?? s.company_id}</Link>
                  {s.company_domain && <div className="tiny faint">{s.company_domain}</div>}
                </td>
                <td>{s.priority ? <StatusBadge status={s.priority} /> : <span className="faint small">—</span>}</td>
                <td style={{ minWidth: 220, maxWidth: 520 }}>
                  {s.summary ? <div className="small">{s.summary}</div> : <span className="small faint">Not reviewed yet.</span>}
                  {s.recommendation && <div className="small mt" style={{ marginTop: 4 }}><b>Next step:</b> {s.recommendation}</div>}
                </td>
                <td className="hide-sm small muted nowrap">{s.last_run_at ? ago(s.last_run_at) : 'Never'}</td>
                <td className="hide-sm right">
                  {s.memory?.length ? <Button size="sm" variant="ghost" onClick={() => setMemory(s)}>{fmtNum(s.memory.length)} note{s.memory.length === 1 ? '' : 's'}</Button> : <span className="faint small">—</span>}
                </td>
                {can('editor') && (
                  <td className="right">
                    <Button size="sm" icon="play" loading={runningId === s.company_id} disabled={!program.enabled || (!!runningId && runningId !== s.company_id)} title={program.enabled ? 'Run the agent for this account now' : 'Enable the program to run it'} onClick={() => runOne(s)}>Run now</Button>
                  </td>
                )}
              </tr>
            ))}
            {!states.length && (
              <tr><td colSpan={6} className="small faint">No accounts match.</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {memory && (
        <Drawer title={`${memory.company_name} · memory`} onClose={() => setMemory(null)}>
          <div className="small muted">Facts the agent chose to remember across runs (latest 100). The most recent 30 are given to it on each run.</div>
          <div className="timeline">
            {[...memory.memory].reverse().map((m: any, i: number) => (
              <div key={i} className="ev">
                <span className="dot" style={{ marginTop: 6 }} />
                <div>
                  <div className="small">{m.note}</div>
                  <div className="tiny faint">{fmtDate(m.at)}</div>
                </div>
              </div>
            ))}
          </div>
        </Drawer>
      )}
    </div>
  );
}

function actionSummary(a: any, actions: Record<string, any>) {
  return `${actions[a.type]?.label ?? a.type}`;
}

function DecisionRow({ d, actions, onOpen }: { d: any; actions: Record<string, any>; onOpen: (d: any) => void }) {
  return (
    <div className="list-item click" onClick={() => onOpen(d)} style={{ alignItems: 'flex-start' }}>
      <div className="grow">
        <div className="row wrap between">
          <span className="bold">{d.company_name}</span>
          <span className="tiny faint">{ago(d.created_at)} · {String(d.trigger).startsWith('signal:') ? 'signal' : d.trigger}</span>
        </div>
        <div className="small">{d.decision || <span className="faint">No recommendation</span>}</div>
        {d.actions.length > 0 && (
          <div className="row wrap mt" style={{ gap: 4, marginTop: 4 }}>
            {d.actions.map((a: any, i: number) => (
              <StatusBadge key={i} status={a.status} label={`${actionSummary(a, actions)} · ${String(a.status).replace(/_/g, ' ')}`} />
            ))}
          </div>
        )}
      </div>
    </div>
  );
}

function DecisionsTab({ program, actions, onOpen }: { program: any; actions: Record<string, any>; onOpen: (d: any) => void }) {
  const [company, setCompany] = useState('');
  const filtered = useApi<any[]>(company ? `/account-agents/${program.id}/decisions?company_id=${encodeURIComponent(company)}` : null);
  const rows: any[] = company ? filtered.data ?? [] : program.decisions ?? [];
  const companies = useMemo(() => (program.states ?? []).map((s: any) => ({ value: s.company_id, label: s.company_name ?? s.company_id })), [program.states]);
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row wrap">
        <Select sm style={{ width: 240 }} value={company} onChange={(e) => setCompany(e.target.value)} placeholder="All accounts" options={companies} />
        <span className="small muted">{company ? '' : 'Latest 100 decisions.'}</span>
      </div>
      {company && <ErrorBox error={filtered.error} onRetry={filtered.reload} />}
      {company && filtered.loading && !filtered.data ? (
        <Loading />
      ) : !rows.length ? (
        <div className="card"><Empty icon="history" title="No decisions yet">Run the agent for an account to see its decision here.</Empty></div>
      ) : (
        <div className="card">
          {rows.map((d) => <DecisionRow key={d.id} d={d} actions={actions} onOpen={onOpen} />)}
        </div>
      )}
    </div>
  );
}

function ApprovalsTab({ pending, actions, onDecided, onOpen }: { pending: ReturnType<typeof useApi<any[]>>; actions: Record<string, any>; onDecided: (id: string, index: number, a: any) => void; onOpen: (d: any) => void }) {
  if (pending.error && !pending.data) return <ErrorBox error={pending.error} onRetry={pending.reload} />;
  if (pending.loading && !pending.data) return <Loading />;
  const rows = pending.data ?? [];
  if (!rows.length) return <div className="card"><Empty icon="check" title="Nothing waiting for approval">External actions the agent proposes (workflows, campaign enrollment, CRM updates) appear here for review.</Empty></div>;
  return (
    <div className="col" style={{ gap: 12 }}>
      {rows.map((d) => (
        <div key={d.id} className="card">
          <div className="card-head">
            <h3 className="row wrap">
              <Link to={`/records/companies/${d.company_id}`}>{d.company_name}</Link>
              <span className="tiny faint" style={{ fontWeight: 400 }}>{ago(d.created_at)}</span>
            </h3>
            <Button size="sm" variant="ghost" onClick={() => onOpen(d)}>Details</Button>
          </div>
          <div className="card-body">
            <DecisionView d={d} actions={actions} onDecided={onDecided} compact />
          </div>
        </div>
      ))}
    </div>
  );
}

function DecisionView({ d, actions, onDecided, compact }: { d: any; actions: Record<string, any>; onDecided: (id: string, index: number, a: any) => void; compact?: boolean }) {
  const { can } = useApp();
  const [busy, setBusy] = useState<string | null>(null);
  const [error, setError] = useState<any>(null);
  const decide = async (i: number, approve: boolean) => {
    setBusy(`${i}:${approve}`);
    setError(null);
    try {
      const a = await api.post(`/account-agent-decisions/${d.id}/actions/${i}`, { approve });
      onDecided(d.id, i, a);
    } catch (e) {
      setError(e);
    } finally {
      setBusy(null);
    }
  };
  return (
    <div className="col" style={{ gap: 12 }}>
      {!compact && (
        <KV
          items={[
            ['Account', <Link to={`/records/companies/${d.company_id}`}>{d.company_name}{d.company_domain ? ` (${d.company_domain})` : ''}</Link>],
            ['Decided', fmtDate(d.created_at)],
            ['Trigger', d.trigger],
          ]}
        />
      )}
      <div>
        <div className="label">Recommendation</div>
        <div>{d.decision || <span className="faint">—</span>}</div>
      </div>
      {d.rationale && (
        <div>
          <div className="label">Rationale</div>
          <div className="small muted" style={{ whiteSpace: 'pre-wrap' }}>{d.rationale}</div>
        </div>
      )}
      <div className="col" style={{ gap: 8 }}>
        <div className="label">Actions</div>
        {!d.actions.length && <div className="small faint">No actions proposed.</div>}
        {d.actions.map((a: any, i: number) => {
          const m = actions[a.type];
          return (
            <div key={i} style={{ border: '1px solid var(--border)', borderRadius: 8, padding: 10, background: a.status === 'pending_approval' ? 'var(--warn-soft)' : undefined }}>
              <div className="row wrap between">
                <div className="row wrap">
                  <b className="small">{m?.label ?? a.type}</b>
                  {m?.external && <Badge tone="warn">external</Badge>}
                  <StatusBadge status={a.status} />
                </div>
                {a.status === 'pending_approval' && can('editor') && (
                  <div className="row">
                    <Button size="sm" variant="danger" disabled={busy !== null} loading={busy === `${i}:false`} onClick={() => decide(i, false)}>Reject</Button>
                    <Button size="sm" variant="primary" icon="check" loading={busy === `${i}:true`} disabled={busy !== null} onClick={() => decide(i, true)}>Approve &amp; run</Button>
                  </div>
                )}
              </div>
              {a.reason && <div className="small mt" style={{ marginTop: 4 }}>{a.reason}</div>}
              {a.type === 'update_fields' && a.args?.fields ? (
                <div className="mt"><KV items={Object.entries(a.args.fields).filter(([, v]) => v !== null).map(([k, v]) => [<span className="mono">{k}</span>, String(v)] as [React.ReactNode, React.ReactNode])} /></div>
              ) : a.args && Object.keys(a.args).length ? (
                <div className="mt"><JsonView value={a.args} /></div>
              ) : null}
              {a.error && <div className="small mt" style={{ color: 'var(--err)' }}>Failed: {a.error}</div>}
              {a.result !== undefined && a.result !== null && (
                <div className="mt">
                  <div className="tiny faint">Result{a.executed_at ? ` · ${fmtDate(a.executed_at)}` : ''}</div>
                  <JsonView value={a.result} />
                </div>
              )}
              {a.status === 'rejected' && a.decided_at && <div className="tiny faint mt">Rejected {fmtDate(a.decided_at)}</div>}
            </div>
          );
        })}
        <ErrorBox error={error} />
      </div>
    </div>
  );
}
