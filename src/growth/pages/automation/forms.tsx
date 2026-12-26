// Step configuration forms shared by workflow nodes and function steps: enrichment, waterfall, AI prompt,
// research agent, HTTP request and nested function calls.
import React, { useState } from 'react';
import { Link } from 'react-router-dom';
import { api } from '../../api.ts';
import { Button, Input, Select, Field, Seg, Switch, TemplateInput, Textarea, Callout, useToast } from '../../ui.tsx';
import { ProviderOperation, useShared, useProviders, outputsOf, MapEditor, OutputFieldsEditor, ModelPicker, ToolsChecklist, ConnectionSelect, EntitySelect, NumberInput } from './common.tsx';

export interface FormProps {
  config: any;
  onChange: (patch: any) => void; // shallow merge into config
  suggestions: string[];
}

// ------------------------------------------------------------------------------------------------ enrichment

export function EnrichForm({ config, onChange, suggestions }: FormProps) {
  return (
    <div className="col" style={{ gap: 10 }}>
      <ProviderOperation config={config} onChange={onChange} suggestions={suggestions} />
      <Switch on={config.reuse !== false} onChange={(v) => onChange({ reuse: v ? undefined : false })} label={<span className="small">Reuse saved results for identical inputs (no data credits)</span>} />
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ waterfall

const STRATEGIES = [
  { value: 'conservative', label: 'Conservative — valid only' },
  { value: 'balanced', label: 'Balanced — valid or catch-all' },
  { value: 'aggressive', label: 'Aggressive — valid, catch-all or unknown' },
  { value: 'custom', label: 'Custom statuses' },
];

export function WaterfallForm({ config, onChange, suggestions }: FormProps) {
  const targets = useShared<any[]>('/waterfalls/targets');
  const { providers } = useProviders();
  const toast = useToast();
  const [loading, setLoading] = useState(false);
  const [uid] = useState(() => Math.random().toString(36).slice(2, 8));
  const steps: any[] = config.steps ?? [];
  const setStep = (i: number, patch: any) => onChange({ steps: steps.map((s, j) => (j === i ? { ...s, ...patch } : s)) });
  const move = (i: number, d: number) => {
    const next = [...steps];
    const [s] = next.splice(i, 1);
    next.splice(i + d, 0, s);
    onChange({ steps: next });
  };
  const preset = async (target: string) => {
    setLoading(true);
    try {
      const r = await api.get(`/waterfalls/preset?target=${encodeURIComponent(target)}`);
      onChange({ target, steps: r.steps.map((s: any) => ({ provider: s.provider, operation: s.operation, inputs: s.inputs ?? {}, output_path: s.output_path, enabled: s.availability !== 'not_configured' })), validation: r.validation ?? null });
      toast(`Loaded ${r.steps.length} provider${r.steps.length === 1 ? '' : 's'} for ${target}`);
    } catch (e: any) {
      toast(e.message, 'err');
    } finally {
      setLoading(false);
    }
  };
  const v = config.validation;
  return (
    <div className="col" style={{ gap: 12 }}>
      <div className="row wrap" style={{ alignItems: 'flex-end' }}>
        <div className="grow">
          <Field label="Find">
            <Select value={config.target ?? ''} placeholder="Choose a target…" options={(targets.data ?? []).map((t) => ({ value: t.id, label: `${t.label} (${t.entity})` }))} onChange={(e) => onChange({ target: e.target.value })} />
          </Field>
        </div>
        <Button size="sm" icon="waterfall" loading={loading} disabled={!config.target} onClick={() => preset(config.target)}>Suggest providers</Button>
      </div>
      <div className="col" style={{ gap: 8 }}>
        <div className="label">Providers, tried in order</div>
        {!steps.length && <div className="small faint">No providers yet. Pick a target and use “Suggest providers”, or add one.</div>}
        {steps.map((s, i) => {
          const outs = outputsOf(providers, s.provider, s.operation);
          return (
            <div key={i} className="auto-step">
              <div className="sh">
                <span className="badge">{i + 1}</span>
                <span className="bold grow ellipsis">{providers.find((p) => p.id === s.provider)?.name ?? (s.provider || 'New provider')}</span>
                <Switch on={s.enabled !== false} onChange={(on) => setStep(i, { enabled: on })} label={<span className="tiny">On</span>} />
                <Button size="sm" variant="ghost" iconOnly icon="chevDown" style={{ transform: 'rotate(180deg)' }} disabled={i === 0} onClick={() => move(i, -1)} aria-label="Move up" />
                <Button size="sm" variant="ghost" iconOnly icon="chevDown" disabled={i === steps.length - 1} onClick={() => move(i, 1)} aria-label="Move down" />
                <Button size="sm" variant="ghost" iconOnly icon="trash" onClick={() => onChange({ steps: steps.filter((_, j) => j !== i) })} aria-label="Remove provider" />
              </div>
              <div className="sb">
                <ProviderOperation config={s} onChange={(p) => setStep(i, p)} suggestions={suggestions} kinds={['enrich', 'search']} />
                <div className="grid cols-2">
                  <Field label="Value path in result" hint={outs.length ? `e.g. ${outs.slice(0, 4).join(', ')}` : undefined}>
                    <Input value={s.output_path ?? ''} list={`wf-out-${uid}-${i}`} onChange={(e) => setStep(i, { output_path: e.target.value })} placeholder="email" />
                    <datalist id={`wf-out-${uid}-${i}`}>{outs.map((o) => <option key={o} value={o} />)}</datalist>
                  </Field>
                  <Field label="Only run when (formula)" hint="Optional. Leave blank to always try.">
                    <Input className="code" value={s.condition ?? ''} onChange={(e) => setStep(i, { condition: e.target.value || null })} placeholder="!!{{trigger.domain}}" />
                  </Field>
                </div>
              </div>
            </div>
          );
        })}
        <div>
          <Button size="sm" variant="ghost" icon="plus" onClick={() => onChange({ steps: [...steps, { provider: '', operation: '', inputs: {}, output_path: '', enabled: true }] })}>Add provider</Button>
        </div>
      </div>
      <Field label="Validation">
        <Seg value={v ? 'on' : 'off'} options={[{ value: 'off', label: 'None' }, { value: 'on', label: 'Validate each candidate' }]} onChange={(x) => onChange({ validation: x === 'on' ? { provider: 'dns', operation: 'email_check', input_key: 'email', status_path: 'email_status', strategy: 'aggressive' } : null })} />
      </Field>
      {v && (
        <div className="auto-step">
          <div className="sb">
            <ProviderOperation config={v} onChange={(p) => onChange({ validation: { ...v, ...p } })} suggestions={suggestions} kinds={['verify']} showInputs={false} showConnection={false} />
            <div className="grid cols-2">
              <Field label="Candidate goes into input">
                <Input value={v.input_key ?? ''} onChange={(e) => onChange({ validation: { ...v, input_key: e.target.value } })} placeholder="email" />
              </Field>
              <Field label="Status path">
                <Input value={v.status_path ?? ''} onChange={(e) => onChange({ validation: { ...v, status_path: e.target.value } })} placeholder="email_status" />
              </Field>
            </div>
            <Field label="Accept">
              <Select value={v.strategy ?? 'balanced'} options={STRATEGIES} onChange={(e) => onChange({ validation: { ...v, strategy: e.target.value } })} />
            </Field>
            {v.strategy === 'custom' && (
              <Field label="Accepted statuses" hint="Comma-separated, e.g. valid, catch_all">
                <Input value={(v.accept ?? []).join(', ')} onChange={(e) => onChange({ validation: { ...v, accept: e.target.value.split(',').map((x) => x.trim()).filter(Boolean) } })} />
              </Field>
            )}
          </div>
        </div>
      )}
      <div className="grid cols-3">
        <Field label="Min confidence">
          <NumberInput value={config.min_confidence} onChange={(n) => onChange({ min_confidence: n ?? null })} placeholder="e.g. 80" />
        </Field>
        <Field label="Confidence path">
          <Input value={config.confidence_path ?? ''} onChange={(e) => onChange({ confidence_path: e.target.value || null })} placeholder="score" />
        </Field>
        <Field label="Max providers tried">
          <NumberInput value={config.max_attempts} min={1} max={20} onChange={(n) => onChange({ max_attempts: n ?? null })} placeholder="all" />
        </Field>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ AI prompt

export function AiForm({ config, onChange, suggestions }: FormProps) {
  const json = config.output === 'json';
  return (
    <div className="col" style={{ gap: 10 }}>
      <Field label="Prompt">
        <TemplateInput multiline rows={6} value={config.prompt ?? ''} onChange={(v) => onChange({ prompt: v })} suggestions={suggestions} placeholder="Summarize {{trigger.company}} in one sentence." />
      </Field>
      <Field label="System instructions" hint="Optional. Defaults to a precise data-assistant instruction.">
        <Textarea rows={2} value={config.system ?? ''} onChange={(e) => onChange({ system: e.target.value || undefined })} />
      </Field>
      <ModelPicker provider={config.provider} model={config.model} onChange={(m) => onChange(m)} />
      <Field label="Output">
        <Seg value={json ? 'json' : 'text'} options={[{ value: 'text', label: 'Text' }, { value: 'json', label: 'Structured fields' }]} onChange={(x) => onChange({ output: x, fields: x === 'json' ? config.fields?.length ? config.fields : [{ key: 'answer', type: 'string' }] : config.fields })} />
      </Field>
      {json && <OutputFieldsEditor value={config.fields} onChange={(f) => onChange({ fields: f })} types={['string', 'number', 'integer', 'boolean', 'array']} />}
      <div className="grid cols-2">
        <Field label="Effort">
          <Select value={config.effort ?? 'low'} options={['low', 'medium', 'high']} onChange={(e) => onChange({ effort: e.target.value })} />
        </Field>
        <Field label="Max tokens">
          <NumberInput value={config.max_tokens} min={64} max={32000} onChange={(n) => onChange({ max_tokens: n })} placeholder="4000" />
        </Field>
      </div>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ research agent

export function AgentForm({ config, onChange, suggestions }: FormProps) {
  const saved = config.agent_id !== undefined && config.agent_id !== null;
  const agents = useShared<any[]>('/agents');
  const agent = (agents.data ?? []).find((a) => a.id === config.agent_id);
  const agentInputs: string[] = (agent?.published_config ?? agent?.config)?.inputs?.map((i: any) => i.key) ?? [];
  return (
    <div className="col" style={{ gap: 10 }}>
      <Seg
        value={saved ? 'saved' : 'inline'}
        options={[{ value: 'saved', label: 'Saved agent' }, { value: 'inline', label: 'Inline prompt' }]}
        onChange={(x) => onChange(x === 'saved' ? { agent_id: '', inputs: {}, prompt: undefined, output_fields: undefined, instructions: undefined, tools: undefined } : { agent_id: undefined, inputs: undefined, prompt: config.prompt ?? '', output_fields: config.output_fields ?? [{ key: 'answer', type: 'string' }] })}
      />
      {saved ? (
        <>
          <Field label="Agent">
            <EntitySelect path="/agents" value={config.agent_id} onChange={(v) => onChange({ agent_id: v })} toOption={(a) => ({ value: a.id, label: `${a.name}${a.published_config ? ` · v${a.version}` : ' · draft'}` })} placeholder="Choose an agent…" empty={<Link to="/agents?new=1">Create a research agent</Link>} />
          </Field>
          {agent && !agent.published_config && <Callout tone="warn">This agent is not published; its draft configuration will be used. <Link to={`/agents/${agent.id}`}>Open agent</Link></Callout>}
          {agent && (
            <div className="small muted">
              Returns {((agent.published_config ?? agent.config)?.output_fields ?? []).map((f: any) => f.key).join(', ') || 'answer'} plus _confidence and _sources.
            </div>
          )}
          <Field label="Inputs" hint={agentInputs.length ? `This agent expects: ${agentInputs.join(', ')}` : 'Values passed to the agent prompt.'}>
            <MapEditor key={config.agent_id ?? 'none'} value={config.inputs} onChange={(v) => onChange({ inputs: v })} suggestions={suggestions} keyOptions={agentInputs} addLabel="Add input" />
          </Field>
        </>
      ) : (
        <>
          <Field label="Research task">
            <TemplateInput multiline rows={5} value={config.prompt ?? ''} onChange={(v) => onChange({ prompt: v })} suggestions={suggestions} placeholder="Find the pricing model of {{trigger.domain}}." />
          </Field>
          <Field label="Instructions" hint="Optional guidance on sources and standards.">
            <Textarea rows={2} value={config.instructions ?? ''} onChange={(e) => onChange({ instructions: e.target.value || undefined })} />
          </Field>
          <Field label="Output fields">
            <OutputFieldsEditor value={config.output_fields} onChange={(f) => onChange({ output_fields: f })} />
          </Field>
          <Field label="Tools">
            <ToolsChecklist value={config.tools} onChange={(t) => onChange({ tools: t })} />
          </Field>
          <ModelPicker provider={config.provider} model={config.model} onChange={(m) => onChange(m)} />
          <div className="grid cols-2">
            <Field label="Max steps">
              <NumberInput value={config.max_steps} min={1} max={25} onChange={(n) => onChange({ max_steps: n })} placeholder="8" />
            </Field>
            <Field label="Effort">
              <Select value={config.effort ?? 'medium'} options={['low', 'medium', 'high']} onChange={(e) => onChange({ effort: e.target.value })} />
            </Field>
          </div>
        </>
      )}
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ HTTP

export function HttpForm({ config, onChange, suggestions }: FormProps) {
  const method = config.method ?? 'GET';
  const headers: { key: string; value: string }[] = config.headers ?? [];
  const extract: { key: string; path: string }[] = config.extract ?? [];
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="row top wrap">
        <div style={{ width: 100 }}>
          <Field label="Method">
            <Select value={method} options={['GET', 'POST', 'PUT', 'PATCH', 'DELETE']} onChange={(e) => onChange({ method: e.target.value })} />
          </Field>
        </div>
        <div className="grow" style={{ minWidth: 200 }}>
          <Field label="URL" hint="References in the URL are URL-encoded.">
            <TemplateInput value={config.url ?? ''} onChange={(v) => onChange({ url: v })} suggestions={suggestions} placeholder="https://api.example.com/lookup?domain={{trigger.domain}}" />
          </Field>
        </div>
      </div>
      <Field label="Headers">
        <div className="auto-rows">
          {headers.map((h, i) => (
            <div key={i} className="auto-row">
              <div style={{ width: '34%', minWidth: 110 }}>
                <Input sm value={h.key} placeholder="header" onChange={(e) => onChange({ headers: headers.map((x, j) => (j === i ? { ...x, key: e.target.value } : x)) })} />
              </div>
              <div className="grow">
                <TemplateInput value={h.value ?? ''} onChange={(v) => onChange({ headers: headers.map((x, j) => (j === i ? { ...x, value: v } : x)) })} suggestions={suggestions} />
              </div>
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange({ headers: headers.filter((_, j) => j !== i) })} aria-label="Remove header" />
            </div>
          ))}
          <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange({ headers: [...headers, { key: '', value: '' }] })}>Add header</Button></div>
        </div>
      </Field>
      {!['GET', 'HEAD'].includes(method) && (
        <Field label="Body (JSON)">
          <TemplateInput multiline code rows={5} value={config.body ?? ''} onChange={(v) => onChange({ body: v })} suggestions={suggestions} placeholder={'{ "email": "{{trigger.email}}" }'} />
        </Field>
      )}
      <div className="grid cols-2">
        <Field label="Auth connection" hint="Optional stored API key.">
          <ConnectionSelect value={config.credential_id} onChange={(v) => onChange({ credential_id: v || undefined })} />
        </Field>
        {config.credential_id && (
          <Field label="Send key as">
            <Select value={config.auth_type ?? 'bearer'} options={[{ value: 'bearer', label: 'Bearer token' }, { value: 'header', label: 'Custom header' }]} onChange={(e) => onChange({ auth_type: e.target.value })} />
          </Field>
        )}
      </div>
      {config.credential_id && config.auth_type === 'header' && (
        <Field label="Header name">
          <Input value={config.auth_header ?? ''} onChange={(e) => onChange({ auth_header: e.target.value })} placeholder="x-api-key" />
        </Field>
      )}
      <Field label="Extract fields" hint="Optional. Pick values out of the JSON response by path (e.g. data.company.name).">
        <div className="auto-rows">
          {extract.map((x, i) => (
            <div key={i} className="auto-row">
              <div style={{ width: '34%', minWidth: 110 }}>
                <Input sm value={x.key} placeholder="key" onChange={(e) => onChange({ extract: extract.map((y, j) => (j === i ? { ...y, key: e.target.value } : y)) })} />
              </div>
              <div className="grow">
                <Input sm className="code" value={x.path} placeholder="path.in.response" onChange={(e) => onChange({ extract: extract.map((y, j) => (j === i ? { ...y, path: e.target.value } : y)) })} />
              </div>
              <Button size="sm" variant="ghost" iconOnly icon="x" onClick={() => onChange({ extract: extract.filter((_, j) => j !== i) })} aria-label="Remove field" />
            </div>
          ))}
          <div><Button size="sm" variant="ghost" icon="plus" onClick={() => onChange({ extract: [...extract, { key: '', path: '' }] })}>Add field</Button></div>
        </div>
      </Field>
      <Field label="Timeout (seconds)">
        <NumberInput value={config.timeout_seconds} min={1} max={120} onChange={(n) => onChange({ timeout_seconds: n })} placeholder="30" />
      </Field>
    </div>
  );
}

// ------------------------------------------------------------------------------------------------ nested function

export function FunctionCallForm({ config, onChange, suggestions, excludeId }: FormProps & { excludeId?: string }) {
  const fns = useShared<any[]>('/functions');
  const detail = useShared<any>(config.function_id ? `/functions/${config.function_id}` : null);
  const fn = (fns.data ?? []).find((f) => f.id === config.function_id);
  const inputs: any[] = fn?.draft?.inputs ?? [];
  const versions: any[] = detail.data?.versions ?? [];
  return (
    <div className="col" style={{ gap: 10 }}>
      <div className="grid cols-2">
        <Field label="Function">
          <EntitySelect path="/functions" value={config.function_id} onChange={(v) => onChange({ function_id: v, inputs: {} })} filter={(f) => f.id !== excludeId} toOption={(f) => ({ value: f.id, label: `${f.name}${f.published_version ? ` · v${f.published_version}` : ' · unpublished'}` })} placeholder="Choose a function…" empty={<Link to="/functions">Create a function</Link>} />
        </Field>
        <Field label="Version">
          <Select value={String(config.version ?? 'latest')} options={[{ value: 'latest', label: 'Latest published' }, ...versions.map((v) => ({ value: String(v.version), label: `v${v.version}${v.notes ? ` — ${v.notes.slice(0, 40)}` : ''}` }))]} onChange={(e) => onChange({ version: e.target.value === 'latest' ? 'latest' : Number(e.target.value) })} disabled={!config.function_id} />
        </Field>
      </div>
      {fn && !fn.published_version && <Callout tone="warn">“{fn.name}” has no published version yet, so this step will fail. <Link to={`/functions/${fn.id}`}>Publish it</Link></Callout>}
      {fn && (
        <Field label="Inputs" hint={inputs.length ? `Expects: ${inputs.map((i) => `${i.key}${i.required ? '*' : ''}`).join(', ')}` : undefined}>
          <MapEditor key={config.function_id} value={config.inputs} onChange={(v) => onChange({ inputs: v })} suggestions={suggestions} keyOptions={inputs.map((i) => i.key)} addLabel="Add input" />
        </Field>
      )}
    </div>
  );
}
