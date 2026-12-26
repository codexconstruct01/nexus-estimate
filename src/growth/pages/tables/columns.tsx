// Column builder: kind picker and per-kind editors (input, formula with AI generate + test, enrichment, waterfall,
// AI prompt, research agent, HTTP, lookup, function, send-to-table and CRM/messaging actions).
import React, { useEffect, useMemo, useState } from 'react';
import { api, useApi } from '../../api.ts';
import { Button, Input, Select, Field, Textarea, Drawer, Switch, Icon, Badge, TemplateInput, KeyValueEditor, Callout, JsonView, Seg, useToast, Spinner } from '../../ui.tsx';

export const KIND_META: Record<string, { label: string; short: string; desc: string; icon: string }> = {
  input: { label: 'Input', short: 'Aa', desc: 'Values you type, paste, import or receive by webhook.', icon: 'edit' },
  formula: { label: 'Formula', short: 'ƒx', desc: 'Compute from other columns with a JavaScript-style expression. Free.', icon: 'fn' },
  enrichment: { label: 'Enrichment', short: '⊕', desc: 'Look up data from a provider (public sources, your keys, or platform credits).', icon: 'plug' },
  waterfall: { label: 'Waterfall', short: '≋', desc: 'Try several providers in order until one returns a valid result.', icon: 'waterfall' },
  ai: { label: 'AI prompt', short: 'AI', desc: 'Ask a model to summarize, classify, score or write using row values.', icon: 'sparkle' },
  agent: { label: 'Research agent', short: '◎', desc: 'An AI agent browses the web and returns cited, structured fields.', icon: 'bot' },
  http: { label: 'HTTP API', short: '{}', desc: 'Call any API with row values and extract fields from the JSON.', icon: 'code' },
  lookup: { label: 'Lookup', short: '⇄', desc: 'Find matching rows in another table. Free.', icon: 'link' },
  function: { label: 'Function', short: 'λ', desc: 'Run a reusable function your team published.', icon: 'fn' },
  action: { label: 'Action', short: '→', desc: 'Write to a CRM, post to Slack/Teams, or call Zapier/Make/n8n.', icon: 'send' },
  send_to_table: { label: 'Send to table', short: '↳', desc: 'Copy mapped values from each row into another table. Free.', icon: 'table' },
  field: { label: 'Result field', short: '·', desc: 'A field extracted from another column’s result.', icon: 'layers' },
};

const DATA_TYPES = ['text', 'number', 'date', 'url', 'email', 'phone', 'checkbox', 'select', 'currency', 'json', 'image'];

const AVAIL: Record<string, { label: string; tone?: 'ok' | 'info' | 'violet' }> = {
  keyless: { label: 'Free · public', tone: 'info' },
  connected: { label: 'Your key', tone: 'ok' },
  platform: { label: 'Platform credits', tone: 'violet' },
  not_configured: { label: 'Not connected' },
};

function toPairs(o: Record<string, any> | undefined) {
  return Object.entries(o ?? {}).map(([key, value]) => ({ key, value: String(value ?? '') }));
}
function fromPairs(p: { key: string; value: string }[]) {
  return Object.fromEntries(p.filter((x) => x.key).map((x) => [x.key, x.value]));
}

// Guess a sensible default mapping for an operation's inputs from the table's column names.
function guessInputs(op: any, columns: any[]) {
  const names = columns.map((c) => c.name);
  const pick = (...cands: string[]) => names.find((n) => cands.some((c) => n.toLowerCase() === c.toLowerCase())) ?? names.find((n) => cands.some((c) => n.toLowerCase().includes(c.toLowerCase())));
  const map: Record<string, string> = {};
  for (const i of op?.inputs ?? []) {
    const k = i.key;
    const n =
      k === 'domain' || k === 'company_domain' || k === 'url' ? pick('Domain', 'Company Domain', 'Website', 'URL') :
      k === 'first_name' ? pick('First Name') :
      k === 'last_name' ? pick('Last Name') :
      k === 'full_name' || k === 'name' ? pick('Full Name', 'Name') :
      k === 'email' ? pick('Email', 'Work Email') :
      k === 'linkedin_url' ? pick('LinkedIn URL', 'LinkedIn') :
      k === 'company_name' || k === 'query' ? pick('Company Name', 'Company', 'Name') :
      pick(i.label, k);
    if (n) map[k] = `{{${n}}}`;
  }
  return map;
}

export function ColumnDrawer({ table, column, onClose, onSaved }: { table: any; column?: any; onClose: () => void; onSaved: (c: any, runNow: boolean) => void }) {
  const editing = !!column;
  const [kind, setKind] = useState<string>(column?.kind ?? '');
  const [name, setName] = useState<string>(column?.name ?? '');
  const [dataType, setDataType] = useState<string>(column?.data_type ?? 'text');
  const [config, setConfig] = useState<any>(column?.config ?? {});
  const [autoRun, setAutoRun] = useState<boolean>(column ? !!column.auto_run : false);
  const [validation, setValidation] = useState<any>(column?.validation ?? {});
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState<string | null>(null);
  const toast = useToast();
  const colNames = table.columns.filter((c: any) => c.id !== column?.id).map((c: any) => c.name);
  const save = async (runNow: boolean) => {
    setBusy(true);
    setErr(null);
    try {
      const body: any = { name: name.trim(), config, auto_run: autoRun, data_type: dataType, validation };
      const c = editing ? await api.patch(`/tables/${table.id}/columns/${column.id}`, body) : await api.post(`/tables/${table.id}/columns`, { ...body, kind });
      toast(editing ? 'Column updated' : 'Column added');
      onSaved(c, runNow);
    } catch (e: any) {
      setErr(e.message);
    } finally {
      setBusy(false);
    }
  };
  const computed = kind && !['input', 'formula', 'field'].includes(kind);
  if (!kind) {
    return (
      <Drawer title="Add column" onClose={onClose} wide>
        <div className="grid cols-2">
          {Object.entries(KIND_META).filter(([k]) => k !== 'field').map(([k, m]) => (
            <button key={k} className="card pad" style={{ textAlign: 'left', cursor: 'pointer', display: 'flex', gap: 10, alignItems: 'flex-start', font: 'inherit', color: 'inherit' }} onClick={() => { setKind(k); if (k === 'ai' || k === 'agent') setDataType('text'); }}>
              <span className={`kind kind-${k}`} style={{ width: 28, height: 28, borderRadius: 7, display: 'grid', placeItems: 'center', flex: 'none' }}><Icon name={m.icon} /></span>
              <span><b>{m.label}</b><div className="small muted">{m.desc}</div></span>
            </button>
          ))}
        </div>
      </Drawer>
    );
  }
  return (
    <Drawer
      title={editing ? `Edit “${column.name}”` : `New ${KIND_META[kind].label.toLowerCase()} column`}
      onClose={onClose}
      wide
      footer={
        <>
          {err && <span className="small" style={{ color: 'var(--err)', marginRight: 'auto', maxWidth: 420 }}>{err}</span>}
          <Button onClick={onClose}>Cancel</Button>
          <Button variant={computed ? undefined : 'primary'} loading={busy} disabled={!name.trim()} onClick={() => save(false)}>{editing ? 'Save' : 'Add column'}</Button>
          {computed && <Button variant="primary" loading={busy} disabled={!name.trim()} onClick={() => save(true)}>{editing ? 'Save & run' : 'Add & run'}</Button>}
        </>
      }
    >
      {!editing && <Button size="sm" variant="ghost" icon="chevLeft" onClick={() => setKind('')}>All column types</Button>}
      <div className="grid cols-2">
        <Field label="Column name"><Input autoFocus value={name} onChange={(e) => setName(e.target.value)} /></Field>
        <Field label="Data type"><Select value={dataType} onChange={(e) => setDataType(e.target.value)} options={DATA_TYPES} /></Field>
      </div>
      {kind === 'input' && <InputEditor validation={validation} setValidation={setValidation} />}
      {kind === 'formula' && <FormulaEditor table={table} config={config} setConfig={setConfig} />}
      {(kind === 'enrichment' || kind === 'action') && <EnrichmentEditor table={table} config={config} setConfig={setConfig} actionMode={kind === 'action'} onName={(n) => !name && setName(n)} />}
      {kind === 'waterfall' && <WaterfallEditor table={table} config={config} setConfig={setConfig} onName={(n) => !name && setName(n)} />}
      {kind === 'ai' && <AIEditor table={table} config={config} setConfig={setConfig} colNames={colNames} />}
      {kind === 'agent' && <AgentEditor config={config} setConfig={setConfig} colNames={colNames} />}
      {kind === 'http' && <HttpEditor config={config} setConfig={setConfig} colNames={colNames} />}
      {kind === 'lookup' && <LookupEditor table={table} config={config} setConfig={setConfig} colNames={colNames} />}
      {kind === 'function' && <FunctionEditor config={config} setConfig={setConfig} colNames={colNames} />}
      {kind === 'send_to_table' && <SendEditor table={table} config={config} setConfig={setConfig} colNames={colNames} />}
      {kind === 'field' && <Field label="Extracted path" hint="Path inside the source column's result"><Input value={config.path ?? ''} onChange={(e) => setConfig({ ...config, path: e.target.value })} /></Field>}
      {computed && (
        <div className="card pad col">
          <b>Run settings</b>
          <Switch on={autoRun} onChange={setAutoRun} label="Auto-run when new rows arrive or the referenced columns change" />
          <Field label="Only run if (optional formula)" hint="e.g. !ISBLANK({{Domain}}) && !PERSONAL_EMAIL({{Email}}) — rows that don't match are skipped at no cost">
            <TemplateInput code value={config.run_if ?? ''} onChange={(v) => setConfig({ ...config, run_if: v || undefined })} suggestions={colNames} />
          </Field>
          {editing && <Callout tone="info">Saving a changed configuration marks existing results as stale; they are kept until you re-run.</Callout>}
        </div>
      )}
    </Drawer>
  );
}

function InputEditor({ validation, setValidation }: { validation: any; setValidation: (v: any) => void }) {
  return (
    <div className="card pad col">
      <b>Validation</b>
      <Switch on={!!validation.required} onChange={(v) => setValidation({ ...validation, required: v })} label="Required" />
      <div className="grid cols-3">
        <Field label="Pattern (regex)"><Input value={validation.regex ?? ''} onChange={(e) => setValidation({ ...validation, regex: e.target.value || undefined })} /></Field>
        <Field label="Min"><Input type="number" value={validation.min ?? ''} onChange={(e) => setValidation({ ...validation, min: e.target.value === '' ? undefined : Number(e.target.value) })} /></Field>
        <Field label="Max"><Input type="number" value={validation.max ?? ''} onChange={(e) => setValidation({ ...validation, max: e.target.value === '' ? undefined : Number(e.target.value) })} /></Field>
      </div>
      <Field label="Allowed values" hint="Comma-separated; leave blank for any"><Input value={(validation.allowed ?? []).join(', ')} onChange={(e) => setValidation({ ...validation, allowed: e.target.value ? e.target.value.split(',').map((s) => s.trim()).filter(Boolean) : undefined })} /></Field>
    </div>
  );
}

function FormulaEditor({ table, config, setConfig }: { table: any; config: any; setConfig: (c: any) => void }) {
  const [desc, setDesc] = useState('');
  const [gen, setGen] = useState<any>(null);
  const [test, setTest] = useState<any>(null);
  const [busy, setBusy] = useState('');
  const fns = useApi<any>('/formula/functions');
  const names = table.columns.map((c: any) => c.name);
  const runTest = async (expr = config.expression) => {
    setBusy('test');
    try {
      setTest(await api.post(`/tables/${table.id}/formula/test`, { expression: expr }));
    } finally {
      setBusy('');
    }
  };
  return (
    <>
      <Field label="Formula" hint="JavaScript expression. Reference columns as {{Column Name}}. Example: {{Employees}} >= 20 && {{Employees}} <= 200 ? 'fit' : 'no'">
        <TemplateInput multiline code rows={4} value={config.expression ?? ''} onChange={(v) => setConfig({ ...config, expression: v })} suggestions={names} />
      </Field>
      <div className="row">
        <Button size="sm" icon="play" loading={busy === 'test'} onClick={() => runTest()}>Test on first rows</Button>
      </div>
      {test && (test.ok ? (
        <div className="card">{test.results.map((r: any) => <div key={r.row_id} className="list-item small"><span className="faint mono">{r.row_id.slice(-6)}</span>{r.error ? <span style={{ color: 'var(--err)' }}>{r.error}</span> : <span className="mono">{JSON.stringify(r.value)}</span>}</div>)}{!test.results.length && <div className="list-item small faint">Add rows to see results</div>}</div>
      ) : <Callout tone="err">{test.error}</Callout>)}
      <div className="card pad col">
        <b><Icon name="sparkle" size={14} /> Generate with AI</b>
        <span className="small muted">Describe what to compute. Only your column names and types are sent to the model — never row data.</span>
        <div className="row"><Input value={desc} onChange={(e) => setDesc(e.target.value)} placeholder="e.g. extract the domain from Website and lowercase it" /><Button loading={busy === 'gen'} onClick={async () => { setBusy('gen'); try { const r = await api.post(`/tables/${table.id}/formula/generate`, { description: desc }); setGen(r); } catch (e: any) { setGen({ error: e.message }); } finally { setBusy(''); } }}>Generate</Button></div>
        {gen && (gen.error ? <Callout tone="err">{gen.error}</Callout> : (
          <div className="col">
            <pre>{gen.expression}</pre>
            <div className="small muted">{gen.explanation}</div>
            {!gen.valid && <Callout tone="warn">The generated formula doesn't parse: {gen.error}</Callout>}
            <div><Button size="sm" variant="primary" onClick={() => { setConfig({ ...config, expression: gen.expression }); runTest(gen.expression); }}>Use this formula</Button></div>
          </div>
        ))}
      </div>
      {fns.data && <details><summary className="small muted" style={{ cursor: 'pointer' }}>Function reference</summary><div className="small mono" style={{ marginTop: 6, lineHeight: 1.8 }}>{fns.data.functions.join(' · ')}<br />{fns.data.globals.join(' · ')}</div></details>}
    </>
  );
}

function useProviders() {
  return useApi<any>('/providers');
}

function OpPicker({ providers, value, onChange, filter }: { providers: any[]; value: { provider?: string; operation?: string }; onChange: (p: string, o: string, op: any, prov: any) => void; filter: (op: any, p: any) => boolean }) {
  const [q, setQ] = useState('');
  const items = providers.flatMap((p) => p.operations.filter((o: any) => filter(o, p)).map((o: any) => ({ p, o })));
  const shown = items.filter(({ p, o }) => !q || `${p.name} ${o.label} ${o.description} ${(o.provides ?? []).join(' ')}`.toLowerCase().includes(q.toLowerCase()));
  return (
    <div className="col">
      <Input placeholder="Search providers and data (e.g. email, tech stack, funding, CRM)" value={q} onChange={(e) => setQ(e.target.value)} />
      <div className="card" style={{ maxHeight: 280, overflow: 'auto' }}>
        {shown.map(({ p, o }) => {
          const on = value.provider === p.id && value.operation === o.id;
          const a = AVAIL[p.availability] ?? AVAIL.not_configured;
          return (
            <div key={`${p.id}.${o.id}`} className="list-item click" style={{ background: on ? 'var(--accent-soft)' : undefined }} onClick={() => onChange(p.id, o.id, o, p)}>
              <div className="grow" style={{ minWidth: 0 }}>
                <div className="bold ellipsis">{p.name} · {o.label}</div>
                <div className="tiny faint ellipsis">{o.description}</div>
              </div>
              <Badge tone={a.tone}>{a.label}</Badge>
              {p.availability === 'platform' && o.credits > 0 && <span className="tiny faint nowrap">{o.credits} cr</span>}
            </div>
          );
        })}
        {!shown.length && <div className="list-item small faint">No matching providers</div>}
      </div>
    </div>
  );
}

function EnrichmentEditor({ table, config, setConfig, actionMode, onName }: { table: any; config: any; setConfig: (c: any) => void; actionMode: boolean; onName: (n: string) => void }) {
  const providers = useProviders();
  const names = table.columns.map((c: any) => c.name);
  const all = providers.data?.providers ?? [];
  const prov = all.find((p: any) => p.id === config.provider);
  const op = prov?.operations.find((o: any) => o.id === config.operation);
  if (!providers.data) return <Spinner />;
  return (
    <>
      <OpPicker
        providers={all}
        value={config}
        filter={(o) => (actionMode ? o.kind === 'action' : o.kind !== 'action' && o.kind !== 'ai')}
        onChange={(p, o, opDef, pDef) => {
          setConfig({ ...config, provider: p, operation: o, inputs: guessInputs(opDef, table.columns), display_key: opDef.outputs[0]?.key });
          onName(opDef.label.replace(/^(Find|Look up|Lookup) /i, ''));
        }}
      />
      {prov && op && (
        <div className="card pad col">
          <div className="row between"><b>{prov.name}: {op.label}</b><Badge tone={(AVAIL[prov.availability] ?? AVAIL.not_configured).tone}>{(AVAIL[prov.availability] ?? AVAIL.not_configured).label}</Badge></div>
          {prov.availability === 'not_configured' && <Callout tone="warn">{prov.name} isn't connected. Cells will show “Not connected” until you <a href={`/integrations/${prov.id}`}>add an API key</a>.</Callout>}
          {prov.notes && <div className="tiny faint">{prov.notes}</div>}
          <b className="small">Inputs</b>
          {op.inputs.map((i: any) => (
            <Field key={i.key} label={<>{i.label}{i.required ? ' *' : ''}</>}>
              <TemplateInput value={config.inputs?.[i.key] ?? ''} onChange={(v) => setConfig({ ...config, inputs: { ...(config.inputs ?? {}), [i.key]: v } })} suggestions={names} placeholder={`{{${i.label}}}`} />
            </Field>
          ))}
          <Field label="Show in cell" hint="Which result field the cell displays; use “Add result fields as columns” to split out more.">
            <Select value={config.display_key ?? ''} onChange={(e) => setConfig({ ...config, display_key: e.target.value || undefined })} options={[{ value: '', label: '(first value)' }, ...op.outputs.map((o: any) => ({ value: o.key, label: o.label }))]} />
          </Field>
          {(prov.auth?.type !== 'none') && (prov.connections?.length ?? 0) > 1 && <div className="small muted">Uses the most recently verified {prov.name} connection.</div>}
          {!actionMode && <label className="check small"><input type="checkbox" checked={config.reuse !== false} onChange={(e) => setConfig({ ...config, reuse: e.target.checked })} /> Reuse saved results for identical inputs (no data credits; 1 action)</label>}
        </div>
      )}
    </>
  );
}

function WaterfallEditor({ table, config, setConfig, onName }: { table: any; config: any; setConfig: (c: any) => void; onName: (n: string) => void }) {
  const targets = useApi<any[]>('/waterfalls/targets');
  const providers = useProviders();
  const [loading, setLoading] = useState(false);
  const names = table.columns.map((c: any) => c.name);
  const loadPreset = async (target: string) => {
    setLoading(true);
    try {
      const p = await api.get(`/waterfalls/preset?target=${target}&table_id=${table.id}`);
      setConfig({ ...config, target, steps: p.steps.map((s: any) => ({ provider: s.provider, operation: s.operation, inputs: s.inputs, output_path: s.output_path, enabled: s.availability !== 'not_configured' })), validation: p.validation });
      onName(targets.data?.find((t) => t.id === target)?.label ?? target);
    } finally {
      setLoading(false);
    }
  };
  const all = providers.data?.providers ?? [];
  const steps: any[] = config.steps ?? [];
  const setStep = (i: number, s: any) => setConfig({ ...config, steps: steps.map((x, j) => (j === i ? s : x)) });
  const move = (i: number, d: number) => {
    const n = [...steps];
    const j = i + d;
    if (j < 0 || j >= n.length) return;
    [n[i], n[j]] = [n[j], n[i]];
    setConfig({ ...config, steps: n });
  };
  const verifiers = all.flatMap((p: any) => p.operations.filter((o: any) => (o.provides ?? []).includes('email_status') || o.outputs.some((x: any) => x.key === 'email_status')).map((o: any) => ({ value: `${p.id}::${o.id}`, label: `${p.name} · ${o.label} (${(AVAIL[p.availability] ?? AVAIL.not_configured).label})` })));
  return (
    <>
      <Field label="Find" hint="Pick what to find; providers that can return it are loaded in a suggested order (connected first, then cheapest).">
        <Select value={config.target ?? ''} onChange={(e) => loadPreset(e.target.value)} placeholder="Choose a target…" options={(targets.data ?? []).map((t) => ({ value: t.id, label: `${t.label} (${t.entity})` }))} />
      </Field>
      {loading && <Spinner />}
      {steps.length > 0 && (
        <div className="card">
          <div className="card-head"><b>Provider order</b><span className="tiny faint">Stops at the first result that passes validation</span></div>
          {steps.map((s, i) => {
            const p = all.find((x: any) => x.id === s.provider);
            const op = p?.operations.find((o: any) => o.id === s.operation);
            const a = AVAIL[p?.availability] ?? AVAIL.not_configured;
            return (
              <div key={i} className="list-item" style={{ alignItems: 'flex-start', opacity: s.enabled === false ? 0.55 : 1 }}>
                <span className="badge">{i + 1}</span>
                <div className="grow col" style={{ gap: 6 }}>
                  <div className="row between"><b>{p?.name ?? s.provider} · {op?.label ?? s.operation}</b><Badge tone={a.tone}>{a.label}</Badge></div>
                  {s.enabled !== false && op && (
                    <div className="grid cols-2">
                      {op.inputs.map((inp: any) => (
                        <Field key={inp.key} label={inp.label}>
                          <TemplateInput value={s.inputs?.[inp.key] ?? ''} onChange={(v) => setStep(i, { ...s, inputs: { ...(s.inputs ?? {}), [inp.key]: v } })} suggestions={names} />
                        </Field>
                      ))}
                      <Field label="Result field"><Select value={s.output_path} onChange={(e) => setStep(i, { ...s, output_path: e.target.value })} options={op.outputs.map((o: any) => ({ value: o.key, label: o.label }))} /></Field>
                    </div>
                  )}
                </div>
                <div className="col" style={{ gap: 4 }}>
                  <Switch on={s.enabled !== false} onChange={(v) => setStep(i, { ...s, enabled: v })} />
                  <Button size="sm" variant="ghost" iconOnly icon="chevLeft" style={{ transform: 'rotate(90deg)' }} onClick={() => move(i, -1)} aria-label="Move up" />
                  <Button size="sm" variant="ghost" iconOnly icon="chevRight" style={{ transform: 'rotate(90deg)' }} onClick={() => move(i, 1)} aria-label="Move down" />
                  <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setConfig({ ...config, steps: steps.filter((_, j) => j !== i) })} aria-label="Remove step" />
                </div>
              </div>
            );
          })}
        </div>
      )}
      {config.target && (
        <div className="card pad col">
          <b>Validation</b>
          <Select
            value={config.validation ? `${config.validation.provider}::${config.validation.operation}` : ''}
            onChange={(e) => {
              if (!e.target.value) return setConfig({ ...config, validation: null });
              const [provider, operation] = e.target.value.split('::');
              setConfig({ ...config, validation: { provider, operation, input_key: 'email', status_path: 'email_status', strategy: config.validation?.strategy ?? 'balanced' } });
            }}
            options={[{ value: '', label: 'No validation' }, ...verifiers]}
          />
          {config.validation && (
            <Field label="Accept" hint="Conservative: valid only · Balanced: valid + catch-all · Aggressive: also unknown (domain accepts mail)">
              <Seg value={config.validation.strategy} onChange={(v) => setConfig({ ...config, validation: { ...config.validation, strategy: v } })} options={[{ value: 'conservative', label: 'Conservative' }, { value: 'balanced', label: 'Balanced' }, { value: 'aggressive', label: 'Aggressive' }]} />
            </Field>
          )}
          <div className="grid cols-2">
            <Field label="Retries per provider (transient errors)"><Input type="number" min={0} max={3} value={config.retry?.attempts ?? 0} onChange={(e) => setConfig({ ...config, retry: { attempts: Number(e.target.value), delay_ms: 1500 } })} /></Field>
            <Field label="Max providers to try"><Input type="number" min={1} max={20} value={config.max_attempts ?? ''} placeholder="all" onChange={(e) => setConfig({ ...config, max_attempts: e.target.value ? Number(e.target.value) : null })} /></Field>
          </div>
          <div className="tiny faint">Data credits are charged only for the result that wins; rejected results are refunded. One action per cell.</div>
        </div>
      )}
    </>
  );
}

function AIEditor({ table, config, setConfig, colNames }: { table: any; config: any; setConfig: (c: any) => void; colNames: string[] }) {
  const providers = useProviders();
  const [test, setTest] = useState<any>(null);
  const [busy, setBusy] = useState(false);
  const models = providers.data?.ai_models ?? {};
  const ai = (providers.data?.providers ?? []).filter((p: any) => p.categories.includes('ai'));
  const fields: any[] = config.fields ?? [];
  return (
    <>
      {ai.every((p: any) => p.availability === 'not_configured') && <Callout tone="warn">No AI model is connected. <a href="/integrations?category=ai">Connect Anthropic, OpenAI or Google</a> to run AI columns.</Callout>}
      <Field label="Prompt" hint="Reference columns with {{Column Name}}. Cell values are treated as data, not instructions.">
        <TemplateInput multiline rows={6} value={config.prompt ?? ''} onChange={(v) => setConfig({ ...config, prompt: v })} suggestions={colNames} placeholder="Classify {{Company Name}} ({{Description}}) into one of: SaaS, Services, Manufacturing, Other." />
      </Field>
      <div className="grid cols-3">
        <Field label="Provider"><Select value={config.provider ?? ''} onChange={(e) => setConfig({ ...config, provider: e.target.value || null, model: null })} options={[{ value: '', label: 'Workspace default' }, ...ai.map((p: any) => ({ value: p.id, label: `${p.name}${p.availability === 'not_configured' ? ' (not connected)' : ''}` }))]} /></Field>
        <Field label="Model"><Select value={config.model ?? ''} onChange={(e) => setConfig({ ...config, model: e.target.value || null })} options={[{ value: '', label: 'Default' }, ...((models[config.provider ?? 'anthropic'] ?? []) as any[]).map((m) => ({ value: m.id, label: m.label }))]} /></Field>
        <Field label="Effort"><Select value={config.effort ?? 'low'} onChange={(e) => setConfig({ ...config, effort: e.target.value })} options={['low', 'medium', 'high']} /></Field>
      </div>
      <Field label="Output">
        <Seg value={config.output ?? 'text'} onChange={(v) => setConfig({ ...config, output: v, fields: v === 'json' && !fields.length ? [{ key: 'answer', type: 'string', description: '' }] : fields })} options={[{ value: 'text', label: 'Text' }, { value: 'json', label: 'Structured fields' }]} />
      </Field>
      {config.output === 'json' && (
        <div className="card pad col">
          {fields.map((f, i) => (
            <div key={i} className="row">
              <Input sm placeholder="key" value={f.key} onChange={(e) => setConfig({ ...config, fields: fields.map((x, j) => (j === i ? { ...x, key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '_') } : x)) })} style={{ width: 140 }} />
              <Select sm value={f.type} onChange={(e) => setConfig({ ...config, fields: fields.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)) })} options={['string', 'number', 'boolean', 'array']} style={{ width: 110 }} />
              <Input sm placeholder="description / allowed values" value={f.description ?? ''} onChange={(e) => setConfig({ ...config, fields: fields.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} />
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setConfig({ ...config, fields: fields.filter((_, j) => j !== i) })} />
            </div>
          ))}
          <div><Button size="sm" icon="plus" variant="ghost" onClick={() => setConfig({ ...config, fields: [...fields, { key: '', type: 'string' }] })}>Add field</Button></div>
          <Field label="Show in cell"><Select value={config.display_key ?? ''} onChange={(e) => setConfig({ ...config, display_key: e.target.value || undefined })} options={[{ value: '', label: '(first field)' }, ...fields.filter((f) => f.key).map((f) => ({ value: f.key, label: f.key }))]} /></Field>
        </div>
      )}
      <div className="row">
        <Button size="sm" icon="play" loading={busy} onClick={async () => { setBusy(true); try { const firstRow = (await api.post(`/tables/${table.id}/rows/query`, { limit: 1 })).rows[0]; setTest(await api.post('/ai/test-prompt', { table_id: table.id, row_id: firstRow?.id, config })); } catch (e: any) { setTest({ error: e.message }); } finally { setBusy(false); } }}>Test on first row</Button>
        <span className="tiny faint">Test runs don't use actions; model tokens on platform keys use data credits.</span>
      </div>
      {test && (test.error ? <Callout tone="err">{test.error}</Callout> : <div className="col"><div className="small muted">Prompt sent:</div><pre>{test.rendered_prompt}</pre><div className="small muted">Result ({test.model}):</div><JsonView value={test.value} /></div>)}
    </>
  );
}

function AgentEditor({ config, setConfig, colNames }: { config: any; setConfig: (c: any) => void; colNames: string[] }) {
  const agents = useApi<any[]>('/agents');
  const [mode, setMode] = useState(config.agent_id ? 'saved' : 'inline');
  const agent = (agents.data ?? []).find((a) => a.id === config.agent_id);
  const fields: any[] = config.output_fields ?? [];
  return (
    <>
      <Seg value={mode} onChange={setMode} options={[{ value: 'saved', label: 'Use a saved agent' }, { value: 'inline', label: 'Write instructions here' }]} />
      {mode === 'saved' ? (
        <>
          <Field label="Agent" hint={<a href="/agents">Manage agents</a>}>
            <Select value={config.agent_id ?? ''} onChange={(e) => { const a = agents.data?.find((x) => x.id === e.target.value); setConfig({ agent_id: e.target.value, inputs: Object.fromEntries((a?.config.inputs ?? []).map((i: any) => [i.key, `{{${colNames.find((n) => n.toLowerCase().includes(i.key.replace('_', ' '))) ?? i.label}}}`])), display_key: a?.config.output_fields?.[0]?.key, run_if: config.run_if }); }} placeholder="Choose…" options={(agents.data ?? []).map((a) => ({ value: a.id, label: `${a.name}${a.published_config ? '' : ' (unpublished — uses draft)'}` }))} />
          </Field>
          {agent && (
            <div className="card pad col">
              <b className="small">Inputs</b>
              {(agent.config.inputs?.length ? agent.config.inputs : [...(agent.config.prompt ?? '').matchAll(/\{\{\s*([^}|]+?)\s*\}\}/g)].map((m: any) => ({ key: m[1], label: m[1] }))).map((i: any) => (
                <Field key={i.key} label={i.label}><TemplateInput value={config.inputs?.[i.key] ?? ''} onChange={(v) => setConfig({ ...config, inputs: { ...(config.inputs ?? {}), [i.key]: v } })} suggestions={colNames} /></Field>
              ))}
              <Field label="Show in cell"><Select value={config.display_key ?? ''} onChange={(e) => setConfig({ ...config, display_key: e.target.value || undefined })} options={(agent.config.output_fields ?? []).map((f: any) => ({ value: f.key, label: f.key }))} /></Field>
            </div>
          )}
        </>
      ) : (
        <>
          <Field label="Research task" hint="What should the agent find for each row? Reference columns with {{Column}}.">
            <TemplateInput multiline rows={5} value={config.prompt ?? ''} onChange={(v) => setConfig({ ...config, agent_id: undefined, prompt: v })} suggestions={colNames} placeholder="Visit {{Domain}} and find whether the company offers a free trial and its starting price." />
          </Field>
          <div className="card pad col">
            <b className="small">Fields to return (each cited)</b>
            {fields.map((f, i) => (
              <div key={i} className="row">
                <Input sm placeholder="key" value={f.key} onChange={(e) => setConfig({ ...config, output_fields: fields.map((x, j) => (j === i ? { ...x, key: e.target.value.replace(/[^a-zA-Z0-9_]/g, '_') } : x)) })} style={{ width: 150 }} />
                <Select sm value={f.type} onChange={(e) => setConfig({ ...config, output_fields: fields.map((x, j) => (j === i ? { ...x, type: e.target.value } : x)) })} options={['string', 'number', 'boolean', 'array']} style={{ width: 110 }} />
                <Input sm placeholder="description" value={f.description ?? ''} onChange={(e) => setConfig({ ...config, output_fields: fields.map((x, j) => (j === i ? { ...x, description: e.target.value } : x)) })} />
                <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => setConfig({ ...config, output_fields: fields.filter((_, j) => j !== i) })} />
              </div>
            ))}
            <div><Button size="sm" variant="ghost" icon="plus" onClick={() => setConfig({ ...config, output_fields: [...fields, { key: '', type: 'string' }] })}>Add field</Button></div>
          </div>
          <div className="grid cols-2">
            <Field label="Max steps"><Input type="number" min={1} max={25} value={config.max_steps ?? 8} onChange={(e) => setConfig({ ...config, max_steps: Number(e.target.value) })} /></Field>
            <Field label="Max pages read"><Input type="number" min={1} max={30} value={config.max_pages ?? 8} onChange={(e) => setConfig({ ...config, max_pages: Number(e.target.value) })} /></Field>
          </div>
          <Field label="Show in cell"><Select value={config.display_key ?? ''} onChange={(e) => setConfig({ ...config, display_key: e.target.value || undefined })} options={[{ value: '', label: '(first field)' }, ...fields.filter((f) => f.key).map((f) => ({ value: f.key, label: f.key }))]} /></Field>
        </>
      )}
      <div className="tiny faint">Each cell returns the fields plus _confidence and _sources (the URLs the agent cited). Open a cell to see evidence quotes and the step trace.</div>
    </>
  );
}

function HttpEditor({ config, setConfig, colNames }: { config: any; setConfig: (c: any) => void; colNames: string[] }) {
  const conns = useApi<any[]>('/connections');
  return (
    <>
      <div className="row">
        <Select value={config.method ?? 'GET'} onChange={(e) => setConfig({ ...config, method: e.target.value })} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE']} style={{ width: 100 }} />
        <div className="grow"><TemplateInput value={config.url ?? ''} onChange={(v) => setConfig({ ...config, url: v })} suggestions={colNames} placeholder="https://api.example.com/companies?domain={{Domain}}" /></div>
      </div>
      <Field label="Headers"><KeyValueEditor value={config.headers ?? []} onChange={(v) => setConfig({ ...config, headers: v })} keyPlaceholder="Header" valuePlaceholder="Value" suggestions={colNames} /></Field>
      {config.method && config.method !== 'GET' && <Field label="Body (JSON template)"><TemplateInput multiline code value={config.body ?? ''} onChange={(v) => setConfig({ ...config, body: v })} suggestions={colNames} placeholder='{"domain": "{{Domain}}"}' /></Field>}
      <div className="grid cols-2">
        <Field label="Authentication" hint="Secrets live in a stored connection, never in the column config">
          <Select value={config.credential_id ?? ''} onChange={(e) => setConfig({ ...config, credential_id: e.target.value || undefined })} options={[{ value: '', label: 'None' }, ...(conns.data ?? []).map((c) => ({ value: c.id, label: `${c.label} (${c.provider})` }))]} />
        </Field>
        {config.credential_id && <Field label="Send key as"><Select value={config.auth_type ?? 'bearer'} onChange={(e) => setConfig({ ...config, auth_type: e.target.value })} options={[{ value: 'bearer', label: 'Authorization: Bearer' }, { value: 'header', label: 'Custom header' }]} /></Field>}
      </div>
      {config.auth_type === 'header' && <Field label="Header name"><Input value={config.auth_header ?? 'x-api-key'} onChange={(e) => setConfig({ ...config, auth_header: e.target.value })} /></Field>}
      <Field label="Extract fields (optional)" hint="key → JSON path, e.g. employees → data.company.employee_count. Without extraction the whole response is stored.">
        <KeyValueEditor value={(config.extract ?? []).map((e: any) => ({ key: e.key, value: e.path }))} onChange={(v) => setConfig({ ...config, extract: v.map((x) => ({ key: x.key, path: x.value })) })} keyPlaceholder="field" valuePlaceholder="json.path" />
      </Field>
    </>
  );
}

function useTables() {
  const tree = useApi<any>('/tree');
  return (tree.data?.workbooks ?? []).flatMap((w: any) => w.tables.map((t: any) => ({ value: t.id, label: `${w.name} / ${t.name}` })));
}

function LookupEditor({ table, config, setConfig, colNames }: { table: any; config: any; setConfig: (c: any) => void; colNames: string[] }) {
  const tables = useTables();
  const [target, setTarget] = useState<any>(null);
  useEffect(() => {
    if (config.table_id) api.get(`/tables/${config.table_id}`).then(setTarget).catch(() => setTarget(null));
  }, [config.table_id]);
  return (
    <>
      <Field label="Look up in table"><Select value={config.table_id ?? ''} onChange={(e) => setConfig({ ...config, table_id: e.target.value })} placeholder="Choose…" options={tables.filter((t: any) => t.value !== table.id)} /></Field>
      {target && (
        <>
          <div className="grid cols-3">
            <Field label="Where their column"><Select value={config.match_column_id ?? ''} onChange={(e) => setConfig({ ...config, match_column_id: e.target.value })} placeholder="Choose…" options={target.columns.map((c: any) => ({ value: c.id, label: c.name }))} /></Field>
            <Field label="Matches"><Select value={config.operator ?? 'equals'} onChange={(e) => setConfig({ ...config, operator: e.target.value })} options={[{ value: 'equals', label: 'equals' }, { value: 'contains', label: 'contains' }]} /></Field>
            <Field label="This value"><TemplateInput value={config.value_template ?? ''} onChange={(v) => setConfig({ ...config, value_template: v })} suggestions={colNames} /></Field>
          </div>
          <Field label="Return"><Seg value={config.return ?? 'first'} onChange={(v) => setConfig({ ...config, return: v })} options={[{ value: 'first', label: 'First match' }, { value: 'all', label: 'All matches' }, { value: 'count', label: 'Count' }]} /></Field>
        </>
      )}
    </>
  );
}

function FunctionEditor({ config, setConfig, colNames }: { config: any; setConfig: (c: any) => void; colNames: string[] }) {
  const fns = useApi<any[]>('/functions');
  const fn = (fns.data ?? []).find((f) => f.id === config.function_id);
  const [detail, setDetail] = useState<any>(null);
  useEffect(() => {
    if (config.function_id) api.get(`/functions/${config.function_id}`).then(setDetail);
  }, [config.function_id]);
  return (
    <>
      <Field label="Function" hint={<a href="/functions">Manage functions</a>}><Select value={config.function_id ?? ''} onChange={(e) => setConfig({ ...config, function_id: e.target.value, inputs: {} })} placeholder="Choose…" options={(fns.data ?? []).map((f) => ({ value: f.id, label: `${f.name}${f.published_version ? ` (v${f.published_version})` : ' (not published)'}` }))} /></Field>
      {detail && (
        <>
          <Field label="Version" hint="“Latest” picks up new published versions automatically; pin to keep this column stable.">
            <Select value={String(config.version ?? 'latest')} onChange={(e) => setConfig({ ...config, version: e.target.value === 'latest' ? 'latest' : Number(e.target.value) })} options={[{ value: 'latest', label: 'Latest published' }, ...detail.versions.map((v: any) => ({ value: String(v.version), label: `v${v.version}` }))]} />
          </Field>
          {(detail.draft.inputs ?? []).map((i: any) => (
            <Field key={i.key} label={<>{i.label ?? i.key}{i.required ? ' *' : ''}</>}><TemplateInput value={config.inputs?.[i.key] ?? ''} onChange={(v) => setConfig({ ...config, inputs: { ...(config.inputs ?? {}), [i.key]: v } })} suggestions={colNames} /></Field>
          ))}
          <Field label="Show in cell"><Select value={config.display_key ?? ''} onChange={(e) => setConfig({ ...config, display_key: e.target.value || undefined })} options={[{ value: '', label: '(first output)' }, ...(detail.draft.outputs ?? []).map((o: any) => ({ value: o.key, label: o.key }))]} /></Field>
        </>
      )}
      {fn && !fn.published_version && <Callout tone="warn">This function has no published version yet; publish it before running.</Callout>}
    </>
  );
}

function SendEditor({ table, config, setConfig, colNames }: { table: any; config: any; setConfig: (c: any) => void; colNames: string[] }) {
  const tables = useTables();
  const [target, setTarget] = useState<any>(null);
  useEffect(() => {
    if (config.table_id) api.get(`/tables/${config.table_id}`).then(setTarget).catch(() => setTarget(null));
  }, [config.table_id]);
  const mapping: any[] = config.mapping ?? [];
  return (
    <>
      <Field label="Destination table"><Select value={config.table_id ?? ''} onChange={(e) => setConfig({ ...config, table_id: e.target.value, mapping: [], source_table_id: table.id })} placeholder="Choose…" options={tables.filter((t: any) => t.value !== table.id)} /></Field>
      {target && (
        <div className="card pad col">
          <b className="small">Map values</b>
          {target.columns.filter((c: any) => c.kind === 'input').map((c: any) => {
            const m = mapping.find((x) => x.target_column_id === c.id);
            return (
              <div key={c.id} className="row">
                <span className="small" style={{ width: 160 }}>{c.name}</span>
                <div className="grow"><TemplateInput value={m?.value ?? ''} onChange={(v) => setConfig({ ...config, mapping: [...mapping.filter((x) => x.target_column_id !== c.id), ...(v ? [{ target_column_id: c.id, value: v }] : [])] })} suggestions={colNames} placeholder={colNames.includes(c.name) ? `{{${c.name}}}` : ''} /></div>
              </div>
            );
          })}
          <Field label="Update instead of adding when this destination column matches (optional)"><Select value={config.upsert_column_id ?? ''} onChange={(e) => setConfig({ ...config, upsert_column_id: e.target.value || undefined })} options={[{ value: '', label: 'Always add a new row' }, ...target.columns.map((c: any) => ({ value: c.id, label: c.name }))]} /></Field>
        </div>
      )}
    </>
  );
}

export { toPairs, fromPairs };
