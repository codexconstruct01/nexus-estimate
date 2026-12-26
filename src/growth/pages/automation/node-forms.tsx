// Configuration forms for every workflow trigger and step type.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api, fmtDate, fmtNum } from '../../api.ts';
import { Button, Input, Select, Field, Seg, Switch, Checkbox, TemplateInput, Callout, CopyButton, FilterBuilder, Badge, useToast } from '../../ui.tsx';
import { EnrichForm, WaterfallForm, AiForm, AgentForm, HttpForm, FunctionCallForm } from './forms.tsx';
import { useShared, useProviders, TableSelect, ColumnSelect, useColumns, EntitySelect, ConnectionSelect, MapEditor, JsonInput, NumberInput } from './common.tsx';

export interface NodeFormProps {
  nodeId: string;
  type: string;
  config: any;
  onChange: (patch: any) => void;
  suggestions: string[];
  workflow: any; // GET /workflows/:id (webhook, status, id)
}

const CRON_PRESETS = [
  { value: '*/15 * * * *', label: 'Every 15 minutes' },
  { value: '0 * * * *', label: 'Every hour' },
  { value: '0 9 * * *', label: 'Every day at 09:00' },
  { value: '0 9 * * 1-5', label: 'Weekdays at 09:00' },
  { value: '0 9 * * 1', label: 'Mondays at 09:00' },
  { value: '0 9 1 * *', label: 'First of the month at 09:00' },
];
const CRM_OBJECTS = ['contacts', 'companies', 'deals', 'leads'];
const COMPANY_KEYS = ['name', 'domain', 'website', 'linkedin_url', 'industry', 'employees', 'description', 'phone', 'country', 'city', 'address'];
const PERSON_KEYS = ['email', 'first_name', 'last_name', 'full_name', 'title', 'linkedin_url', 'phone', 'company_name', 'company_domain', 'country', 'city'];

function timezones(): string[] {
  try {
    return (Intl as any).supportedValuesOf('timeZone');
  } catch {
    return ['UTC'];
  }
}

function SampleField({ config, onChange, field = 'sample', label = 'Sample payload', hint }: { config: any; onChange: (p: any) => void; field?: string; label?: string; hint?: string }) {
  return (
    <Field label={label} hint={hint ?? 'Used as the default test-run payload and for {{trigger.…}} suggestions.'}>
      <JsonInput value={config[field] ?? {}} onChange={(v) => onChange({ [field]: v })} rows={5} placeholder={'{ "email": "ada@example.com", "website": "example.com" }'} />
    </Field>
  );
}

// ------------------------------------------------------------------------------------------------ triggers

function ScheduleTrigger({ config, onChange }: NodeFormProps) {
  const preset = CRON_PRESETS.find((p) => p.value === config.cron)?.value ?? 'custom';
  return (
    <>
      <Field label="Repeat">
        <Select value={preset} options={[...CRON_PRESETS, { value: 'custom', label: 'Custom cron expression' }]} onChange={(e) => e.target.value !== 'custom' && onChange({ cron: e.target.value })} />
      </Field>
      <div className="grid cols-2">
        <Field label="Cron" hint="minute hour day month weekday">
          <Input className="code" value={config.cron ?? ''} onChange={(e) => onChange({ cron: e.target.value })} placeholder="0 9 * * 1-5" />
        </Field>
        <Field label="Timezone">
          <Input value={config.timezone ?? 'UTC'} list="wf-tz" onChange={(e) => onChange({ timezone: e.target.value })} />
          <datalist id="wf-tz">{timezones().map((t) => <option key={t} value={t} />)}</datalist>
        </Field>
      </div>
      <SampleField config={config} onChange={onChange} field="payload" label="Payload" hint="Merged into every scheduled run as trigger data." />
      <div className="small faint">The schedule is validated when you publish and runs only while the workflow is active.</div>
    </>
  );
}

function WebhookTrigger({ config, onChange, workflow }: NodeFormProps) {
  const hook = workflow?.webhook;
  const url = hook ? `${window.location.origin}/hooks/${hook.token}` : null;
  return (
    <>
      {url ? (
        <Field label="Webhook URL" hint={workflow.status === 'active' ? 'Accepting requests. POST a JSON object or an array of objects (up to 100 runs per request).' : 'Paused or draft: requests are rejected until the workflow is active.'}>
          <div className="row">
            <Input readOnly value={url} className="code" onFocus={(e) => e.target.select()} />
            <CopyButton text={url} />
          </div>
          <div className="row wrap small faint" style={{ marginTop: 4 }}>
            <Badge tone={workflow.status === 'active' ? 'ok' : 'warn'}>{workflow.status === 'active' ? 'enabled' : 'disabled'}</Badge>
            <span>{fmtNum(hook.request_count)} requests</span>
            <span>· last {hook.last_received_at ? fmtDate(hook.last_received_at) : 'never'}</span>
          </div>
        </Field>
      ) : (
        <Callout tone="info">Publish the workflow and activate it to create the webhook URL.</Callout>
      )}
      {url && (
        <Field label="Example">
          <pre className="small">{`curl -X POST ${url} \\\n  -H 'content-type: application/json' \\\n  ${config.secret ? "-H 'x-loam-secret: <secret>' \\\n  " : ''}-d '${JSON.stringify(config.sample && Object.keys(config.sample).length ? config.sample : { email: 'ada@example.com' })}'`}</pre>
        </Field>
      )}
      <Field label="Shared secret" hint="Optional. Callers send it as x-loam-secret, or sign the body with HMAC-SHA256 in x-loam-signature. Applied when the URL is created.">
        <Input type="password" autoComplete="new-password" value={config.secret ?? ''} onChange={(e) => onChange({ secret: e.target.value || undefined })} />
      </Field>
      <SampleField config={config} onChange={onChange} />
    </>
  );
}

function SignalTrigger({ config, onChange }: NodeFormProps) {
  const types = useShared<Record<string, any>>('/signals/types');
  const sel: string[] = config.signal_types ?? [];
  return (
    <>
      <Field label="Monitor" hint="Optional. Leave blank to react to signals from every monitor.">
        <EntitySelect path="/signals/monitors" value={config.monitor_id} onChange={(v) => onChange({ monitor_id: v || undefined })} toOption={(m) => ({ value: m.id, label: `${m.name} · ${m.type}` })} placeholder="Any monitor" empty={<Link to="/signals">Set up a monitor</Link>} />
      </Field>
      <Field label="Signal types" hint="None selected means every type.">
        <div className="col" style={{ gap: 4 }}>
          {Object.entries(types.data ?? {}).map(([id, t]: [string, any]) => (
            <Checkbox key={id} checked={sel.includes(id)} onChange={(c) => onChange({ signal_types: c ? [...sel, id] : sel.filter((x) => x !== id) })} label={<span className="small">{t.label} <span className="faint">· {t.entity}</span></span>} />
          ))}
        </div>
      </Field>
    </>
  );
}

function CrmEventTrigger({ config, onChange }: NodeFormProps) {
  const { providers } = useProviders();
  const crms = providers.filter((p) => p.capabilities?.crm);
  return (
    <>
      <Field label="CRM" hint="Fires when a CRM sync imports a created or updated record.">
        <Select value={config.provider ?? ''} placeholder="Any CRM" options={crms.map((p) => ({ value: p.id, label: `${p.name}${p.availability === 'not_configured' ? ' — not connected' : ''}` }))} onChange={(e) => onChange({ provider: e.target.value || undefined })} />
      </Field>
      <div className="grid cols-2">
        <Field label="Object">
          <Select value={config.object ?? ''} placeholder="Any object" options={CRM_OBJECTS} onChange={(e) => onChange({ object: e.target.value || undefined })} />
        </Field>
        <Field label="Event">
          <Select value={config.event ?? 'any'} options={[{ value: 'any', label: 'Created or updated' }, { value: 'created', label: 'Created' }, { value: 'updated', label: 'Updated' }]} onChange={(e) => onChange({ event: e.target.value })} />
        </Field>
      </div>
      <div className="small faint">CRM events come from <Link to="/integrations">CRM syncs</Link> that import records.</div>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ logic

function ExprInput({ value, onChange, suggestions, placeholder }: { value: string; onChange: (v: string) => void; suggestions: string[]; placeholder?: string }) {
  return <TemplateInput code value={value ?? ''} onChange={onChange} suggestions={suggestions} placeholder={placeholder ?? '{{steps.score.score}} >= 30'} />;
}

function TransformForm({ config, onChange, suggestions }: NodeFormProps) {
  const rows: any[] = config.assignments ?? [];
  const set = (i: number, p: any) => onChange({ assignments: rows.map((r, j) => (j === i ? { ...r, ...p } : r)) });
  return (
    <Field label="Set fields" hint="Each field is available as {{steps.<this>.key}} and {{vars.key}}. Formulas use the formula language; templates render text.">
      <div className="auto-rows">
        {rows.map((a, i) => (
          <div key={i} className="auto-step">
            <div className="sb" style={{ gap: 8 }}>
              <div className="row wrap">
                <div className="grow"><Input sm placeholder="key" value={a.key ?? ''} onChange={(e) => set(i, { key: e.target.value.replace(/\s+/g, '_') })} /></div>
                <Seg value={a.mode === 'formula' ? 'formula' : 'template'} options={[{ value: 'template', label: 'Template' }, { value: 'formula', label: 'Formula' }]} onChange={(m) => set(i, { mode: m })} />
                <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange({ assignments: rows.filter((_, j) => j !== i) })} aria-label="Remove field" />
              </div>
              <TemplateInput code={a.mode === 'formula'} value={a.value ?? ''} onChange={(v) => set(i, { value: v })} suggestions={suggestions} placeholder={a.mode === 'formula' ? 'LOWER({{trigger.email}})' : 'Hello {{trigger.first_name}}'} />
            </div>
          </div>
        ))}
        <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange({ assignments: [...rows, { key: '', mode: 'template', value: '' }] })}>Add field</Button></div>
      </div>
    </Field>
  );
}

function ScoreForm({ config, onChange, suggestions }: NodeFormProps) {
  const rules: any[] = config.rules ?? [];
  const tiers: any[] = config.tiers ?? [];
  return (
    <>
      <div className="grid cols-2">
        <Field label="Output key">
          <Input value={config.output_key ?? 'score'} onChange={(e) => onChange({ output_key: e.target.value.replace(/\s+/g, '_') })} />
        </Field>
        <Field label="Base score">
          <NumberInput value={config.base ?? 0} onChange={(n) => onChange({ base: n ?? 0 })} />
        </Field>
      </div>
      <Field label="Rules" hint="Points are added when the expression is true.">
        <div className="auto-rows">
          {rules.map((r, i) => (
            <div key={i} className="auto-step">
              <div className="sb" style={{ gap: 8 }}>
                <div className="row">
                  <div className="grow"><Input sm placeholder="label" value={r.label ?? ''} onChange={(e) => onChange({ rules: rules.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} /></div>
                  <div style={{ width: 80 }}><NumberInput sm value={r.points} onChange={(n) => onChange({ rules: rules.map((x, j) => (j === i ? { ...x, points: n ?? 0 } : x)) })} placeholder="points" /></div>
                  <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange({ rules: rules.filter((_, j) => j !== i) })} aria-label="Remove rule" />
                </div>
                <ExprInput value={r.expression} onChange={(v) => onChange({ rules: rules.map((x, j) => (j === i ? { ...x, expression: v } : x)) })} suggestions={suggestions} placeholder="!PERSONAL_EMAIL({{trigger.email}})" />
              </div>
            </div>
          ))}
          <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange({ rules: [...rules, { label: '', expression: '', points: 10 }] })}>Add rule</Button></div>
        </div>
      </Field>
      <Field label="Tiers" hint="The highest tier whose minimum is reached is returned as tier.">
        <div className="auto-rows">
          {tiers.map((t, i) => (
            <div key={i} className="auto-row">
              <div className="grow"><Input sm placeholder="label (A, Hot…)" value={t.label ?? ''} onChange={(e) => onChange({ tiers: tiers.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} /></div>
              <div style={{ width: 90 }}><NumberInput sm value={t.min} onChange={(n) => onChange({ tiers: tiers.map((x, j) => (j === i ? { ...x, min: n ?? 0 } : x)) })} placeholder="min" /></div>
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange({ tiers: tiers.filter((_, j) => j !== i) })} aria-label="Remove tier" />
            </div>
          ))}
          <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange({ tiers: [...tiers, { label: '', min: 0 }] })}>Add tier</Button></div>
        </div>
      </Field>
    </>
  );
}

function ConditionForm({ config, onChange, suggestions }: NodeFormProps) {
  const mode = config.filter ? 'rules' : 'expression';
  return (
    <>
      <Seg value={mode} options={[{ value: 'expression', label: 'Expression' }, { value: 'rules', label: 'Rules' }]} onChange={(m) => onChange(m === 'rules' ? { filter: config.filter ?? { op: 'and', rules: [{ field: suggestions[0] ?? 'trigger.email', cmp: 'not_empty', value: '' }] } } : { filter: undefined })} />
      {mode === 'expression' ? (
        <Field label="Continue on the true path when" hint="Formula, e.g. {{steps.score.score}} >= 30 && !!{{trigger.email}}">
          <ExprInput value={config.expression} onChange={(v) => onChange({ expression: v })} suggestions={suggestions} />
        </Field>
      ) : (
        <Field label="Continue on the true path when">
          <FilterBuilder value={config.filter} onChange={(f) => onChange({ filter: f })} fields={suggestions.map((s) => ({ value: s, label: s }))} />
        </Field>
      )}
      <div className="small faint">Connect the green handle for true and the amber handle for false.</div>
    </>
  );
}

function BranchForm({ config, onChange, suggestions }: NodeFormProps) {
  const cases: any[] = config.cases ?? [];
  return (
    <Field label="Cases" hint="Evaluated in order; the first true case is taken, otherwise default. Each case has its own handle.">
      <div className="auto-rows">
        {cases.map((c, i) => (
          <div key={i} className="auto-step">
            <div className="sb" style={{ gap: 8 }}>
              <div className="row">
                <Badge tone="violet">case_{i}</Badge>
                <div className="grow"><Input sm placeholder="label" value={c.label ?? ''} onChange={(e) => onChange({ cases: cases.map((x, j) => (j === i ? { ...x, label: e.target.value } : x)) })} /></div>
                <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange({ cases: cases.filter((_, j) => j !== i) })} aria-label="Remove case" />
              </div>
              <ExprInput value={c.expression} onChange={(v) => onChange({ cases: cases.map((x, j) => (j === i ? { ...x, expression: v } : x)) })} suggestions={suggestions} placeholder={'{{steps.score.tier}} == "A"'} />
            </div>
          </div>
        ))}
        <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange({ cases: [...cases, { label: `Case ${cases.length + 1}`, expression: '' }] })}>Add case</Button></div>
        {cases.length > 0 && <div className="tiny faint">Removing a case renumbers the handles after it; reconnect those edges.</div>}
      </div>
    </Field>
  );
}

function DelayForm({ config, onChange }: NodeFormProps) {
  return (
    <div className="grid cols-4">
      {(['days', 'hours', 'minutes', 'seconds'] as const).map((k) => (
        <Field key={k} label={k[0].toUpperCase() + k.slice(1)}>
          <NumberInput value={config[k]} min={0} onChange={(n) => onChange({ [k]: n })} placeholder="0" />
        </Field>
      ))}
    </div>
  );
}

function StopForm({ config, onChange, suggestions }: NodeFormProps) {
  return (
    <>
      <Field label="End the run as">
        <Seg value={config.status === 'failed' ? 'failed' : 'succeeded'} options={[{ value: 'succeeded', label: 'Succeeded' }, { value: 'failed', label: 'Failed' }]} onChange={(s) => onChange({ status: s })} />
      </Field>
      <Field label="Message" hint="Recorded as the run error when ending as failed.">
        <TemplateInput value={config.message ?? ''} onChange={(v) => onChange({ message: v || undefined })} suggestions={suggestions} />
      </Field>
    </>
  );
}

function WorkflowPicker({ value, onChange, selfId }: { value: string | undefined; onChange: (v: string) => void; selfId: string }) {
  const list = useShared<any[]>('/workflows');
  const w = (list.data ?? []).find((x) => x.id === value);
  return (
    <div className="col" style={{ gap: 4 }}>
      <EntitySelect path="/workflows" value={value} onChange={onChange} filter={(x) => x.id !== selfId} toOption={(x) => ({ value: x.id, label: `${x.name}${x.version ? ` · v${x.version}` : ' · unpublished'}` })} placeholder="Choose a workflow…" />
      {w && !w.published_graph && <div className="small" style={{ color: 'var(--warn)' }}>“{w.name}” is not published; live runs will fail (test runs use its draft). <Link to={`/workflows/${w.id}`}>Open</Link></div>}
    </div>
  );
}

function RunWorkflowForm({ config, onChange, suggestions, workflow }: NodeFormProps) {
  return (
    <>
      <Field label="Workflow" hint="The child receives the inputs below as its trigger data.">
        <WorkflowPicker value={config.workflow_id} onChange={(v) => onChange({ workflow_id: v })} selfId={workflow.id} />
      </Field>
      <Field label="Inputs">
        <MapEditor value={config.inputs} onChange={(v) => onChange({ inputs: v })} suggestions={suggestions} addLabel="Add input" />
      </Field>
      <Switch on={config.wait !== false} onChange={(v) => onChange({ wait: v ? undefined : false })} label={<span className="small">Wait for the child run to finish (its vars become outputs)</span>} />
    </>
  );
}

function ForEachForm({ config, onChange, suggestions, workflow }: NodeFormProps) {
  return (
    <>
      <Field label="List to loop over" hint="Path to an array in the run context.">
        <Input className="code" value={config.items_path ?? ''} list="wf-items" onChange={(e) => onChange({ items_path: e.target.value })} placeholder="trigger.items" />
        <datalist id="wf-items">{suggestions.map((s) => <option key={s} value={s} />)}</datalist>
      </Field>
      <Field label="Run this workflow for each item" hint="Each child gets {item, index, parent} as trigger data.">
        <WorkflowPicker value={config.workflow_id} onChange={(v) => onChange({ workflow_id: v })} selfId={workflow.id} />
      </Field>
      <Field label="Max items">
        <NumberInput value={config.max_items} min={1} max={5000} onChange={(n) => onChange({ max_items: n })} placeholder="500" />
      </Field>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ tables & records

function TableLookupForm({ config, onChange, suggestions }: NodeFormProps) {
  const { columns } = useColumns(config.table_id);
  const ret: string[] = config.return_column_ids ?? [];
  return (
    <>
      <Field label="Table">
        <TableSelect value={config.table_id} onChange={(v) => onChange({ table_id: v, match_column_id: undefined, return_column_ids: undefined })} />
      </Field>
      <div className="grid cols-2">
        <Field label="Match column">
          <ColumnSelect tableId={config.table_id} value={config.match_column_id} onChange={(v) => onChange({ match_column_id: v })} />
        </Field>
        <Field label="Match">
          <Select value={config.operator ?? 'equals'} options={[{ value: 'equals', label: 'equals (case-insensitive)' }, { value: 'contains', label: 'contains' }]} onChange={(e) => onChange({ operator: e.target.value })} />
        </Field>
      </div>
      <Field label="Value">
        <TemplateInput value={config.value_template ?? ''} onChange={(v) => onChange({ value_template: v })} suggestions={suggestions} placeholder="{{trigger.domain}}" />
      </Field>
      <Field label="Return">
        <Select value={config.return ?? 'first'} options={[{ value: 'first', label: 'First matching row' }, { value: 'all', label: 'All matching rows (up to 100)' }, { value: 'count', label: 'Number of matches' }]} onChange={(e) => onChange({ return: e.target.value })} />
      </Field>
      {config.return !== 'count' && columns.length > 0 && (
        <Field label="Columns to return" hint="None selected returns every column.">
          <div className="row wrap" style={{ gap: 10 }}>
            {columns.map((c) => <Checkbox key={c.id} checked={ret.includes(c.id)} onChange={(on) => onChange({ return_column_ids: on ? [...ret, c.id] : ret.filter((x) => x !== c.id) })} label={<span className="small">{c.name}</span>} />)}
          </div>
        </Field>
      )}
    </>
  );
}

function AddRowForm({ config, onChange, suggestions }: NodeFormProps) {
  const { columns } = useColumns(config.table_id);
  return (
    <>
      <Field label="Table">
        <TableSelect value={config.table_id} onChange={(v) => onChange({ table_id: v, dedupe_column_id: undefined })} />
      </Field>
      <Field label="Values by column name">
        <MapEditor key={config.table_id ?? 'none'} value={config.values} onChange={(v) => onChange({ values: v })} suggestions={suggestions} keyOptions={columns.filter((c) => c.kind !== 'formula' && c.kind !== 'field').map((c) => c.name)} keyPlaceholder="Column" addLabel="Add value" />
      </Field>
      <Field label="Skip duplicates by" hint="Optional. Rows whose value already exists in this column are not added.">
        <ColumnSelect tableId={config.table_id} value={config.dedupe_column_id} onChange={(v) => onChange({ dedupe_column_id: v || undefined })} placeholder="Table default" />
      </Field>
      <Switch on={!!config.create_columns} onChange={(v) => onChange({ create_columns: v || undefined })} label={<span className="small">Create missing columns automatically</span>} />
    </>
  );
}

function UpdateRowForm({ config, onChange, suggestions }: NodeFormProps) {
  const { columns } = useColumns(config.table_id);
  return (
    <>
      <Field label="Table">
        <TableSelect value={config.table_id} onChange={(v) => onChange({ table_id: v })} />
      </Field>
      <Field label="Row id" hint="Usually {{trigger._row_id}} from a lookup or {{steps.<add_row>.row_id}}.">
        <TemplateInput value={config.row_id ?? ''} onChange={(v) => onChange({ row_id: v })} suggestions={suggestions} placeholder="{{steps.table_lookup.result._row_id}}" />
      </Field>
      <Field label="Values by column name">
        <MapEditor key={config.table_id ?? 'none'} value={config.values} onChange={(v) => onChange({ values: v })} suggestions={suggestions} keyOptions={columns.filter((c) => c.kind !== 'formula' && c.kind !== 'field').map((c) => c.name)} keyPlaceholder="Column" addLabel="Add value" />
      </Field>
    </>
  );
}

function RecordUpsertForm({ config, onChange, suggestions }: NodeFormProps) {
  const people = config.entity === 'people';
  return (
    <>
      <Field label="Record type">
        <Seg value={people ? 'people' : 'companies'} options={[{ value: 'companies', label: 'Company' }, { value: 'people', label: 'Person' }]} onChange={(e) => onChange({ entity: e })} />
      </Field>
      <Field label="Values" hint={people ? 'Matched by email, then LinkedIn URL, then name + company.' : 'Matched by domain, then name.'}>
        <MapEditor key={people ? 'p' : 'c'} value={config.values} onChange={(v) => onChange({ values: v })} suggestions={suggestions} keyOptions={people ? PERSON_KEYS : COMPANY_KEYS} addLabel="Add value" />
      </Field>
      <Switch on={!!config.overwrite} onChange={(v) => onChange({ overwrite: v || undefined })} label={<span className="small">Overwrite existing values (otherwise only fill blanks)</span>} />
    </>
  );
}

function AudienceAddForm({ config, onChange, suggestions }: NodeFormProps) {
  return (
    <>
      <Field label="Audience">
        <EntitySelect path="/audiences" value={config.audience_id} onChange={(v) => onChange({ audience_id: v })} toOption={(a) => ({ value: a.id, label: `${a.name} · ${a.entity ?? ''}` })} placeholder="Choose an audience…" empty={<Link to="/audiences?new=1">Create an audience</Link>} />
      </Field>
      <Field label="Record id" hint="A company or person record id, usually from a Save to records step.">
        <TemplateInput value={config.record_id ?? ''} onChange={(v) => onChange({ record_id: v })} suggestions={suggestions} placeholder="{{steps.record_upsert.record_id}}" />
      </Field>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ CRM & messaging

function CrmForm({ config, onChange, suggestions, type }: NodeFormProps) {
  const toast = useToast();
  const [fields, setFields] = useState<{ key: string; label: string }[]>([]);
  const [loading, setLoading] = useState(false);
  const loadFields = async () => {
    setLoading(true);
    try {
      const r = await api.get(`/integrations/connections/${config.credential_id}/fields?object=${encodeURIComponent(config.object ?? 'contacts')}`);
      setFields(r);
      toast(`Loaded ${r.length} fields`);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setLoading(false);
    }
  };
  return (
    <>
      <Field label="CRM connection">
        <ConnectionSelect capability="crm" value={config.credential_id} onChange={(v) => onChange({ credential_id: v || undefined })} />
      </Field>
      <div className="row wrap" style={{ alignItems: 'flex-end' }}>
        <div className="grow">
          <Field label="Object">
            <Select value={config.object ?? 'contacts'} options={CRM_OBJECTS} onChange={(e) => onChange({ object: e.target.value })} />
          </Field>
        </div>
        <Button size="sm" icon="download" loading={loading} disabled={!config.credential_id} onClick={loadFields}>Load fields</Button>
      </div>
      <div className="grid cols-2">
        <Field label={type === 'crm.lookup' ? 'Find by field' : 'Match on field'} hint={type === 'crm.upsert' ? 'Optional. Updates the record whose field equals the value; otherwise creates one.' : undefined}>
          <Input value={config.match_field ?? ''} list="crm-fields" onChange={(e) => onChange({ match_field: e.target.value || undefined })} placeholder="email" />
        </Field>
        <Field label="Value">
          <TemplateInput value={config.match_value ?? ''} onChange={(v) => onChange({ match_value: v })} suggestions={suggestions} placeholder="{{trigger.email}}" />
        </Field>
      </div>
      <datalist id="crm-fields">{fields.map((f) => <option key={f.key} value={f.key}>{f.label}</option>)}</datalist>
      {type === 'crm.upsert' && (
        <Field label="Properties">
          <MapEditor key={`${config.credential_id}-${fields.length}`} value={config.properties} onChange={(v) => onChange({ properties: v })} suggestions={suggestions} keyOptions={fields.map((f) => f.key)} keyPlaceholder="CRM property" addLabel="Add property" />
        </Field>
      )}
    </>
  );
}

function MessageForm({ config, onChange, suggestions }: NodeFormProps) {
  return (
    <>
      <Field label="Slack or Teams connection">
        <ConnectionSelect capability="messaging" value={config.credential_id} onChange={(v) => onChange({ credential_id: v || undefined })} />
      </Field>
      <Field label="Channel" hint="Slack channel such as #alerts. Teams webhooks post to their configured channel.">
        <TemplateInput value={config.channel ?? ''} onChange={(v) => onChange({ channel: v })} suggestions={suggestions} placeholder="#signals" />
      </Field>
      <Field label="Message">
        <TemplateInput multiline rows={4} value={config.text ?? ''} onChange={(v) => onChange({ text: v })} suggestions={suggestions} placeholder="New lead: {{trigger.email}} (score {{steps.score.score}})" />
      </Field>
    </>
  );
}

function NotifyForm({ config, onChange, suggestions }: NodeFormProps) {
  return (
    <>
      <Field label="Recipient">
        <EntitySelect path="/members" value={config.user_id} onChange={(v) => onChange({ user_id: v || undefined })} toOption={(m) => ({ value: m.user_id, label: `${m.name || m.email} · ${m.role}` })} placeholder="Everyone in the workspace" />
      </Field>
      <Field label="Title">
        <TemplateInput value={config.title ?? ''} onChange={(v) => onChange({ title: v })} suggestions={suggestions} placeholder="New lead: {{trigger.email}}" />
      </Field>
      <Field label="Body">
        <TemplateInput multiline rows={3} value={config.body ?? ''} onChange={(v) => onChange({ body: v })} suggestions={suggestions} />
      </Field>
      <Field label="Link" hint="Optional in-app path; defaults to this run.">
        <Input value={config.link ?? ''} onChange={(e) => onChange({ link: e.target.value || undefined })} placeholder="/records/companies" />
      </Field>
    </>
  );
}

function EmailForm({ config, onChange, suggestions }: NodeFormProps) {
  return (
    <>
      <Field label="Send from">
        <EntitySelect path="/sequencer/senders" value={config.sender_id} onChange={(v) => onChange({ sender_id: v })} toOption={(s) => ({ value: s.id, label: `${s.display_name ? `${s.display_name} <${s.email}>` : s.email}${s.status !== 'active' ? ` (${s.status})` : ''}` })} placeholder="Choose a sender…" empty={<Link to="/sequencer">Add a sender account</Link>} />
      </Field>
      <Field label="To">
        <TemplateInput value={config.to ?? ''} onChange={(v) => onChange({ to: v })} suggestions={suggestions} placeholder="{{trigger.email}}" />
      </Field>
      <Field label="Subject">
        <TemplateInput value={config.subject ?? ''} onChange={(v) => onChange({ subject: v })} suggestions={suggestions} />
      </Field>
      <Field label="Body">
        <TemplateInput multiline rows={6} value={config.body ?? ''} onChange={(v) => onChange({ body: v })} suggestions={suggestions} />
      </Field>
      <Callout tone="warn">Suppressed addresses are rejected. Test runs and “Test this step” send a real email from this sender.</Callout>
    </>
  );
}

function EnrollForm({ config, onChange, suggestions }: NodeFormProps) {
  return (
    <>
      <Field label="Campaign">
        <EntitySelect path="/sequencer/campaigns" value={config.campaign_id} onChange={(v) => onChange({ campaign_id: v })} toOption={(c) => ({ value: c.id, label: `${c.name} · ${c.status}` })} placeholder="Choose a campaign…" empty={<Link to="/sequencer?new=1">Create a campaign</Link>} />
      </Field>
      <Field label="Email">
        <TemplateInput value={config.email ?? ''} onChange={(v) => onChange({ email: v })} suggestions={suggestions} placeholder="{{trigger.email}}" />
      </Field>
      <Field label="Merge fields" hint="Available in campaign templates, e.g. first_name, company.">
        <MapEditor value={config.merge} onChange={(v) => onChange({ merge: v })} suggestions={suggestions} keyOptions={['first_name', 'last_name', 'company', 'title']} addLabel="Add merge field" />
      </Field>
    </>
  );
}

// ------------------------------------------------------------------------------------------------ dispatch

export function NodeConfigForm(p: NodeFormProps) {
  const { type, config, onChange, suggestions } = p;
  const fp = { config, onChange, suggestions };
  switch (type) {
    case 'trigger.manual':
      return (
        <>
          <Callout tone="info">Runs when you start it with “Test run”, from another workflow, or through the API (POST /api/w/…/workflows/{p.workflow.id}/run).</Callout>
          <SampleField config={config} onChange={onChange} />
        </>
      );
    case 'trigger.schedule': return <ScheduleTrigger {...p} />;
    case 'trigger.webhook': return <WebhookTrigger {...p} />;
    case 'trigger.row_added':
      return (
        <>
          <Field label="Table to watch" hint="Starts a run for every new row; the row's values are available by column name, e.g. {{trigger.Domain}}.">
            <TableSelect value={config.table_id} onChange={(v) => onChange({ table_id: v })} />
          </Field>
          <SampleField config={config} onChange={onChange} hint="Used for test runs." />
        </>
      );
    case 'trigger.audience_joined':
      return (
        <>
          <Field label="Audience" hint="Starts a run for every company or person that joins.">
            <EntitySelect path="/audiences" value={config.audience_id} onChange={(v) => onChange({ audience_id: v })} toOption={(a) => ({ value: a.id, label: `${a.name} · ${a.entity ?? ''}` })} placeholder="Choose an audience…" empty={<Link to="/audiences?new=1">Create an audience</Link>} />
          </Field>
          <SampleField config={config} onChange={onChange} hint="Used for test runs." />
        </>
      );
    case 'trigger.signal': return <><SignalTrigger {...p} /><SampleField config={config} onChange={onChange} hint="Used for test runs." /></>;
    case 'trigger.crm_event': return <><CrmEventTrigger {...p} /><SampleField config={config} onChange={onChange} hint="Used for test runs." /></>;
    case 'trigger.email_reply':
      return (
        <>
          <Field label="Campaign" hint="Optional. Leave blank to react to replies from every campaign.">
            <EntitySelect path="/sequencer/campaigns" value={config.campaign_id} onChange={(v) => onChange({ campaign_id: v || undefined })} toOption={(c) => ({ value: c.id, label: c.name })} placeholder="Any campaign" />
          </Field>
          <SampleField config={config} onChange={onChange} hint="Used for test runs." />
        </>
      );
    case 'trigger.workflow':
      return (
        <>
          <Callout tone="info">Runs when another workflow calls it with “Run workflow” or “For each item”. The caller's inputs become the trigger data.</Callout>
          <SampleField config={config} onChange={onChange} />
        </>
      );
    case 'enrich': return <EnrichForm {...fp} />;
    case 'waterfall': return <WaterfallForm {...fp} />;
    case 'http': return <HttpForm {...fp} />;
    case 'table.lookup': return <TableLookupForm {...p} />;
    case 'ai': return <AiForm {...fp} />;
    case 'agent': return <AgentForm {...fp} />;
    case 'function': return <FunctionCallForm {...fp} />;
    case 'transform': return <TransformForm {...p} />;
    case 'score': return <ScoreForm {...p} />;
    case 'condition': return <ConditionForm {...p} />;
    case 'branch': return <BranchForm {...p} />;
    case 'delay': return <DelayForm {...p} />;
    case 'stop': return <StopForm {...p} />;
    case 'run_workflow': return <RunWorkflowForm {...p} />;
    case 'for_each': return <ForEachForm {...p} />;
    case 'table.add_row': return <AddRowForm {...p} />;
    case 'table.update_row': return <UpdateRowForm {...p} />;
    case 'record.upsert': return <RecordUpsertForm {...p} />;
    case 'audience.add': return <AudienceAddForm {...p} />;
    case 'crm.upsert':
    case 'crm.lookup': return <CrmForm {...p} />;
    case 'message.send': return <MessageForm {...p} />;
    case 'notify': return <NotifyForm {...p} />;
    case 'email.send': return <EmailForm {...p} />;
    case 'campaign.enroll': return <EnrollForm {...p} />;
  }
  return <div className="small faint">This step has no settings.</div>;
}
