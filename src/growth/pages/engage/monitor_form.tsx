// Signal monitor create/edit form, driven by GET /signals/types: target (audience, all records or a table),
// interval, type-specific config fields, provider requirements and the actions to run on each new signal.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, useApi } from '../../api.ts';
import { Button, Input, Select, Field, Textarea, Switch, Checkbox, Seg, Drawer, Callout, Badge, ErrorBox, Menu } from '../../ui.tsx';
import { INTERVALS, tableOptions } from './common.tsx';

type Kind = 'list' | 'number' | 'text' | 'textarea' | 'bool' | 'multi' | 'provider' | 'ai_provider' | 'ai_model';
interface CF {
  key: string;
  label: string;
  kind: Kind;
  hint?: string;
  placeholder?: string;
  options?: { value: string; label: string }[];
  def?: any;
  required?: boolean;
  min?: number;
  max?: number;
  step?: number;
  filter?: (p: any) => boolean;
}

const NEWS_TYPES = ['funding', 'acquisition', 'leadership_change', 'expansion', 'layoffs', 'product_launch', 'partnership'].map((v) => ({ value: v, label: v.replace(/_/g, ' ') }));
const hasOp = (op: string) => (p: any) => (p.operations ?? []).some((o: any) => o.id === op);
const canSearchPeople = (p: any) => (p.search ?? []).some((s: any) => s.entity === 'people') && !(p.categories ?? []).includes('public_data');

export const CONFIG_FIELDS: Record<string, CF[]> = {
  job_postings: [
    { key: 'title_keywords', label: 'Title keywords', kind: 'list', placeholder: 'sales, revenue operations', hint: 'Only roles whose title contains one of these. Empty = all roles.' },
    { key: 'departments', label: 'Departments', kind: 'list', placeholder: 'Sales, Marketing', hint: 'Exact department names from the job board. Empty = all.' },
    { key: 'surge_percent', label: 'Hiring surge threshold (%)', kind: 'number', def: 30, min: 1, max: 1000, hint: 'Also fires when open roles grow by this much (from at least 3).' },
    { key: 'board', label: 'ATS board slug', kind: 'text', placeholder: 'Auto-detected from the domain', hint: 'Optional Greenhouse/Lever/Ashby board name when auto-detection misses it.' },
  ],
  news: [
    { key: 'types', label: 'Headline types', kind: 'multi', options: NEWS_TYPES, hint: 'Empty = any classified headline.' },
    { key: 'days', label: 'Look back (days)', kind: 'number', def: 7, min: 1, max: 365 },
    { key: 'include_unclassified', label: 'Include headlines that match no type', kind: 'bool' },
    { key: 'fire_on_first_run', label: 'Fire for existing headlines on the first run', kind: 'bool', hint: 'Off: the first run only records a baseline.' },
  ],
  funding: [
    { key: 'days', label: 'Look back (days)', kind: 'number', def: 7, min: 1, max: 365 },
    { key: 'fire_on_first_run', label: 'Fire for existing announcements on the first run', kind: 'bool' },
  ],
  sec_filings: [{ key: 'forms', label: 'Forms', kind: 'list', def: ['8-K'], placeholder: '8-K, 10-K, S-1', hint: 'SEC form types to watch. Uses the company CIK when stored, otherwise the name.' }],
  website_change: [
    { key: 'paths', label: 'Pages', kind: 'list', def: ['/'], placeholder: '/, /pricing, /careers', hint: 'Up to 5 paths on each company domain.' },
    { key: 'min_changed_lines', label: 'Minimum changed lines', kind: 'number', def: 1, min: 1, max: 1000 },
  ],
  tech_change: [{ key: 'technologies', label: 'Technologies', kind: 'list', placeholder: 'HubSpot, Salesforce, Segment', hint: 'Exact technology names. Empty = any addition or removal.' }],
  headcount: [
    { key: 'provider', label: 'Company data provider', kind: 'provider', def: 'pdl', filter: hasOp('enrich_company') },
    { key: 'threshold_percent', label: 'Change threshold (%)', kind: 'number', def: 10, min: 1, max: 1000 },
    { key: 'employees_path', label: 'Employee count field', kind: 'text', placeholder: 'employees', hint: 'Optional path in the provider response.' },
  ],
  job_change: [{ key: 'provider', label: 'People data provider', kind: 'provider', def: 'pdl', filter: hasOp('enrich_person') }],
  new_hires: [
    { key: 'provider', label: 'People search provider', kind: 'provider', def: 'apollo', filter: canSearchPeople },
    { key: 'job_titles', label: 'Job titles', kind: 'list', placeholder: 'VP Sales, Head of Revenue' },
    { key: 'seniorities', label: 'Seniorities', kind: 'list', placeholder: 'vp, director, c_suite' },
  ],
  custom_http: [
    { key: 'url', label: 'URL', kind: 'text', required: true, placeholder: 'https://api.example.com/accounts/{{domain}}', hint: 'Fetched per account; {{domain}} and {{name}} are filled in.' },
    { key: 'value_path', label: 'Value path', kind: 'text', placeholder: 'data.status', hint: 'Path into the JSON response. Empty = the whole response.' },
    { key: 'condition', label: 'Condition', kind: 'text', placeholder: 'value > 100 && previous <= 100', hint: 'Formula over value and previous. Empty = fire whenever the value changes.' },
    { key: 'event_type', label: 'Event type', kind: 'text', placeholder: 'custom' },
    { key: 'title', label: 'Event title', kind: 'text', placeholder: '{{name}}: status is now {{value}}' },
  ],
  custom_agent: [
    { key: 'question', label: 'Research question', kind: 'textarea', required: true, placeholder: 'Has this company announced a move to a new CRM in the last 30 days?' },
    { key: 'instructions', label: 'Extra instructions', kind: 'textarea', placeholder: 'Only count first-party announcements or reputable press.' },
    { key: 'min_confidence', label: 'Minimum confidence (0–1)', kind: 'number', def: 0.6, min: 0, max: 1, step: 0.05 },
    { key: 'event_type', label: 'Event type', kind: 'text', placeholder: 'custom' },
    { key: 'provider', label: 'AI provider', kind: 'ai_provider' },
    { key: 'model', label: 'Model', kind: 'ai_model' },
  ],
};

// Returns the unmet requirement text for a type/config, or null when it can run.
export function unmetRequirement(types: Record<string, any>, providers: any[], type: string, cfg: any = {}): string | null {
  const t0 = types?.[type];
  if (!t0?.requires || !providers.length) return null;
  const t = { requires: String(t0.requires).replace(/^(An?) /, (m) => m.toLowerCase()) };
  const av = (id: string) => providers.find((p) => p.id === id)?.availability;
  const off = (id: string) => !av(id) || av(id) === 'not_configured';
  if (type === 'headcount' || type === 'job_change') return off(cfg.provider || 'pdl') ? t.requires : null;
  if (type === 'new_hires') return off(cfg.provider || 'apollo') ? t.requires : null;
  if (type === 'custom_agent') return (cfg.provider ? off(cfg.provider) : !providers.some((p) => (p.categories ?? []).includes('ai') && p.availability !== 'not_configured')) ? t.requires : null;
  if (type === 'web_intent') return off('ipinfo') ? t.requires : null;
  return null;
}

function toForm(type: string, cfg: any) {
  const out: any = { ...cfg };
  for (const f of CONFIG_FIELDS[type] ?? []) {
    const v = cfg?.[f.key] ?? f.def;
    out[f.key] = f.kind === 'list' ? (Array.isArray(v) ? v.join(', ') : v ?? '') : v ?? (f.kind === 'multi' ? [] : f.kind === 'bool' ? false : '');
  }
  return out;
}

function fromForm(type: string, form: any, extra: any) {
  const out: any = {};
  for (const f of CONFIG_FIELDS[type] ?? []) {
    const v = form[f.key];
    if (f.kind === 'list') {
      const arr = String(v ?? '').split(',').map((s) => s.trim()).filter(Boolean);
      if (arr.length) out[f.key] = f.key === 'paths' ? arr.slice(0, 5) : arr;
    } else if (f.kind === 'number') {
      if (v !== '' && v !== null && v !== undefined && Number.isFinite(Number(v))) out[f.key] = Number(v);
    } else if (f.kind === 'bool') {
      if (v) out[f.key] = true;
    } else if (f.kind === 'multi') {
      if (v?.length) out[f.key] = v;
    } else if (v !== '' && v !== null && v !== undefined) out[f.key] = String(v).trim();
  }
  return { ...out, ...extra };
}

const ACTION_TYPES = [
  { value: 'notify', label: 'In-app notification' },
  { value: 'slack', label: 'Slack / chat message' },
  { value: 'add_to_table', label: 'Add a row to a table' },
  { value: 'account_agent', label: 'Run an account agent' },
  { value: 'webhook', label: 'Send to webhooks' },
];

export function MonitorForm({ monitor, types, providers, aiModels, onClose, onSaved }: { monitor: any | null; types: Record<string, any>; providers: any[]; aiModels: Record<string, any[]>; onClose: () => void; onSaved: () => void }) {
  const typeOptions = Object.entries(types).filter(([k]) => k !== 'web_intent');
  const [type, setType] = useState<string>(monitor?.type ?? typeOptions[0]?.[0] ?? 'job_postings');
  const [name, setName] = useState<string>(monitor?.name ?? types[monitor?.type ?? typeOptions[0]?.[0] ?? '']?.label ?? '');
  const [targetType, setTargetType] = useState<string>(monitor?.target_type ?? 'audience');
  const [targetId, setTargetId] = useState<string>(monitor?.target_id ?? '');
  const [intervalMin, setIntervalMin] = useState<number>(monitor?.interval_minutes ?? 1440);
  const [enabled, setEnabled] = useState<boolean>(monitor ? !!monitor.enabled : true);
  const [cfg, setCfg] = useState<any>(() => toForm(monitor?.type ?? type, monitor?.config ?? {}));
  const [actions, setActions] = useState<any[]>(monitor?.actions ?? [{ type: 'notify' }]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<any>(null);
  const audiences = useApi<any[]>('/audiences');
  const tree = useApi<any>('/tree');
  const conns = useApi<any[]>('/connections');
  const programs = useApi<any>('/account-agents');
  const table = useApi<any>(targetType === 'table' && targetId ? `/tables/${targetId}` : null);
  const t = types[type] ?? {};
  const entity: 'companies' | 'people' = t.entity ?? 'companies';
  const aiProviders = providers.filter((p) => (p.categories ?? []).includes('ai'));
  const messaging = new Set(providers.filter((p) => p.capabilities?.messaging).map((p) => p.id));
  const chatConns = (conns.data ?? []).filter((c) => messaging.has(c.provider));
  const unmet = unmetRequirement(types, providers, type, cfg);
  const targetOptions = [{ value: 'audience', label: 'Audience' }, { value: entity, label: entity === 'companies' ? 'All companies' : 'All people' }, ...(entity === 'companies' ? [{ value: 'table', label: 'Table' }] : [])];

  const pickType = (next: string) => {
    setType(next);
    setCfg(toForm(next, {}));
    const ent = types[next]?.entity ?? 'companies';
    if (targetType === 'table' && ent === 'people') setTargetType('audience');
    if ((targetType === 'companies' || targetType === 'people') && targetType !== ent) setTargetType(ent);
    setTargetId('');
    if (!name || Object.values(types).some((x: any) => x.label === name)) setName(types[next]?.label ?? '');
  };

  const missing: string[] = [];
  if (!name.trim()) missing.push('Name');
  if ((targetType === 'audience' || targetType === 'table') && !targetId) missing.push(targetType === 'audience' ? 'Audience' : 'Table');
  for (const f of CONFIG_FIELDS[type] ?? []) if (f.required && !String(cfg[f.key] ?? '').trim()) missing.push(f.label);
  for (const a of actions) {
    if (a.type === 'slack' && !a.credential_id) missing.push('Slack connection');
    if (a.type === 'add_to_table' && !a.table_id) missing.push('Destination table');
    if (a.type === 'account_agent' && !a.program_id) missing.push('Account agent');
  }

  const save = async () => {
    setBusy(true);
    setError(null);
    const extra: any = {};
    if (targetType === 'table') {
      if (cfg.domain_column_id) extra.domain_column_id = cfg.domain_column_id;
      if (cfg.name_column_id) extra.name_column_id = cfg.name_column_id;
    }
    const body = { name: name.trim(), type, target_type: targetType, target_id: targetType === 'audience' || targetType === 'table' ? targetId : null, config: fromForm(type, cfg, extra), actions, interval_minutes: intervalMin, enabled };
    try {
      if (monitor) await api.put(`/signals/monitors/${monitor.id}`, body);
      else await api.post('/signals/monitors', body);
      onSaved();
      onClose();
    } catch (e) {
      setError(e);
    } finally {
      setBusy(false);
    }
  };

  const setAction = (i: number, p: any) => setActions(actions.map((a, j) => (j === i ? { ...a, ...p } : a)));
  const cols = table.data?.id === targetId ? table.data.columns ?? [] : [];

  return (
    <Drawer
      title={monitor ? `Edit ${monitor.name}` : 'New monitor'}
      wide
      onClose={onClose}
      footer={
        <>
          {missing.length > 0 && <span className="small muted grow">Required: {[...new Set(missing)].join(', ')}</span>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant="primary" loading={busy} disabled={missing.length > 0} onClick={save}>{monitor ? 'Save monitor' : 'Create monitor'}</Button>
        </>
      }
    >
      <Field label="Signal type">
        <Select value={type} onChange={(e) => pickType(e.target.value)} options={typeOptions.map(([k, v]: [string, any]) => ({ value: k, label: v.label }))} />
      </Field>
      <div className="callout">
        <div className="grow small">
          <div>{t.description}</div>
          <div className="faint">Source: {t.source} · watches {entity}</div>
        </div>
      </div>
      {unmet && (
        <Callout tone="warn">
          Requires {unmet}. <Link to="/integrations">Connect it under Integrations</Link> — the monitor can't run until then.
        </Callout>
      )}
      <Field label="Name">
        <Input value={name} maxLength={120} onChange={(e) => setName(e.target.value)} />
      </Field>
      <Field label="Watch">
        <Seg value={targetType} onChange={(v) => { setTargetType(v); setTargetId(''); }} options={targetOptions} />
      </Field>
      {targetType === 'audience' && (
        <Field label={`${entity === 'companies' ? 'Company' : 'People'} audience`} hint={audiences.data && !audiences.data.some((a) => a.entity === entity) ? <>No {entity} audiences yet. <Link to="/audiences">Create one</Link>.</> : undefined}>
          {audiences.error ? <ErrorBox error={audiences.error} onRetry={audiences.reload} /> : <Select value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder={audiences.loading ? 'Loading…' : 'Choose an audience'} options={(audiences.data ?? []).filter((a) => a.entity === entity).map((a) => ({ value: a.id, label: a.name }))} />}
        </Field>
      )}
      {(targetType === 'companies' || targetType === 'people') && <div className="small muted">Every {entity === 'companies' ? 'company' : 'person'} record in the workspace (up to 10,000) is checked on each run. Each check costs 1 action credit.</div>}
      {targetType === 'table' && (
        <>
          <Field label="Table" hint="Rows become company records (matched by domain) so signals link to them. Up to 5,000 rows.">
            {tree.error ? <ErrorBox error={tree.error} onRetry={tree.reload} /> : <Select value={targetId} onChange={(e) => setTargetId(e.target.value)} placeholder={tree.loading ? 'Loading…' : 'Choose a table'} options={tableOptions(tree.data)} />}
          </Field>
          {targetId && (
            <div className="grid cols-2">
              <Field label="Domain column" hint="Auto-detects a column named domain or website.">
                <Select value={cfg.domain_column_id ?? ''} onChange={(e) => setCfg({ ...cfg, domain_column_id: e.target.value || undefined })} placeholder="Auto-detect" options={cols.map((c: any) => ({ value: c.id, label: c.name }))} />
              </Field>
              <Field label="Company name column" hint="Auto-detects “Company name” or “Name”.">
                <Select value={cfg.name_column_id ?? ''} onChange={(e) => setCfg({ ...cfg, name_column_id: e.target.value || undefined })} placeholder="Auto-detect" options={cols.map((c: any) => ({ value: c.id, label: c.name }))} />
              </Field>
            </div>
          )}
        </>
      )}
      <Field label="Check">
        <Select value={String(intervalMin)} onChange={(e) => setIntervalMin(Number(e.target.value))} options={INTERVALS.some((i) => Number(i.value) === intervalMin) ? INTERVALS : [...INTERVALS, { value: String(intervalMin), label: `Every ${intervalMin} minutes` }]} />
      </Field>

      {(CONFIG_FIELDS[type] ?? []).length > 0 && (
        <div className="card">
          <div className="card-head"><h3>{t.label} settings</h3></div>
          <div className="card-body col" style={{ gap: 12 }}>
            {(CONFIG_FIELDS[type] ?? []).map((f) => (
              <ConfigField key={f.key} f={f} value={cfg[f.key]} onChange={(v) => setCfg({ ...cfg, [f.key]: v, ...(f.kind === 'ai_provider' ? { model: '' } : {}) })} providers={providers} aiProviders={aiProviders} aiModels={aiModels} cfg={cfg} />
            ))}
            <div className="tiny faint">Monitors compare each check with the previous one, so the first run records a baseline and later runs fire on changes.</div>
          </div>
        </div>
      )}

      <div className="card">
        <div className="card-head">
          <h3>When a signal is detected</h3>
          {actions.length < 10 && (
            <Menu align="right" trigger={(open) => <Button size="sm" icon="plus" onClick={open}>Add action</Button>} items={ACTION_TYPES.map((a) => ({ label: a.label, onClick: () => setActions([...actions, { type: a.value }]) }))} />
          )}
        </div>
        <div className="card-body col" style={{ gap: 10 }}>
          {!actions.length && <div className="small faint">No actions: signals are only recorded in the feed (and can still trigger workflows).</div>}
          {actions.map((a, i) => (
            <div key={i} className="row wrap top" style={{ alignItems: 'flex-start', paddingBottom: 10, borderBottom: i < actions.length - 1 ? '1px solid var(--border)' : undefined }}>
              <Badge tone="accent">{ACTION_TYPES.find((x) => x.value === a.type)?.label ?? a.type}</Badge>
              <div className="grow col" style={{ gap: 6, minWidth: 200 }}>
                {a.type === 'notify' && <div className="small muted">Notifies the workspace in the app, linking to the company.</div>}
                {a.type === 'slack' &&
                  (chatConns.length ? (
                    <div className="row wrap">
                      <Select sm style={{ width: 220 }} value={a.credential_id ?? ''} onChange={(e) => setAction(i, { credential_id: e.target.value })} placeholder="Choose a connection" options={chatConns.map((c) => ({ value: c.id, label: `${c.label} (${c.provider})` }))} />
                      <Input sm style={{ width: 180 }} value={a.channel ?? ''} onChange={(e) => setAction(i, { channel: e.target.value })} placeholder="#channel (optional)" />
                    </div>
                  ) : (
                    <div className="small" style={{ color: 'var(--warn)' }}>Requires a Slack (or Teams) connection. <Link to="/integrations">Connect one</Link>.</div>
                  ))}
                {a.type === 'add_to_table' && (
                  <>
                    <Select sm value={a.table_id ?? ''} onChange={(e) => setAction(i, { table_id: e.target.value })} placeholder={tree.loading ? 'Loading…' : 'Choose a table'} options={tableOptions(tree.data)} />
                    <div className="tiny faint">Adds Signal, Title, Company, Domain, URL and Detected At (missing columns are created).</div>
                  </>
                )}
                {a.type === 'account_agent' &&
                  (programs.data?.programs?.length ? (
                    <Select sm value={a.program_id ?? ''} onChange={(e) => setAction(i, { program_id: e.target.value })} placeholder="Choose an account agent" options={programs.data.programs.map((p: any) => ({ value: p.id, label: p.name }))} />
                  ) : (
                    <div className="small muted">{programs.loading ? 'Loading…' : <>No account agents yet. <Link to="/account-agents">Create one</Link>.</>}</div>
                  ))}
                {a.type === 'webhook' && <div className="small muted">Emits a <span className="mono">signal.detected</span> event to your webhook subscriptions.</div>}
              </div>
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setActions(actions.filter((_, j) => j !== i))} aria-label="Remove action" />
            </div>
          ))}
        </div>
      </div>
      <Switch on={enabled} onChange={setEnabled} label="Enabled" />
      <ErrorBox error={error} />
    </Drawer>
  );
}

function ConfigField({ f, value, onChange, providers, aiProviders, aiModels, cfg }: { f: CF; value: any; onChange: (v: any) => void; providers: any[]; aiProviders: any[]; aiModels: Record<string, any[]>; cfg: any }) {
  const label = <>{f.label}{f.required && <span style={{ color: 'var(--err)' }}> *</span>}</>;
  if (f.kind === 'bool') return <Switch on={!!value} onChange={onChange} label={<span className="small">{f.label}{f.hint && <span className="faint"> — {f.hint}</span>}</span>} />;
  if (f.kind === 'multi')
    return (
      <Field label={label} hint={f.hint}>
        <div className="row wrap" style={{ gap: 12 }}>
          {(f.options ?? []).map((o) => <Checkbox key={o.value} checked={(value ?? []).includes(o.value)} onChange={(v) => onChange(v ? [...(value ?? []), o.value] : (value ?? []).filter((x: string) => x !== o.value))} label={o.label} />)}
        </div>
      </Field>
    );
  if (f.kind === 'provider') {
    const opts = providers.filter(f.filter ?? (() => true));
    const cur = providers.find((p) => p.id === (value || f.def));
    return (
      <Field label={label} hint={cur && cur.availability === 'not_configured' ? `${cur.name} is not connected.` : f.hint}>
        <Select value={value || f.def || ''} onChange={(e) => onChange(e.target.value)} options={opts.map((p) => ({ value: p.id, label: `${p.name}${p.availability === 'not_configured' ? ' (not connected)' : ''}` }))} />
      </Field>
    );
  }
  if (f.kind === 'ai_provider')
    return (
      <Field label={label} hint="Default: the workspace's default AI connection.">
        <Select value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder="Workspace default" options={aiProviders.map((p) => ({ value: p.id, label: `${p.name}${p.availability === 'not_configured' ? ' (not connected)' : ''}` }))} />
      </Field>
    );
  if (f.kind === 'ai_model') {
    const list: any[] = cfg.provider ? aiModels[cfg.provider] ?? [] : [];
    return (
      <Field label={label} hint={cfg.provider ? undefined : 'Choose a provider to pick a model.'}>
        <Select value={value ?? ''} disabled={!cfg.provider} onChange={(e) => onChange(e.target.value)} placeholder="Provider default" options={list.map((m) => ({ value: m.id, label: m.label }))} />
      </Field>
    );
  }
  if (f.kind === 'textarea')
    return (
      <Field label={label} hint={f.hint}>
        <Textarea rows={3} value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder} />
      </Field>
    );
  return (
    <Field label={label} hint={f.hint}>
      <Input type={f.kind === 'number' ? 'number' : 'text'} min={f.min} max={f.max} step={f.step} value={value ?? ''} onChange={(e) => onChange(e.target.value)} placeholder={f.placeholder ?? (f.def !== undefined ? String(f.def) : undefined)} />
    </Field>
  );
}
